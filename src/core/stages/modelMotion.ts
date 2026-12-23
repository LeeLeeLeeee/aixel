/**
 * M10d: rig motions made from a library 모형 동작 (design 5-4). The request fixes three inputs: the direction's rig
 * version (06, `source`), the character's 모형 version and the motion's version (`MotionSettings.model`). The core
 * projects every cut into a `RigPose` (`modelPlan`), moves each ground cut's body onto the floor row by one Python
 * plan check, and from then on the rig motion goes the usual way (자세 검토 → build → 손질 → 확정). A new 판 of the
 * motion is taken by cut id: only cuts whose pose changed or that are new are built again, the rest keep their
 * placements and touched shapes.
 */
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { polishPlan } from './motionPolishPlan'
import { readPolish, recordPolish, REWALK_REASON, syncPolishCuts } from './motionPolishState'
import type { MannequinFit } from '../../shared/mannequin'
import { motionFit, motionGround, motionPose } from '../../shared/bodyMotion'
import { previewFit, type MotionDoc } from '../../shared/mannequinMotion'
import { followsValues } from '../../shared/motionTemplates'
import { motionFileNameBad, type ModelMotionChoice, type ModelMotionConflict, type ModelMotionRequest, type ModelSource, type MotionPicture, type MotionPlan } from '../../shared/motions'
import { DIRECTION_WORDS, directionPartsLabel, type Direction, type RigMotionPlan } from '../../shared/rig'
import type { EditChange } from '../edits'
import { applyValueChange, isValueChange } from '../edits'
import { writeJsonAtomic } from '../fsx'
import { bodyDefaultsFor } from '../../shared/bodyMotionDefaults'
import { hashJson } from '../hash'
import type { JsonValue } from '../json'
import { libraryVersions, parseLibraryDoc, readLibraryVersion } from '../mannequinLibrary'
import { motionFrames } from '../methods/pixel'
import type { PixelDocument, ReferenceLayer, RigPartLayer, RigShape } from '../methods/pixel/document'
import {
  dropToFeet, liftChain, lowerChain, modelPlan, nudgeChain, reachIk, roundPose, shiftCut, turnWeapon, weaponBoneOf, weaponOffNote, weaponTipsOff
} from '../methods/pixel/modelPose'
import { findRigLayer } from '../methods/pixel/rigChanges'
import { documentHash, StageStore, type VersionFile } from '../stage'
import { withStageLock } from '../stageLock'
import { motionIdFor, saveAssetMeta, type AssetHandle } from '../asset'
import { stageAsset } from './character'
import { characterModel } from './modelOffer'
import {
  latestReference, motionContext, motionStageId, openMotion, readMotion, rebaseMotion, recordRigMotionChecks, settingsPath, validatePlan,
  type MotionSettings, needsPose
} from './motions'
import { pixelDocument } from './pictures'
import { buildRigMotion, MODEL_MOTION_NOTICES, probeRigPlan, rigMotionSkip } from './rigMotion'
import { cutStatus, DRAWN_FILE, DRAWN_LAYER_ID, drawnLayer, ensureDrawnFile, fillBaseCuts, isDrawn, readDrawn, type DrawnRecord } from './drawnCuts'
import { checkMotionCuts } from './motionCheck'
import { graphLock, readPinned, versionRef } from './state'
import { heldArmOf } from './heldArm'
import { heldArmNote, heldBones, holdArm, holdsArmIn } from '../../shared/heldArm'
import { wordJosa } from '../../shared/korean'

type PythonOptions = { resourceRoot: string; pythonPath?: string }

const rigOf = (doc: PixelDocument): RigPartLayer => {
  const layer = findRigLayer(doc)
  if (!layer?.skeleton || !layer.parts.length) throw new Error('부위에 확정한 뼈대와 부위 그림이 없습니다')
  return layer
}

async function libraryMotion(asset: AssetHandle, motionId: string, version?: number): Promise<{ doc: MotionDoc; version: number }> {
  const n = version ?? (await libraryVersions(asset.lib, 'motion', motionId)).at(-1)
  if (n === undefined) throw new Error('라이브러리 동작을 먼저 판으로 확정해 주세요')
  const doc = await readLibraryVersion(asset.lib, 'motion', motionId, n)
  if (doc.kind !== 'motion') throw new Error('모형 동작이 아닙니다')
  return { doc, version: n }
}

/**
 * W56a: a motion the app made from a 기본 동작 (template) with its values only: the library 판 it was made from has
 * the template and its keys were not changed by hand (`followsValues`). Its first build goes without the AI 자세 검토
 * before it; the review runs after and only notes. A key-edited 판, a 직접 설계 or an AI draft is not one.
 */
export async function templateMade(asset: AssetHandle, model: Pick<ModelSource, 'motionId' | 'version'> | undefined): Promise<boolean> {
  if (!model) return false
  const { doc } = await libraryMotion(asset, model.motionId, model.version).catch(() => ({ doc: null }))
  if (!doc) return false
  if (doc.from) return followsValues(doc)
  const prefix = `${doc.template}-v${doc.templateVersion}-`
  if (!model.motionId.startsWith(prefix)) return false
  const matches = ({ id, doc: original }: ReturnType<typeof bodyDefaultsFor>[number]): boolean =>
    model.motionId.startsWith(`${id}-`) && hashJson(parseLibraryDoc({ ...original, name: doc.name }, doc.name)) === hashJson(doc)
  return bodyDefaultsFor(doc).some(matches) ||
    (model.motionId.startsWith(`${prefix}crawl-`) && bodyDefaultsFor(doc, { legacyCrawl: true }).some(matches))
}

/**
 * A motion document holding only the rig, for the plan probe (no cut is built). `extra` are shapes only the motion's
 * draft has (the new shapes of 5-5) that kept cuts still attach; the 06 rig itself stays as pinned.
 */
export function probeDocument(setup: PixelDocument, cuts: { id: string; ms: number }[], extra: RigShape[] = []): PixelDocument {
  const doc = pixelDocument(setup.width, setup.height, setup.palette)
  doc.frames = cuts.map(({ id, ms }) => ({ id, durationMs: ms }))
  const rig = structuredClone(rigOf(setup))
  doc.layers = [{ ...rig, shapes: [...rig.shapes, ...structuredClone(extra.filter((s) => !rig.shapes.some((r) => r.id === s.id)))], frames: {}, poses: {} }]
  doc.ramps = setup.ramps
  return doc
}

/** What still stops the cuts of a plan, said on it (reach and ground; 디딤 and 무게 are notices). */
async function finalPlanCheck(asset: AssetHandle, setup: PixelDocument, plan: MotionPlan & { rig: RigMotionPlan }, cuts: { id: string; ms: number }[], options: PythonOptions, folder: string, extra: RigShape[] = []) {
  const document = probeDocument(setup, cuts, extra)
  const skip = await rigMotionSkip(asset, 'motion:*', true)
  const last = await probeRigPlan({ asset, setup, document, plan, cuts: cuts.map(({ id }) => id), notices: MODEL_MOTION_NOTICES, skip }, folder, options, true)
  return { blocks: last.failures.filter(({ notice }) => !notice).map(({ text }) => text), loop: last.loop }
}

/** Older stopped plans have the fitted poses but no saved boundary pictures. */
export async function savedLoopPictures(asset: AssetHandle, settings: MotionSettings, options?: PythonOptions): Promise<string[] | undefined> {
  const { model, plan } = settings
  if (!model?.blocks?.length || plan.kind !== 'rig' || !plan.rig?.loop || model.cutIds.length < 2) return undefined
  if (model.loop?.length === 2) return model.loop
  if (!options) return undefined
  const setup = (await readPinned(asset, settings.source)).document
  const cuts = model.cutIds.map((id, i) => ({ id, ms: plan.rows[i].durationMs }))
  const document = probeDocument(setup, cuts)
  const folder = await mkdtemp(join(tmpdir(), 'aixel-model-loop-'))
  try {
    const result = await probeRigPlan({ asset, setup, document, plan: { ...plan, rig: plan.rig }, cuts: model.cutIds, notices: MODEL_MOTION_NOTICES }, folder, options, true)
    return result.loop
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

const FIT_PASSES = 4
const GROUND_PASSES = 5

const label = (text: string, i: number): string => text.trim().slice(0, 400) || `컷 ${i + 1}`

/**
 * The rig plan of a model motion on this 06: projected poses, then each ground cut moved so its lowest painted row is
 * the floor row (Python plan checks read the rows, up to three times).
 */
export async function draftModelPlan(asset: AssetHandle, setup: PixelDocument, fit: MannequinFit, motion: MotionDoc, cutOffset = 0, frames?: Parameters<typeof modelPlan>[4]) {
  const layer = rigOf(setup)
  const skeleton = layer.skeleton!
  const projected = modelPlan(fit, motion, { skeleton, parts: layer.parts, canvas: setup }, cutOffset, frames)
  const rows = motion.cuts.map((cut, i) => ({ pose: label(cut.label, i), durationMs: cut.ms, x: 0, y: 0 }))
  const rig: RigMotionPlan = {
    poses: projected.cuts.map((c) => c.pose), cuts: projected.cuts.map((c) => c.cut),
    loop: projected.loop, ground: projected.ground ?? 'floor', travel: projected.travel, hit: projected.hit,
    ...(projected.slide ? { slide: projected.slide } : {}),
    ...(projected.support ? { support: projected.support } : {})
  }
  // M51: in a basic motion that goes forward (걷기, 뛰기) the arm holding something stays as drawn and in front, so the
  // item neither swings nor hides behind the body. An attack or a hand-keyed motion moves that arm on purpose.
  const held = holdsArmIn(motion) ? await heldArmOf(asset, layer) : null
  let shapes = projected.shapes
  if (held && held.arm !== 'none') {
    rig.poses = holdArm(rig, skeleton, layer.parts, held.arm).poses
    const still = heldBones(skeleton, layer.parts, held.arm).parts
    shapes = shapes.filter((group) => !still.includes(group.part))
    projected.notes.push(heldArmNote(held)!)
  }
  // W56b: the weapon turns from the hand by each cut's 무기 각도, after the held arm (which clears turns under the hand).
  const weapon = weaponBoneOf(skeleton, layer.parts)
  rig.poses = turnWeapon(rig.poses, weapon, motion.cuts)
  const plan: MotionPlan & { rig: RigMotionPlan } = { kind: 'rig', rows, rig }
  return { plan, projected, shapes, weapon, layer, skeleton, rig }
}

export async function planFromModel(asset: AssetHandle, setup: PixelDocument, fit: MannequinFit, motion: MotionDoc, options: PythonOptions, cutOffset = 0, frames?: Parameters<typeof modelPlan>[4]) {
  const { plan, projected, shapes, weapon, layer, skeleton, rig } = await draftModelPlan(asset, setup, fit, motion, cutOffset, frames)
  const folder = await mkdtemp(join(tmpdir(), 'aixel-model-plan-'))
  try {
    const document = probeDocument(setup, motion.cuts)
    const root = skeleton.bones.find((b) => b.parent === null)!.id
    const boneOf = new Map(layer.parts.map((p) => [p.id, p.joint ?? p.id]))
    const parentOf = new Map(skeleton.bones.map((b) => [b.id, b.parent]))
    const under = (bone: string, top: string): boolean => {
      for (let at: string | null | undefined = bone; at; at = parentOf.get(at)) if (at === top) return true
      return false
    }
    // The IK chain a part belongs to: the chain's own bones and everything hanging off its lower bone (foot, toes).
    const chainOf = (part: string) => {
      const bone = boneOf.get(part) ?? part
      return Object.entries(skeleton.ik).find(([, chain]) => bone === chain.bones[0] || under(bone, chain.bones[1]))?.[0]
    }
    const skip = await rigMotionSkip(asset, 'motion:*', true)
    const probe = async () => (await probeRigPlan({ asset, setup, document, plan, cuts: document.frames.map(({ id }) => id), notices: MODEL_MOTION_NOTICES, skip }, folder, options)).rows
    // At the canvas edge, the visible row can stay put even after drawing the pose higher.
    const bottomForFit = (row: { bottom: number | null; unclippedBottom: number | null }) =>
      row.bottom === setup.height - 1 && row.bottom > skeleton.groundY ? row.unclippedBottom ?? row.bottom : row.bottom
    // Read the drawn poses and fit them: a cut off the floor moves onto it whole; on the floor, a swinging limb on the
    // floor row goes up and a standing foot drawn above the floor goes down onto it (kept within the leg's reach).
    for (let pass = 0; rig.ground === 'floor' && pass < FIT_PASSES; pass++) {
      const drawn = await probe()
      let moved = false
      rig.poses = rig.poses.map((pose, i) => {
        const row = drawn[i]
        if (rig.cuts[i].air || !row) return pose
        const bottom = bottomForFit(row)
        if (bottom === null) return pose
        if (bottom !== skeleton.groundY) {
          moved = true
          return shiftCut(pose, root, skeleton.groundY - bottom)
        }
        const { standing, free } = projected.cuts[i]
        for (const name of new Set(row.touch.filter((part) => !rig.slide?.includes(part) && (!rig.support || rig.support.includes(part))).map(chainOf))) {
          if (!name || standing.includes(name) || !free.includes(name)) continue
          pose = liftChain(skeleton, pose, name)
          moved = true
        }
        for (const name of standing) {
          const low = Math.max(-1, ...Object.entries(row.lows).filter(([part]) => chainOf(part) === name && !rig.slide?.includes(part) && (!rig.support || rig.support.includes(part))).map(([, y]) => y))
          if (low < 0 || low >= skeleton.groundY) continue
          pose = lowerChain(pose, name, skeleton.groundY - low)
          moved = true
        }
        const fitted = { pose, notes: [] }
        dropToFeet(skeleton, root, fitted, standing)
        reachIk(skeleton, fitted)
        return fitted.pose
      })
      if (!moved) break
    }
    // Last, only the floor row, in whole cells: each ground cut moves whole until its
    // lowest row is the floor. Python rounds pivots half to even, so a move can jump a row past the floor and back:
    // a cut whose miss changed sign stays where it is, and the plan says it.
    rig.poses = rig.poses.map(roundPose)
    const missed = new Map<number, number>()
    for (let pass = 0; rig.ground === 'floor' && pass < GROUND_PASSES; pass++) {
      const drawn = await probe()
      let moved = false
      rig.poses = rig.poses.map((pose, i) => {
        if (rig.cuts[i].air || !drawn[i]) return pose
        const bottom = bottomForFit(drawn[i])
        if (bottom === null || bottom === skeleton.groundY) return pose
        const miss = skeleton.groundY - bottom
        const before = missed.get(i)
        missed.set(i, miss)
        if (before !== undefined && Math.sign(before) !== Math.sign(miss)) return pose
        moved = true
        return shiftCut(pose, root, miss)
      })
      if (!moved) break
    }
    // M12b: a cut that jumped past the floor and back (a whole move shifts its lowest row by two) moves one limb instead:
    // below the floor, the limbs drawn on the lowest row go up; above it, the standing feet go down. A limb's end lands
    // on rounded cells, so the move is tried by the miss and then by one more row; kept only where the lowest row is
    // then the floor.
    for (let extra = 0; rig.ground === 'floor' && missed.size && extra < 2; extra++) {
      const drawn = await probe()
      const before = rig.poses
      const nudged = rig.poses.map((pose, i) => {
        const row = drawn[i]
        if (rig.cuts[i].air || !row || row.bottom === null || row.bottom === skeleton.groundY) return null
        const miss = skeleton.groundY - row.bottom
        const limbs = miss < 0
          ? [...new Set(Object.entries(row.lows).filter(([, y]) => y === row.bottom).map(([part]) => chainOf(part)))]
          : projected.cuts[i].standing
        const names = limbs.filter((name): name is string => !!name && !!skeleton.ik[name])
        const dy = miss + Math.sign(miss) * extra
        return names.length ? names.reduce((p, name) => nudgeChain(skeleton, p, name, dy, true), pose) : null
      })
      if (!nudged.some(Boolean)) break
      rig.poses = rig.poses.map((pose, i) => nudged[i] ?? pose)
      const after = await probe()
      rig.poses = rig.poses.map((pose, i) => (nudged[i] && after[i]?.bottom !== skeleton.groundY ? before[i] : pose))
    }
    const checked = await finalPlanCheck(asset, setup, plan, motion.cuts, options, folder)
    const off = weaponTipsOff(skeleton, weapon, rig.poses, setup)
    if (off.length) projected.notes.push(weaponOffNote(off))
    return {
      plan,
      notes: projected.notes,
      cutNotes: Object.fromEntries(motion.cuts.map((cut, i) => [cut.id, projected.cuts[i].notes])),
      blocks: checked.blocks,
      loop: checked.loop,
      shapes
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

const motionNameError = 'PNG 파일 이름으로 쓸 수 있는 동작 이름을 입력해 주세요'

/**
 * What stops a new motion `name` and its direction motions `<name>-<dir>` on this character, or null. M11d-2 리뷰 2:
 * 「이 캐릭터에 짓기」 asks before it saves anything to the library.
 */
/** `own`: directions of the same motion already there, which are not in the way. */
export async function modelMotionNameProblem(asset: AssetHandle, rawName: string, own: readonly Direction[] = []): Promise<string | null> {
  const name = rawName.trim().normalize('NFC')
  if (motionFileNameBad(name)) return motionNameError
  const source = await latestReference(asset, 'rig')
  if (!source) return '부위에서 기준 그림을 먼저 확정해 주세요'
  const base = await latestReference(asset)
  const taken = [...Object.keys(asset.meta.motions), ...motionFrames(base?.document ?? source.document).map((motion) => motion.name)].map((n) => n.toLowerCase())
  if (taken.includes(name.toLowerCase())) return '같은 이름의 동작이 있습니다'
  for (const dir of asset.meta.directionParts ?? []) {
    if (!own.includes(dir) && taken.includes(`${name}-${dir}`.toLowerCase())) return `같은 이름의 동작이 있습니다: ${name}-${dir}`
  }
  return null
}

/**
 * M51: where a character motion comes from, as its plan says it. A 기본 동작 saved under a numbered name (the library
 * had 「걷기」 already, so it became 「걷기 2」) says why, so it is not taken for another motion.
 */
export function motionSourceLine(doc: Pick<MotionDoc, 'name' | 'from'>, version: number, base: string): string {
  const line = `라이브러리 동작 「${doc.name}」 ${version}판에서 짓습니다.`
  if (!doc.from || doc.name === base || !doc.name.startsWith(`${base} `)) return line
  return `${line} 「${base}」${wordJosa(base, '을', '를')} 지으며 기본 동작 값으로 저장한 동작인데, 라이브러리에 「${base}」${wordJosa(base, '이', '가')} 이미 있어 번호를 붙였습니다.`
}

export type PoseProjection = (fit: MannequinFit, dir?: Direction, previous?: MotionDoc) => {
  fit: MannequinFit
  frames: NonNullable<Parameters<typeof modelPlan>[4]>
}

async function modelSettings(asset: AssetHandle, base: string, motionId: string, doc: MotionDoc, version: number, { name, dir, source }: MadeMotion, later: string[], options: PythonOptions, project?: PoseProjection, baseModel?: ModelSource): Promise<MotionSettings> {
  const { ref, fit } = await characterModel(asset, source)
  const projection = project?.(fit, dir)
  const applied = projection?.fit ?? (baseModel ? { ...fit, motionRest: baseModel.motionRest } : motionFit(fit, asset.meta.initialPose))
  const built = await planFromModel(asset, source.document, applied, doc, options, 0, projection?.frames)
  const model: ModelSource = {
    motionId, version, motionRest: applied.motionRest, ...(applied.newWalk && { newWalk: true }), hash: hashJson(doc), mannequin: ref, cutIds: doc.cuts.map((c) => c.id),
    notes: dir ? built.notes : [...built.notes, ...later], cutNotes: built.cutNotes, blocks: built.blocks, loop: built.loop, shapes: built.shapes
  }
  return {
    request: { name, description: `${motionSourceLine(doc, version, base)}${dir ? ` 「${base}」의 ${DIRECTION_WORDS[dir]} 방향 동작입니다.` : ''}`, frameCount: doc.cuts.length, loop: doc.loop },
    source: versionRef(asset, source), plan: built.plan, model,
    ...(dir && { dir, of: base })
  }
}

type MadeMotion = { freshId?: string; dir?: Direction; name: string; source: VersionFile<PixelDocument> }

/** Writes one rig motion per item from library motion `doc` v`version`, all pinned to it; the first id. */
async function writeModelMotions(asset: AssetHandle, base: string, motionId: string, doc: MotionDoc, version: number, made: MadeMotion[], later: string[], options: PythonOptions, picture: MotionPicture, project?: PoseProjection, baseModel?: ModelSource): Promise<string> {
  let firstId = ''
  for (const item of made) {
    const built = await modelSettings(asset, base, motionId, doc, version, item, later, options, project, baseModel)
    const motionIdForName = item.freshId ?? motionIdFor(asset.meta, item.name)
    asset.meta.motions[item.name] = motionIdForName
    const id = motionStageId(motionIdForName)
    firstId ||= id
    const stage = new StageStore<PixelDocument>(asset, id)
    const settings: MotionSettings = {
      ...built,
      // W71 사용자 결정 3: a new motion is drawn; `parts` only when a caller asks (the old way, kept for tests).
      ...(picture === 'drawn' && { picture })
    }
    await writeJsonAtomic(settingsPath(stage), settings)
    if (picture === 'drawn') await ensureDrawnFile(stage)
  }
  await saveAssetMeta(asset)
  return firstId
}

const laterNote = (dir: Direction): string => `${directionPartsLabel(dir)} 확정 뒤 이 방향 동작을 만들 수 있습니다.`

/**
 * 「모형 동작에서」: a new rig motion whose plan comes from a confirmed library motion (its newest 판, or `version`
 * when the request pins one: M11d-2 리뷰 4).
 */
export async function createModelMotion(target: { root: string; assetId: string }, input: ModelMotionRequest, options: PythonOptions, project?: PoseProjection, copy?: { legacyStage?: string; redraws?: Direction[] }) {
  const name = input.name.trim().normalize('NFC')
  const first = await stageAsset(target)
  const stageId = await graphLock(first, () => withStageLock(join(first.dir, '.export-lock'), async () => {
    const asset = await stageAsset(target)
    if (!asset.meta.partRig) throw new Error('라이브러리 동작은 부위 리그 캐릭터에만 옮길 수 있습니다')
    // Keep the old sheet and its versions intact. Allocate a fresh stage only for this exact migration.
    const migrating = !!copy?.legacyStage && asset.meta.motions[name] === copy.legacyStage
    if (migrating) delete asset.meta.motions[name]
    const own = migrating ? (asset.meta.directionParts ?? []).filter((dir) => asset.meta.motions[`${name}-${dir}`]) : []
    const problem = await modelMotionNameProblem(asset, name, own)
    if (problem) throw new Error(problem)
    const source = (await latestReference(asset, 'rig'))!
    const { doc, version } = await libraryMotion(asset, input.motionId, input.version)
    // M10f (design 7-4): one rig motion per direction with its own rig, the drawn ones named `<name>-<dir>` with
    // `of` and `dir`; a drawn direction whose 08 is not confirmed yet is left out and said on the base motion.
    const later: string[] = []
    const made: MadeMotion[] = [{ name, source, ...(migrating && { freshId: randomUUID() }) }]
    for (const dir of asset.meta.directionParts ?? []) {
      if (own.includes(dir) && !copy?.redraws?.includes(dir)) continue
      const turned = await latestReference(asset, 'rig', dir)
      if (!turned) later.push(laterNote(dir))
      else made.push({ dir, name: `${name}-${dir}`, source: turned, ...(own.includes(dir) && { freshId: randomUUID() }) })
    }
    return writeModelMotions(asset, name, input.motionId, doc, version, made, later, options, input.picture ?? 'drawn', project)
  }))
  return openMotion({ ...target, stageId })
}

/**
 * M11d-2 리뷰 3: the direction motions of `base` for drawn directions whose 08 was confirmed after it was made, from
 * the same library motion 판 as `base`. Directions still without a confirmed 08 are returned as `later`.
 */
export async function addModelDirections(target: { root: string; assetId: string }, base: string, dirs: Direction[], options: PythonOptions, project?: PoseProjection, redraws: readonly Direction[] = []): Promise<{ added: { dir: Direction; stageId: string }[]; later: Direction[] }> {
  const first = await stageAsset(target)
  return graphLock(first, () => withStageLock(join(first.dir, '.export-lock'), async () => {
    const asset = await stageAsset(target)
    const baseId = Object.entries(asset.meta.motions).find(([other]) => other.toLowerCase() === base.toLowerCase())?.[1]
    if (!baseId) throw new Error(`동작이 없습니다: ${base}`)
    const baseStage = new StageStore<PixelDocument>(asset, motionStageId(baseId))
    const settings = await readMotion(baseStage)
    if (!settings.model) throw new Error('라이브러리 동작에서 만든 동작이 아닙니다')
    const { doc, version } = await libraryMotion(asset, settings.model.motionId, settings.model.version)
    const added: { dir: Direction; stageId: string }[] = []
    const later: Direction[] = []
    for (const dir of dirs) {
      const turned = await latestReference(asset, 'rig', dir)
      const name = `${settings.request.name}-${dir}`
      if (!turned) {
        later.push(dir)
        continue
      }
      const existing = Object.entries(asset.meta.motions).find(([other]) => other.toLowerCase() === name.toLowerCase())
      const saved = existing && await readMotion(new StageStore<PixelDocument>(asset, motionStageId(existing[1])))
      const again = !!saved && redraws.includes(dir) && saved.of === settings.request.name && needsPose(saved)
      if (existing && saved && !again) {
        const stageId = motionStageId(existing[1])
        if (saved.dir !== dir || saved.of !== settings.request.name || saved.model?.motionId !== settings.model.motionId || saved.model.version !== settings.model.version) {
          throw new Error(`같은 이름의 다른 동작이 있습니다: ${name}`)
        }
        // A previous attempt may have made this stage before it could update the pick record.
        added.push({ dir, stageId })
        continue
      }
      const stageId = await writeModelMotions(asset, settings.request.name, settings.model.motionId, doc, version, [{ dir, name, source: turned, ...(again && { freshId: randomUUID() }) }], [], options, settings.picture ?? 'parts', project, settings.model)
      added.push({ dir, stageId })
    }
    if (added.length) {
      const gone = new Set(added.map(({ dir }) => laterNote(dir)))
      await writeJsonAtomic(settingsPath(baseStage), { ...settings, model: { ...settings.model, notes: settings.model.notes.filter((note) => !gone.has(note)) } })
    }
    return { added, later }
  }))
}

/**
 * W117: the motions `stageIds` of `base` move to another library motion where they are. Their 판 and motionId stay, so
 * the game keeps the last confirmed pictures until new ones are confirmed. The draft starts over from the new poses as
 * one edit; undoing it brings the old motion, pictures and polish back.
 */
export async function replaceModelMotions(target: { root: string; assetId: string }, base: string, stageIds: string[], motion: { motionId: string; version: number }, options: PythonOptions, project: PoseProjection): Promise<void> {
  const first = await stageAsset(target)
  await graphLock(first, async () => {
    const asset = await stageAsset(target)
    const { doc, version } = await libraryMotion(asset, motion.motionId, motion.version)
    const made = await Promise.all(stageIds.map(async (id) => {
      const stage = new StageStore<PixelDocument>(asset, id)
      const { dir, of, request } = await readMotion(stage)
      if ((of ?? request.name) !== base) throw new Error(`같은 이름의 다른 동작이 있습니다: ${request.name}`)
      const source = await latestReference(asset, 'rig', dir)
      if (!source) throw new Error(`${dir ? directionPartsLabel(dir) : '부위'}에서 기준 그림을 먼저 확정해 주세요`)
      const settings = await modelSettings(asset, base, motion.motionId, doc, version, { name: request.name, dir, source }, [], options, project)
      const draft = await stage.hasDraft() ? await stage.readDraft() : null
      return { stage, settings, draft, polish: draft && await polishPlan(asset, settings, options) }
    }))
    for (const { stage, settings, draft, polish } of made) {
      if (!draft || !polish) {
        await writeJsonAtomic(settingsPath(stage), settings)
        continue
      }
      const before = draft.document
      const inputs = [settings.source, settings.model!.mannequin]
      const changes = (['width', 'height', 'palette', 'ramps', 'frames', 'tags', 'layers'] as const).flatMap((key): EditChange[] => {
        const [old, next] = [before[key] ?? null, polish.shaded[key] ?? null] as unknown as JsonValue[]
        return hashJson(old) === hashJson(next) ? [] : [{ type: 'value', path: [key], before: old, after: next }]
      })
      await stage.saveEdit({
        author: 'tool:motion-polish', reason: REWALK_REASON, baseHash: documentHash(before), builds: true, changes, origin: { inputs, startedFrom: inputs[0] },
        linked: [
          { name: basename(settingsPath(stage)), after: settings as unknown as JsonValue },
          { name: 'polish.json', after: recordPolish(null, polish, [], polish.raw, polish.shaded, undefined) as unknown as JsonValue }
        ]
      })
    }
  })
}

export interface CutDiff {
  /** New cut ids in new order. */
  ids: string[]
  added: string[]
  removed: string[]
  /** Kept cuts whose model pose or air changed (build again). */
  posed: string[]
  /** Kept cuts whose time alone changed. */
  timed: string[]
  reordered: boolean
}

const cutKey = (doc: MotionDoc, i: number) => hashJson({
  pose: motionPose(previewFit(doc, { azimuth: 270, elevation: 0 }), doc, i),
  air: doc.cuts[i].air ?? null, ground: motionGround(doc), travel: doc.travel,
  // W56b: a new 무기 각도 builds the cut again (an old 판 without it reads 0, as before).
  ...(doc.cuts[i].weaponAngle ? { weapon: doc.cuts[i].weaponAngle } : {})
})

/**
 * Two 판 of a library motion compared by cut id (design 5-4): a cut changes pose when the model pose it shows changes
 * (its key, or the keys it falls between), not when the projection around it moves.
 */
export function diffMotion(before: MotionDoc, after: MotionDoc): CutDiff {
  const oldIds = before.cuts.map((c) => c.id)
  const newIds = after.cuts.map((c) => c.id)
  const added = newIds.filter((id) => !oldIds.includes(id))
  const removed = oldIds.filter((id) => !newIds.includes(id))
  const kept = newIds.filter((id) => oldIds.includes(id))
  const posed = kept.filter((id) => cutKey(before, oldIds.indexOf(id)) !== cutKey(after, newIds.indexOf(id)))
  // A hit moved to another cut or chain changes the pose of the cut it left and the cut it went to (their IK).
  if (hashJson(before.hit ?? null) !== hashJson(after.hit ?? null)) {
    for (const id of [before.hit?.cutId, after.hit?.cutId]) if (id && kept.includes(id) && !posed.includes(id)) posed.push(id)
    posed.sort((a, b) => kept.indexOf(a) - kept.indexOf(b))
  }
  const timed = kept.filter((id) => !posed.includes(id) && before.cuts[oldIds.indexOf(id)].ms !== after.cuts[newIds.indexOf(id)].ms)
  const oldOrder = oldIds.filter((id) => newIds.includes(id))
  return { ids: newIds, added, removed, posed, timed, reordered: oldOrder.some((id, i) => id !== kept[i]) }
}

/** The new 판's plan with every kept, unchanged cut on the pose it was built from, so it stays as it is. */
export function keepUnchanged(oldIds: string[], oldPlan: MotionPlan & { rig: RigMotionPlan }, diff: CutDiff, newPlan: MotionPlan & { rig: RigMotionPlan }): MotionPlan & { rig: RigMotionPlan } {
  const same = (id: string) => oldIds.includes(id) && !diff.posed.includes(id)
  return {
    ...newPlan,
    rig: {
      ...newPlan.rig,
      poses: diff.ids.map((id, i) => same(id) ? oldPlan.rig.poses[oldIds.indexOf(id)] : newPlan.rig.poses[i]),
      cuts: diff.ids.map((id, i) => same(id) ? oldPlan.rig.cuts[oldIds.indexOf(id)] : newPlan.rig.cuts[i])
    }
  }
}

/**
 * Cuts a person placed by hand whose pose the new 판 changes: the person chooses. A cut is placed by hand when it has
 * no pose (made in the editor) or when a part in it was moved there (a moved part stops following its parent).
 */
export function handConflicts(doc: PixelDocument, diff: Pick<CutDiff, 'posed'>): ModelMotionConflict[] {
  const layer = rigOf(doc)
  const parentOf = new Map(layer.parts.map((p) => [p.id, p.parent]))
  return diff.posed.flatMap((id) => {
    const list = layer.frames[id] ?? []
    const placed = list.length > 0 && (!layer.poses?.[id] || list.some((p) => parentOf.get(p.partId) && !p.offset))
    const number = doc.frames.findIndex((f) => f.id === id) + 1
    return placed ? [{ cutId: id, number }] : []
  })
}

/**
 * W71 6: the painted cuts of a drawn motion that the new 판 poses again or removes (리뷰 3), asked like painted parts.
 * Kept, a posed cut keeps its picture and a removed one stays as a hidden 「지운 컷 그림」 reference.
 */
function drawnConflicts(doc: PixelDocument, record: DrawnRecord | null, diff: Pick<CutDiff, 'posed' | 'removed'>): ModelMotionConflict[] {
  if (!record) return []
  return [...diff.posed, ...diff.removed].flatMap((id): ModelMotionConflict[] => {
    const number = doc.frames.findIndex((frame) => frame.id === id) + 1
    if (!number || !cutStatus(doc, record, id).handEdited) return []
    return [{ cutId: id, number, ...(diff.removed.includes(id) && { removed: true as const }) }]
  })
}

export async function pendingHandConflicts(asset: AssetHandle, model: ModelSource, document: PixelDocument, newerVersion?: number, record: DrawnRecord | null = null): Promise<ModelMotionConflict[]> {
  if (!findRigLayer(document)) return []
  const latest = newerVersion ?? (await libraryVersions(asset.lib, 'motion', model.motionId)).at(-1)
  if (latest === undefined || latest <= model.version) return []
  const [before, after] = await Promise.all([libraryMotion(asset, model.motionId, model.version), libraryMotion(asset, model.motionId, latest)])
  const diff = diffMotion(before.doc, after.doc)
  return [...handConflicts(document, diff), ...drawnConflicts(document, record, diff)].filter((c, i, all) => all.findIndex((o) => o.cutId === c.cutId) === i)
}

const wordsOf = (diff: CutDiff): string[] => [
  diff.posed.length ? `자세 바뀜 ${diff.posed.length}컷` : '', diff.timed.length ? `시간만 바뀜 ${diff.timed.length}컷` : '',
  diff.added.length ? `새 컷 ${diff.added.length}개` : '', diff.removed.length ? `지운 컷 ${diff.removed.length}개` : '',
  diff.reordered ? '순서 바뀜' : ''
].filter(Boolean)

/**
 * 「새 판 받기」: the rig motion moves to the library motion's newest 판. Without a draft only the plan changes. With
 * one, cuts are compared by id: removed cuts go, times and order follow the new 판, and only cuts whose pose changed
 * or that are new are built again (touched shapes stay, `rebuildCuts`). A hand-placed cut whose pose changed is kept
 * or rebuilt as `choices` says; without a choice for it nothing changes and the conflicts come back.
 */
export async function takeModelVersion(target: { root: string; assetId: string; stageId: string }, choices: ModelMotionChoice[], options: PythonOptions, skipCutCleanup?: boolean, project?: PoseProjection): Promise<{ conflicts: ModelMotionConflict[]; changes: string[] }> {
  const { asset, stage } = await motionContext(target)
  return graphLock(asset, async () => {
    const settings = await readMotion(stage)
    const model = settings.model
    if (!model || settings.plan.kind !== 'rig' || !settings.plan.rig) throw new Error('라이브러리 동작에서 만든 동작이 아닙니다')
    const { doc, version } = await libraryMotion(asset, model.motionId)
    if (version <= model.version && !project) throw new Error('받을 새 판이 없습니다')
    const source = await readPinned(asset, settings.source)
    const setup = source.document
    const { fit } = await characterModel(asset, { stageId: source.stageId, inputs: [model.mannequin, ...source.inputs] })
    const projection = project?.(fit, settings.dir)
    const made = await planFromModel(asset, setup, projection?.fit ?? { ...fit, motionRest: model.motionRest, newWalk: model.newWalk }, doc, options, 0, projection?.frames)
    const oldPlan = validatePlan(settings, settings.plan) as MotionPlan & { rig: RigMotionPlan }
    const newIds = doc.cuts.map((c) => c.id)
    const previous = (await libraryMotion(asset, model.motionId, model.version)).doc
    const diff = diffMotion(previous, doc)
    if (project && projection) {
      const before = project(fit, settings.dir, previous).frames
      for (const [i, frame] of projection.frames.entries()) {
        const id = newIds[i]
        const old = before[model.cutIds.indexOf(id)]
        if (!old || diff.posed.includes(id)) continue
        const poseKey = (f: typeof frame) => hashJson([f.pose, f.support, Object.values(f.feet).map(foot => foot.screen)])
        if (poseKey(old) !== poseKey(frame)) diff.posed.push(id)
      }
    }
    made.plan = keepUnchanged(model.cutIds, oldPlan, diff, made.plan)
    const draft = await stage.hasDraft() ? await stage.readDraft() : null
    // The kept cuts are back on their old poses: what blocks the plan is read again on the plan as it is now, with
    // the new shapes those poses attach (they live in the draft only).
    const polished = project && draft && await readPolish(stage)
    if (!polished && diff.ids.some((id) => model.cutIds.includes(id) && !diff.posed.includes(id))) {
      const folder = await mkdtemp(join(tmpdir(), 'aixel-model-blocks-'))
      try {
        const checked = await finalPlanCheck(asset, setup, made.plan, doc.cuts, options, folder, draft ? rigOf(draft.document).shapes.filter((s) => s.short) : [])
        made.blocks = checked.blocks
        made.loop = checked.loop
      } finally {
        await rm(folder, { recursive: true, force: true })
      }
    }
    // Kept cuts keep their poses, attached shapes included; the new shapes are attached again from the screen.
    const keptBase = Object.fromEntries(Object.entries(model.shortBase ?? {}).filter(([id]) => newIds.includes(id) && !diff.posed.includes(id)))
    const nextModel: ModelSource = { ...model, version, hash: hashJson(doc), cutIds: newIds, notes: [...made.notes], cutNotes: made.cutNotes, blocks: made.blocks, loop: made.loop, shapes: made.shapes, shortBase: keptBase }
    if (oldPlan.rig.hit && diff.removed.includes(oldPlan.rig.hit.cutId)) nextModel.notes.push('타격 컷이 지워져 타격을 비웠습니다')
    const next: MotionSettings = {
      ...settings,
      request: { ...settings.request, frameCount: newIds.length, loop: doc.loop },
      plan: made.plan, model: nextModel
    }
    if (!draft) {
      await writeJsonAtomic(settingsPath(stage), next)
      return { conflicts: [], changes: wordsOf(diff) }
    }
    if (polished) {
      const before = draft.document
      const frames = doc.cuts.map(c => ({ id: c.id, durationMs: c.ms }))
      const tags = before.tags.map(tag => tag.name !== settings.request.name ? tag : {
        ...tag, from: newIds[0], to: newIds.at(-1)!, repeat: doc.loop ? 0 : 1
      })
      // Polish stores the picture in cels keyed by cut id. The hidden rig only holds groundY.
      const layers = before.layers.filter(l => l.kind !== 'reference' || !l.frameId || newIds.includes(l.frameId))
        .map(l => l.kind !== 'pixel' && l.kind !== 'fx' ? l :
          { ...l, cels: Object.fromEntries(Object.entries(l.cels).filter(([id]) => newIds.includes(id))) })
      const linked = [{ name: basename(settingsPath(stage)), after: next as unknown as JsonValue }]
      if (hashJson(model.cutIds) !== hashJson(newIds)) {
        const plan = await polishPlan(asset, next, options, settings)
        const state = syncPolishCuts(layers, polished, plan)
        linked.push({ name: 'polish.json', after: state as unknown as JsonValue })
      }
      const after = { frames, tags, layers }
      const changes: EditChange[] = []
      for (const key of ['frames', 'tags', 'layers'] as const) {
        if (hashJson(before[key]) === hashJson(after[key])) continue
        changes.push({ type: 'value', path: [key], before: before[key] as unknown as JsonValue, after: after[key] as unknown as JsonValue })
      }
      if (!changes.length) await writeJsonAtomic(settingsPath(stage), next)
      else await stage.saveEdit({
        author: 'tool:motion-polish', reason: '자세 컷 구성과 시간', baseHash: documentHash(before), builds: true, changes, linked
      })
      return { conflicts: [], changes: wordsOf(diff) }
    }
    const drawnRecord = isDrawn(settings) ? await readDrawn(stage) : null
    // W71 6: a drawn cut a person painted whose pose the new 판 changes is chosen like painted parts (keep or rebuild).
    const conflicts = [...handConflicts(draft.document, diff), ...drawnConflicts(draft.document, drawnRecord, diff)].filter((c, i, all) => all.findIndex((o) => o.cutId === c.cutId) === i)
    const undecided = conflicts.filter((c) => !choices.some((choice) => choice.cutId === c.cutId))
    if (undecided.length) return { conflicts: undecided, changes: wordsOf(diff) }
    const keepHand = new Set(choices.filter((c) => c.keep).map((c) => c.cutId))
    const before = draft.document
    const layer = rigOf(before)
    const index = before.layers.indexOf(layer)
    const frames = newIds.map((id, i) => ({ id, durationMs: made.plan.rows[i].durationMs }))
    const nextLayer: RigPartLayer = {
      ...layer,
      frames: Object.fromEntries(Object.entries(layer.frames).filter(([id]) => newIds.includes(id))),
      poses: Object.fromEntries(Object.entries(layer.poses ?? {}).filter(([id]) => newIds.includes(id)))
    }
    if (layer.cutCleanup) nextLayer.cutCleanup = Object.fromEntries(Object.entries(layer.cutCleanup).filter(([id]) => newIds.includes(id)))
    if (layer.needsRebuild) nextLayer.needsRebuild = layer.needsRebuild.filter((id) => newIds.includes(id))
    const tags = before.tags.map((tag) => tag.name === settings.request.name ? { ...tag, from: newIds[0], to: newIds.at(-1)!, repeat: doc.loop ? 0 : 1 } : tag)
    const shaped: PixelDocument = { ...before, frames, tags, layers: before.layers.map((item, i) => (i === index ? nextLayer : item)) }
    const rebuild = [...diff.added, ...diff.posed.filter((id) => !keepHand.has(id))]
    const confirmed = (await stage.latestVersion())?.document
    const skip = await rigMotionSkip(asset, stage.stageId, true)
    let built = shaped
    if (rebuild.length) {
      const folder = await mkdtemp(join(tmpdir(), 'aixel-model-take-'))
      try {
        built = (await buildRigMotion({ asset, setup, document: shaped, plan: made.plan, cuts: rebuild, notices: MODEL_MOTION_NOTICES, skipCutCleanup, skip }, folder, options, confirmed)).document
      } finally {
        await rm(folder, { recursive: true, force: true })
      }
    }
    // W71 6: a drawn motion drops the removed cuts' pictures, 「이전 그림」 and records, and fills new cuts that are the 기준.
    let drawnRecordNext: DrawnRecord | null = null
    if (drawnRecord) {
      const keptRemoved = diff.removed.filter((id) => keepHand.has(id))
      const kept = await Promise.all(keptRemoved.map(async (id): Promise<ReferenceLayer | null> => {
        const cel = drawnLayer(before)?.cels[id]
        if (!cel) return null
        const number = before.frames.findIndex((frame) => frame.id === id) + 1
        return { id: `removed-cut-${id}`, name: `지운 컷 그림 · ${number}번 컷`, visible: false, kind: 'reference', image: cel.image, x: cel.x, y: cel.y }
      }))
      const layers = [...kept.filter((item): item is ReferenceLayer => !!item), ...built.layers.flatMap((item) => {
        if (item.kind === 'reference' && item.frameId && !newIds.includes(item.frameId)) return []
        if (item.id === DRAWN_LAYER_ID && item.kind === 'pixel') return [{ ...item, cels: Object.fromEntries(Object.entries(item.cels).filter(([id]) => newIds.includes(id))) }]
        return [item]
      })]
      const empty = rebuild.filter((id) => !drawnLayer(built)?.cels[id])
      const filled = await fillBaseCuts(asset, setup, { ...built, layers }, empty)
      built = filled.document
      drawnRecordNext = { ...drawnRecord, cuts: { ...Object.fromEntries(Object.entries(drawnRecord.cuts).filter(([id]) => newIds.includes(id) || keptRemoved.includes(id))), ...filled.entries } }
    }
    // One undo step: frames, tags and the rig layer, as a person's edit (the person asked for the new 판).
    const changes: EditChange[] = drawnRecordNext ? [
      { type: 'value', path: ['frames'], before: before.frames as unknown as JsonValue, after: built.frames as unknown as JsonValue },
      { type: 'value', path: ['tags'], before: before.tags as unknown as JsonValue, after: built.tags as unknown as JsonValue },
      { type: 'value', path: ['layers'], before: before.layers as unknown as JsonValue, after: built.layers as unknown as JsonValue }
    ].filter((change) => hashJson(change.before) !== hashJson(change.after)) as EditChange[] : [
      { type: 'value', path: ['frames'], before: before.frames as unknown as JsonValue, after: built.frames as unknown as JsonValue },
      { type: 'value', path: ['tags'], before: before.tags as unknown as JsonValue, after: built.tags as unknown as JsonValue },
      { type: 'value', path: ['layers', index], before: layer as unknown as JsonValue, after: built.layers[index] as unknown as JsonValue }
    ].filter((change) => hashJson(change.before) !== hashJson(change.after)) as EditChange[]
    let result = before
    for (const change of changes) {
      if (!isValueChange(change)) throw new Error('지원하지 않는 변경입니다')
      result = applyValueChange(result, change, 'forward')
    }
    if (documentHash(result) !== documentHash(built)) throw new Error('리그 레이어 밖의 작업본이 바뀌어 새 판을 넣지 않았습니다')
    // The draft and the settings (판 번호, 컷 id, plan) change as one edit: a failed save writes neither, and undo
    // puts both back so the same 판 can be taken again.
    const edited = changes.length
      ? await stage.saveEdit({
        author: 'human', reason: `모형 동작 ${version}판 받기`, baseHash: documentHash(before), changes, builds: true,
        linked: [
          { name: basename(settingsPath(stage)), after: next as unknown as JsonValue },
          ...(drawnRecordNext ? [{ name: DRAWN_FILE, after: drawnRecordNext as unknown as JsonValue }] : [])
        ]
      })
      : null
    if (!edited) await writeJsonAtomic(settingsPath(stage), next)
    const saved = (await stage.readDraft()).document
    const folder = await mkdtemp(join(tmpdir(), 'aixel-model-inspect-'))
    try {
      const { failures, skipped } = await checkMotionCuts({
        picture: settings.picture, ...(drawnRecord && { record: await readDrawn(stage) }),
        asset, setup, document: saved, plan: made.plan, cuts: newIds, notices: MODEL_MOTION_NOTICES, skip
      }, folder, options, confirmed)
      await recordRigMotionChecks(stage, saved, settings.source, failures, skipped)
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
    return { conflicts: [], changes: wordsOf(diff) }
  })
}

/**
 * 「새 기준 고르기」 for any motion: a model motion is projected again onto the newest 06 (and the 모형 its 05 pinned),
 * from the same motion 판; other motions only move their source.
 */
export async function rebaseAnyMotion(target: { root: string; assetId: string; stageId: string }, options: PythonOptions) {
  const { asset, stage } = await motionContext(target)
  if (!(await readMotion(stage)).model) return rebaseMotion(target)
  await graphLock(asset, async () => {
    const { keptThrough: _kept, ...settings } = await readMotion(stage)
    const model = settings.model!
    const latest = await latestReference(asset, 'rig', settings.dir)
    if (!latest) throw new Error(`${settings.dir ? directionPartsLabel(settings.dir) : '부위'}에서 기준 그림을 먼저 확정해 주세요`)
    const { ref, fit } = await characterModel(asset, latest)
    const { doc } = await libraryMotion(asset, model.motionId, model.version)
    const made = await planFromModel(asset, latest.document, { ...fit, motionRest: model.motionRest, newWalk: model.newWalk }, doc, options)
    const next: MotionSettings = {
      ...settings, source: versionRef(asset, latest), plan: made.plan,
      model: { ...model, mannequin: ref, notes: made.notes, cutNotes: made.cutNotes, blocks: made.blocks, loop: made.loop, shapes: made.shapes, shortBase: {} }
    }
    await writeJsonAtomic(settingsPath(stage), next)
  })
  return openMotion(target)
}
