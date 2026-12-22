/**
 * M11d-2 「동작 고르기」 (design v4 6-2, 리뷰 8): what the character's motion screen needs to pick a motion and build
 * it in one press, the record of a press (`pick.json`, its inputs fixed at the start), and one cut built before the
 * motion is (6-6 「이 컷만 지어 보기」). The runs themselves are started by the main process (`src/main/motionPick.ts`).
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DIRECTION_WORDS, DIRECTIONS_STAGE, directionPartsLabel, directionPartsStage, RIG_STAGE_LABELS, type Direction, type RigStageId } from '../../shared/rig'
import { fitFacing, MANNEQUIN_STAGE, MANNEQUIN_STAGE_LABEL, type MannequinFit } from '../../shared/mannequin'
import { motionFit, motionForBody, motionGround, motionMatch, motionPose } from '../../shared/bodyMotion'
import { assetBodyPlan, bodyPlan, bodyPlanFor } from '../../shared/bodyPlan'
import { bodyDefaultsFor } from '../../shared/bodyMotionDefaults'
import { cutPose, motionLength, MS_LIMIT, type MotionDoc } from '../../shared/mannequinMotion'
import { followsValues, MOTION_TEMPLATES, templateById, templatesFor } from '../../shared/motionTemplates'
import { MODEL_FIRST, type PickInfo, type PickJob, type PickReplan, type PickReplanCut, type PickRequest, type PickStep, type PickTry } from '../../shared/motions'
import { HELD_ARMS, type HeldArm } from '../../shared/heldArm'
import { RUN_TOOL_LABELS } from '../../shared/runs'
import type { CharacterGoal } from '../../shared/characterTasks'
import { saveAssetGoal, type AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import { addLibraryMotion, dropNewLibraryMotion, keyEditLibraryMotion, libraryVersionInfo, libraryVersions, parseLibraryDoc, readLibraryVersion, sameLibraryMotion, withDefaultMotionBuild } from '../mannequinLibrary'
import type { PixelDocument } from '../methods/pixel/document'
import { mannequinLayer } from '../methods/pixel/mannequin'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { encodePng } from '../png'
import { StageStore } from '../stage'
import { withStageLock } from '../stageLock'
import { JOINTS, PARTS, stageAsset } from './character'
import { isDrawn, missingCuts, readDrawn } from './drawnCuts'
import { addModelDirections, createModelMotion, modelMotionNameProblem, motionSourceLine, planFromModel, savedLoopPictures, templateMade } from './modelMotion'
import { characterModel, modelOptions, rigRefreshStage } from './modelOffer'
import { basisReference, currentRejection, latestReference, motionStageId, poseNoteView, readMotion, sameSource, settingsPath } from './motions'
import { pixelDocument, pngUrl } from './pictures'
import { buildRigMotion, MODEL_MOTION_NOTICES } from './rigMotion'
import { heldArmOf, saveHeldArm } from './heldArm'
import { readMotionDrafts } from './motionDraft'
import { rigLayer } from './rigStages'
import { weaponBoneOf } from '../methods/pixel/modelPose'
import { makeShortShape } from './shortShapes'
import { graphLock, readPinned } from './state'

type PythonOptions = { resourceRoot: string; pythonPath?: string }
type AssetTarget = { root: string; assetId: string }

const pickPath = (stage: StageStore<PixelDocument>): string => join(dirname(settingsPath(stage)), 'pick.json')

/** The base motion stage of a name (its direction motions are `<name>-<dir>`), or null when there is none. */
function baseStage(asset: AssetHandle, name: string): StageStore<PixelDocument> | null {
  const id = Object.entries(asset.meta.motions).find(([other]) => other.toLowerCase() === name.toLowerCase())?.[1]
  return id ? new StageStore<PixelDocument>(asset, motionStageId(id)) : null
}

async function readJob(asset: AssetHandle, name: string): Promise<PickJob | null> {
  const stage = baseStage(asset, name)
  return stage && await exists(pickPath(stage)) ? await readJson(pickPath(stage)) as PickJob : null
}

/** The 모형 the screen shows: the one the 06 was jointed from, else the newest confirmed 모형. */
async function screenModel(asset: AssetHandle): Promise<{ fit: MannequinFit; canvas: { width: number; height: number }; rigRefresh?: RigStageId } | null> {
  const rig = await new StageStore<PixelDocument>(asset, PARTS).latestVersion()
  const model = rig ? await characterModel(asset, rig).catch(() => null) : null
  const version = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion()
  const fit = model?.fit ?? (version && mannequinLayer(version.document)?.layer.mannequin)
  if (!fit || !version) return null
  const rigRefresh = rig && model ? await rigRefreshStage(asset, rig, model.fit).catch(() => undefined) : undefined
  return { fit: motionFit(fit, asset.meta.initialPose), canvas: { width: version.document.width, height: version.document.height }, ...(rigRefresh && { rigRefresh }) }
}

/** What runs a step through: 05, 06 and each drawn direction's 08, with their confirmed 판. */
async function readySteps(asset: AssetHandle): Promise<PickInfo['ready']> {
  const latest = async (stageId: string) => (await new StageStore<PixelDocument>(asset, stageId).latestVersion())?.version ?? null
  const steps: PickInfo['ready'] = [
    { stageId: MANNEQUIN_STAGE, label: MANNEQUIN_STAGE_LABEL, version: await latest(MANNEQUIN_STAGE) },
    { stageId: JOINTS, label: RIG_STAGE_LABELS[JOINTS], version: await latest(JOINTS) },
    { stageId: PARTS, label: RIG_STAGE_LABELS[PARTS], version: await latest(PARTS) }
  ]
  for (const dir of asset.meta.directionParts ?? []) {
    steps.push({ stageId: directionPartsStage(dir), label: directionPartsLabel(dir), version: await latest(directionPartsStage(dir)) })
  }
  return steps
}

/**
 * Each step of a press: built (its cuts are there for the inputs fixed at the start), or what it waits on. The run
 * state (queued, running) is added by the main process, which knows the queue.
 */
const replanCuts = (doc: MotionDoc): PickReplanCut[] => doc.cuts.map(({ id, label }) => ({ id, label, pose: !!doc.keys[id], hit: doc.hit?.cutId === id }))

async function jobSteps(asset: AssetHandle, job: PickJob, options?: PythonOptions): Promise<PickStep[]> {
  return Promise.all(job.stages.map(async ({ stageId, dir }) => {
    const stage = new StageStore<PixelDocument>(asset, stageId)
    const label = dir ? DIRECTION_WORDS[dir] : '기준 방향'
    if (!(await exists(settingsPath(stage)))) return { stageId, dir, label, state: 'stopped' as const, text: '동작이 지워졌습니다' }
    const settings = await readMotion(stage)
    const draft = await stage.hasDraft() ? await stage.readDraft() : null
    if (draft && sameSource(draft.origin?.inputs[0] ?? settings.source, settings.source) && isDrawn(settings)) {
      // W71: a drawn direction is built when every cut is drawn; with pose pictures only, 「이어서 짓기」 draws the rest.
      const record = await readDrawn(stage)
      const total = draft.document.frames.length
      const missing = missingCuts(draft.document, record).length
      if (missing) {
        const done = total - missing
        const what = done === 0 || draft.document.frames.every(({ id }) => record.cuts[id]?.by !== 'ai') ? '자세 그림만 지음' : `일부 컷 비어 있음 · ${done}/${total}컷 그림`
        const why = job.stop?.stageId === stageId ? ` · 컷 그리기 멈춤: ${job.stop.text}` : ''
        return { stageId, dir, label, state: 'stopped' as const, text: `${what}${why}`, retry: true, drawn: { done, total } }
      }
    }
    if (draft && sameSource(draft.origin?.inputs[0] ?? settings.source, settings.source)) {
      // W56a: a 기본 동작's after-review that did not read it as asked is said beside 「지음」; it stops nothing.
      const note = await poseNoteView(stage, draft)
      return { stageId, dir, label, state: 'built' as const, text: note?.ok === false ? '자세 검토 알림 있음' : '지음' }
    }
    const model = settings.model
    const blocks = model?.blocks
    if (model && blocks?.length) {
      const loop = await savedLoopPictures(asset, settings, options).catch(() => undefined)
      const doc = loop && !draft && !(await stage.latestVersion())
        ? await readLibraryVersion(asset.lib, 'motion', model.motionId, model.version).catch(() => null) : null
      return { stageId, dir, label, state: 'stopped' as const, planBlocked: true, loop,
        ...(doc?.kind === 'motion' && { replan: { hash: model.hash, cuts: replanCuts(doc) } }),
        text: `계획 검사에서 막힘: ${blocks.join(' / ')}` }
    }
    // A refused pose review waits on a person (the motion's 「그래도 짓기」 or 「다시 검토」), not on 「이어서 짓기」.
    // W56a: a 기본 동작 is built by the app without one, so an old refusal of it does not stop the press.
    const refused = await templateMade(asset, settings.model) ? null : await currentRejection(stage, settings, draft)
    if (refused) return { stageId, dir, label, state: 'stopped' as const, refused: true, text: `${RUN_TOOL_LABELS[refused.tool]} 자세 검토가 짓기를 거절했습니다. 이 방향을 열어 까닭을 보고 「그래도 짓기」나 다시 검토를 골라 주세요. 까닭: ${refused.note}` }
    // 리뷰 5: the direction where the press stopped says so (and why), not 「짓기 전」; pressing again runs it again.
    if (job.stop?.stageId === stageId) return { stageId, dir, label, state: 'stopped' as const, text: job.stop.text, retry: true }
    return { stageId, dir, label, state: 'waiting' as const, text: '짓기 전' }
  }))
}

export async function pickStatus(asset: AssetHandle, job: PickJob, options?: PythonOptions): Promise<PickJob & { steps: PickStep[] }> {
  const steps = await jobSteps(asset, job, options)
  const stop = job.stop?.stageId && steps.some((step) => step.stageId === job.stop!.stageId && step.state === 'built') ? null : job.stop
  return { ...job, stop, later: pendingDirections(asset, job), steps }
}

/** Include directions added after this job was started, without changing its pinned motion or built stages. */
function pendingDirections(asset: AssetHandle, job: PickJob): Direction[] {
  const existing = new Set(job.stages.map(({ dir }) => dir))
  return [...new Set([...job.later, ...(asset.meta.directionParts ?? [])])].filter((dir) => !existing.has(dir))
}

/** The 「동작 고르기」 part of the motion list, or undefined for a character without a 모형. */
/**
 * W99 k4: without a confirmed 모형, a new motion is still planned by the AI from the confirmed 기준 그림 (부위, or 손질
 * without a confirmed 부위). The body kind, when there is one, names the 기본 동작 offered as references.
 */
async function planOnly(asset: AssetHandle): Promise<Pick<PickInfo, 'planOnly'>> {
  if (!await basisReference(asset)) return {}
  const ref = assetBodyPlan(asset.meta)
  const own = ref ? templatesFor(ref) : []
  const names = own.length ? own.map(({ id, name, label, loop }) => ({ id, name, label, loop }))
    : MOTION_TEMPLATES.filter((t, i) => MOTION_TEMPLATES.findIndex(({ name }) => name === t.name) === i).map(({ id, name, loop }) => ({ id, name, label: name, loop }))
  return { planOnly: { names, body: ref ? bodyPlan(ref.template, ref.templateVersion)?.label ?? null : null } }
}

export async function pickInfo(asset: AssetHandle, python?: PythonOptions): Promise<PickInfo | undefined> {
  if (!asset.meta.partRig || !asset.meta.mannequin) {
    const plan = await planOnly(asset)
    return plan.planOnly ? { fit: null, canvas: null, directions: [], ready: [], options: [], why: MODEL_FIRST, jobs: [], ...plan } : undefined
  }
  const ready = await readySteps(asset)
  const model = await screenModel(asset)
  if (!model) return { fit: null, canvas: null, directions: [], ready, options: [], why: '모형 단계를 먼저 확정해 주세요. 동작은 캐릭터의 모형으로 미리 봅니다', jobs: [], ...await planOnly(asset) }
  const { fit } = model
  const defaults = pickDefaults(fit)
  // M10f: the drawn directions turn the model from the direction 07 drew first (its base).
  const pictures = await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).latestVersion()
  const base = pictures?.document.directions?.base
  const directions: PickInfo['directions'] = [{ dir: null, label: '기준 방향', fit }]
  for (const dir of asset.meta.directionParts ?? []) {
    const rig = await latestReference(asset, 'rig', dir)
    const placed = rig ? (await characterModel(asset, rig)).fit : pictures?.document.directions?.placements?.[dir]?.fit
    if (placed || base) directions.push({ dir, label: DIRECTION_WORDS[dir], fit: placed ?? fitFacing(fit, base!, dir) })
  }
  const offered = await modelOptions(asset)
  const options = await Promise.all(offered.options.map(async (option) => {
    const doc = await readLibraryVersion(asset.lib, 'motion', option.id, option.version) as MotionDoc
    const { matched, total } = motionMatch(doc, fit)
    const info = await libraryVersionInfo(asset.lib, 'motion', option.id, option.version).catch(() => null)
    return { ...option, doc, totalMs: motionLength(doc.cuts), parts: { match: matched, total }, fromTemplate: !!doc.from && followsValues(doc),
      ...(info?.confirmedAt ? { confirmedAt: info.confirmedAt } : {}), ...(info?.madeFor ? { madeFor: info.madeFor } : {}) }
  }))
  const jobs: PickInfo['jobs'] = []
  for (const name of Object.keys(asset.meta.motions)) {
    const job = await readJob(asset, name)
    if (job && job.name === name) jobs.push(await pickStatus(asset, job, python))
  }
  const parts = await new StageStore<PixelDocument>(asset, PARTS).latestVersion()
  const layer = parts ? rigLayer(parts.document) : undefined
  const held = await heldArmOf(asset, layer)
  const weapon = !!layer?.skeleton && weaponBoneOf(layer.skeleton, layer.parts) !== null
  const drafts = await readMotionDrafts(asset)
  const drafted = new Set(drafts.map((d) => d.libraryId))
  const defaultDocuments = new Set(defaults.map(({ doc }) => hashJson({ ...parseLibraryDoc(doc, doc.name), name: '' })))
  const libraryOptions = options.filter(({ id, doc }) => drafted.has(id) || !defaultDocuments.has(hashJson({ ...doc, name: '' })))
  return { ...model, directions, ready, ...(defaults.length ? { defaults } : {}), options: libraryOptions.map((o) => drafted.has(o.id) ? { ...o, aiDraft: true as const } : o),
    why: ready[2].version === null ? '부위를 확정하면 이 캐릭터에 지을 수 있습니다' : null, jobs,
    ...(held ? { held } : {}), ...(weapon ? { weapon } : {}), ...(drafts.length ? { drafts } : {}),
    // W99 k4 리뷰 12: before the 자세 is first confirmed, the AI plan opens on the 기준 판 alone. A confirmed 자세 being
    // edited holds 새 동작 until it is worked out again (W81 리뷰 1), as before.
    ...(ready[2].version === null ? await planOnly(asset) : {}) }
}

/**
 * 「이 캐릭터에 짓기」, the part that writes: a template's motion is saved as a confirmed library motion, then one
 * character motion per direction with a confirmed 06 or 08 is made (design 6-2), and the press is recorded with its
 * inputs fixed (리뷰 8). Pressing again with the same name goes on with that press (`resumePick`).
 *
 * M11d-2 리뷰 2: the names are checked before anything is saved, and a library motion saved for this press is taken
 * back when the character motions cannot be made. 리뷰 4: a library motion is built from the 판 the screen showed.
 */
export async function startPick(target: AssetTarget, request: PickRequest, options: PythonOptions): Promise<{ job: PickJob; resumed: boolean }> {
  const before = await stageAsset(target)
  return request.motion.kind === 'default'
    ? withDefaultMotionBuild(before.lib, request.motion.id, async () => savePick(await stageAsset(target), target, request, options))
    : savePick(before, target, request, options)
}

async function savePick(before: AssetHandle, target: AssetTarget, request: PickRequest, options: PythonOptions): Promise<{ job: PickJob; resumed: boolean }> {
  const name = request.name.trim().normalize('NFC')
  if (await readJob(before, name)) return resumePick(target, name, options)
  const problem = await modelMotionNameProblem(before, name)
  if (problem) throw new Error(problem === '같은 이름의 동작이 있습니다' ? '같은 이름의 동작이 있습니다. 다른 이름을 적어 주세요' : problem)
  let motion: PickJob['motion']
  let made: string | null = null
  if (request.motion.kind !== 'library') {
    const choice = request.motion
    const doc = choice.kind === 'default' ? await pickedDefault(before, choice.id) : choice.doc
    const template = doc.from && templateById(doc.from.template, doc.from.version)
    if (choice.kind === 'template' && (!template || !followsValues(doc))) throw new Error('동작 틀의 값으로 만든 동작이 아닙니다')
    const prefix = choice.kind === 'default' ? choice.id : template!.id
    // W60m (하 2): the same values made before point at that library motion; nothing new is saved.
    const same = await sameLibraryMotion(before.lib, prefix, { ...doc, name })
    const saved = same ?? await addLibraryMotion(before.lib, prefix, { ...doc, name }, true, before.meta.name)
    if (!same) made = saved.id
    motion = {
      id: saved.id, version: saved.version!, template: template?.id ?? null, values: doc.from?.values ?? null,
      ...(choice.kind === 'default' && { bodyDefault: true })
    }
  } else {
    const { id, version } = request.motion
    if (!(await libraryVersions(before.lib, 'motion', id)).includes(version)) throw new Error(`라이브러리 동작 ${version}판이 없습니다`)
    motion = { id, version, template: null, values: null }
  }
  try {
    await createModelMotion(target, { motionId: motion.id, name, version: motion.version }, options)
  } catch (error) {
    if (made && !baseStage(await stageAsset(target), name)) await dropNewLibraryMotion(before.lib, made)
    throw error
  }
  const asset = await stageAsset(target)
  const stages: PickJob['stages'] = []
  const later: Direction[] = []
  const base = baseStage(asset, name)!
  stages.push({ stageId: base.stageId, dir: null })
  for (const dir of asset.meta.directionParts ?? []) {
    const stage = baseStage(asset, `${name}-${dir}`)
    if (stage) stages.push({ stageId: stage.stageId, dir })
    else later.push(dir)
  }
  const job: PickJob = { name, motion, stages, later, startedAt: new Date().toISOString(), stop: null, ...(request.skipCutCleanup === true && { skipCutCleanup: true }) }
  await writeJsonAtomic(pickPath(base), job)
  return { job, resumed: false }
}

/**
 * 「이어서 짓기」 (리뷰 1): the press `name` again, its inputs as fixed at the start; built directions are kept and only
 * the rest run. 리뷰 3: a drawn direction whose 08 was confirmed since then is added now, from the same motion 판.
 */
export async function resumePick(target: AssetTarget, name: string, options: PythonOptions): Promise<{ job: PickJob; resumed: boolean }> {
  const asset = await stageAsset(target)
  const job = await readJob(asset, name)
  const base = baseStage(asset, name)
  if (!job || !base) throw new Error(`이어서 지을 동작이 없습니다: ${name}`)
  const pending = pendingDirections(asset, job)
  if (!pending.length) return { job, resumed: true }
  const { added, later } = await addModelDirections(target, job.name, pending, options)
  const next: PickJob = { ...job, stages: [...job.stages, ...added], later }
  await writeJsonAtomic(pickPath(base), next)
  return { job: next, resumed: true }
}

export async function replanPick(target: AssetTarget, name: string, change: PickReplan, options: PythonOptions,
  confirmLoss: (removed: (PickReplanCut & { number: number })[]) => Promise<boolean>
): Promise<boolean> {
  const asset = await stageAsset(target)
  const job = await readJob(asset, name)
  const item = job?.stages.find(({ stageId }) => stageId === change.stageId)
  if (!job || !item) throw new Error('다시 계획할 반복 동작이 없습니다')
  const stage = new StageStore<PixelDocument>(asset, item.stageId)
  if (await stage.hasDraft() || await stage.latestVersion()) throw new Error('이미 그림이 있는 방향은 컷 수를 바꿀 수 없습니다')
  const settings = await readMotion(stage)
  const model = settings.model
  if (!model || model.hash !== change.hash) throw new Error('동작 계획이 바뀌었습니다. 다시 확인해 주세요')
  if (!(await savedLoopPictures(asset, settings, options))) throw new Error('다시 계획할 반복 동작이 없습니다')
  const original = await readLibraryVersion(asset.lib, 'motion', model.motionId, model.version)
  if (original.kind !== 'motion') throw new Error('모형 동작이 아닙니다')
  const keep = new Set(change.keep)
  const kept = original.cuts.filter(({ id }) => keep.has(id))
  if (kept.length !== keep.size || kept.length < 2 || kept.length >= original.cuts.length) throw new Error('남길 컷을 두 개 이상 골라 주세요')
  const removed = replanCuts(original).map((cut, i) => ({ ...cut, number: i + 1 }))
    .filter(({ id, pose, hit }) => !keep.has(id) && (pose || hit))
  if (removed.length && !await confirmLoss(removed)) return false

  return graphLock(asset, () => withStageLock(join(asset.dir, '.export-lock'), async () => {
    if (await stage.hasDraft() || await stage.latestVersion()) throw new Error('이미 그림이 있는 방향은 컷 수를 바꿀 수 없습니다')
    if (!(await exists(settingsPath(stage))) || hashJson(await readMotion(stage)) !== hashJson(settings)) {
      throw new Error('동작 계획이 바뀌었습니다. 다시 확인해 주세요')
    }
    const cuts = kept.map((cut) => ({ ...cut }))
    let recipient = cuts[0]
    const byId = new Map(cuts.map((cut) => [cut.id, cut]))
    for (const cut of original.cuts) {
      const keptCut = byId.get(cut.id)
      if (keptCut) recipient = keptCut
      else recipient.ms = Math.min(MS_LIMIT.max, recipient.ms + cut.ms)
    }
    const keys = Object.fromEntries(cuts.filter(({ id }) => original.keys[id]).map(({ id }) => [id, original.keys[id]]))
    const firstId = cuts[0].id
    keys[firstId] ??= { pose: cutPose(original, original.cuts.findIndex(({ id }) => id === firstId)), ease: 'linear' }
    const edited: MotionDoc = { ...original, cuts, keys, hit: original.hit && keep.has(original.hit.cutId) ? original.hit : null, from: undefined }
    const source = await readPinned(asset, settings.source)
    const { fit } = await characterModel(asset, { stageId: source.stageId, inputs: [model.mannequin, ...source.inputs] })
    const planned = await planFromModel(asset, source.document, { ...fit, motionRest: model.motionRest, frontWalk: model.frontWalk }, edited, options)
    const same = await sameLibraryMotion(asset.lib, 'shorter-motion', edited)
    const saved = same ?? await addLibraryMotion(asset.lib, 'shorter-motion', edited, true, asset.meta.name)
    const version = saved.version!
    const { dir } = item
    try {
      const doc = await readLibraryVersion(asset.lib, 'motion', saved.id, version) as MotionDoc
      await writeJsonAtomic(settingsPath(stage), {
        ...settings, plan: planned.plan,
        request: { ...settings.request, frameCount: cuts.length, description: `${motionSourceLine(doc, version, job.name)}${dir ? ` 「${job.name}」의 ${DIRECTION_WORDS[dir]} 방향 동작입니다.` : ''}` },
        model: { ...model, motionId: saved.id, version, hash: hashJson(doc), cutIds: cuts.map(({ id }) => id), notes: planned.notes, cutNotes: planned.cutNotes, blocks: planned.blocks,
          loop: planned.loop, shapes: planned.shapes, shortBase: undefined, shortDrawn: undefined }
      })
    } catch (error) {
      if (!same) await dropNewLibraryMotion(asset.lib, saved.id)
      throw error
    }
    return true
  }))
}

/** Writes why the press stopped (or null when it goes on), so the screen says it after the app opens again. */
export async function notePickStop(target: AssetTarget, name: string, stop: PickJob['stop']): Promise<void> {
  const asset = await stageAsset(target)
  const job = await readJob(asset, name)
  const stage = baseStage(asset, name)
  if (!job || !stage) return
  await writeJsonAtomic(pickPath(stage), { ...job, stop })
}

export async function readPick(target: AssetTarget, name: string, options?: PythonOptions): Promise<(PickJob & { steps: PickStep[] }) | null> {
  const asset = await stageAsset(target)
  const job = await readJob(asset, name)
  return job ? pickStatus(asset, job, options) : null
}

/**
 * 「이 컷만 지어 보기」 (design 6-6): one cut of a motion not built yet, projected onto this character's 06 (or a
 * direction's 08) and built by `rig2d` the same way, shown and thrown away. Nothing of the asset changes but its
 * blob store (the cut's shapes).
 */
export async function tryCut(target: AssetTarget, request: { doc: MotionDoc; cut: number; dir: Direction | null; skipCutCleanup?: boolean }, options: PythonOptions): Promise<PickTry> {
  const asset = await stageAsset(target)
  const { doc } = request
  const cut = doc.cuts[request.cut]
  if (!cut) throw new Error('지어 볼 컷이 없습니다')
  const source = await latestReference(asset, 'rig', request.dir ?? undefined)
  if (!source) throw new Error(`${request.dir ? directionPartsLabel(request.dir) : '부위'}를 먼저 확정해 주세요`)
  const { fit: original } = await characterModel(asset, source)
  const fit = motionFit(original, asset.meta.initialPose)
  const adapted = motionForBody(doc, fit)
  const pose = motionPose(fit, adapted, request.cut, undefined, false)
  // Sample the original cycle before slicing it so automatic values keep the chosen cut's phase.
  const one: MotionDoc = {
    ...adapted, cuts: [{ ...cut }], keys: { [cut.id]: { pose, ease: 'step' } },
    ground: motionGround(doc), rootYCells: undefined, waves: undefined, hit: null, loop: false
  }
  const made = await planFromModel(asset, source.document, fit, one, options, request.cut)
  // W70d 리뷰 2: a block is said with the tried cut's number too.
  if (made.blocks.length) return { image: null, text: `계획 검사에서 막힘: ${made.blocks.map((block) => numberTried(block, request.cut + 1)).join(' / ')}` }
  const setup = source.document
  const document = pixelDocument(setup.width, setup.height, setup.palette)
  document.frames = [{ id: cut.id, durationMs: cut.ms }]
  const layer = setup.layers.find((item) => item.kind === 'rig-part' && 'skeleton' in item && item.skeleton)
  if (!layer || layer.kind !== 'rig-part' || !layer.skeleton) throw new Error('부위에 확정한 뼈대와 부위 그림이 없습니다')
  const previewLayer = { ...structuredClone(layer), frames: {}, poses: {} }
  const shapeContext = { fit, motion: one, skeleton: layer.skeleton, width: setup.width, height: setup.height }
  for (const group of made.shapes) {
    if (!group.wheel) continue
    const shape = await makeShortShape(asset, shapeContext, previewLayer, group)
    previewLayer.shapes.push(shape)
    made.plan.rig.poses[0].attach[group.part] = shape.id
  }
  document.layers = [previewLayer]
  document.ramps = setup.ramps
  document.tags = [{ name: doc.name, from: cut.id, to: cut.id, direction: 'forward', repeat: 1 }]
  const folder = await mkdtemp(join(tmpdir(), 'aixel-try-cut-'))
  try {
    const built = await buildRigMotion({ asset, setup, document, plan: made.plan, cuts: [cut.id], notices: MODEL_MOTION_NOTICES, skipCutCleanup: request.skipCutCleanup }, folder, options)
    const image = pngUrl(encodePng(await renderFrame(built.document, { blobs: asset.blobs }, cut.id, PREVIEW_KINDS)))
    const issues = numberTriedIssues(built.failures.filter(({ notice }) => !notice), request.cut + 1)
    const builtLayer = built.document.layers.find((item) => item.kind === 'rig-part')
    const cleanedCells = builtLayer?.kind === 'rig-part' ? builtLayer.cutCleanup?.[cut.id]?.cells.length : undefined
    const wheels = bodyPlanFor(fit).chainKinds?.filter((chain) => chain.kind === 'wheel') ?? []
    const text = adapted.travel && wheels.length && wheels.every((wheel) => !wheel.phases)
      ? '기본 바퀴에는 회전 무늬가 없어 컷마다 바퀴 모양이 같습니다.' : null
    return { image, cleanedCells, text, issues }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/**
 * W70d 25: the tried cut is built as a motion of one cut, so its checks say 「1번」 and 「컷 1」; they are said with the
 * cut's own number (`cutNumber`, from 1) so they read as the cut that was tried.
 */
export function numberTried(text: string, cutNumber: number): string {
  return text.replace(/^1번:/, `${cutNumber}번:`).replace(/^컷 1 ·/, `컷 ${cutNumber} ·`)
}

export function numberTriedIssues<T extends { text: string }>(issues: T[], cutNumber: number): T[] {
  return issues.map((issue) => ({ ...issue, text: numberTried(issue.text, cutNumber) }))
}

function pickDefaults(fit: MannequinFit) {
  return fit.template === 'humanoid' || fit.template === 'quadruped' ? [] : bodyDefaultsFor(fit)
}

async function pickedDefault(asset: AssetHandle, id: string): Promise<MotionDoc> {
  const model = await screenModel(asset)
  const option = model && pickDefaults(model.fit).find((choice) => choice.id === id)
  if (!option) throw new Error('이 몸에 맞는 기본 동작을 찾을 수 없습니다')
  return option.doc
}

/** 「키 편집으로 열기」: save the chosen basic motion as a library draft. */
export async function keyEditDraft(target: AssetTarget, doc: MotionDoc, defaultId?: string): Promise<string> {
  const asset = await stageAsset(target)
  if (defaultId) {
    const original = await pickedDefault(asset, defaultId)
    return keyEditLibraryMotion(asset.lib, defaultId, { ...original, name: doc.name })
  }
  const template = doc.from && templateById(doc.from.template, doc.from.version)
  if (!template) throw new Error('동작 틀의 값으로 만든 동작이 아닙니다')
  return keyEditLibraryMotion(asset.lib, template.id, doc)
}

export async function setGoal(target: AssetTarget, goal: CharacterGoal): Promise<void> {
  if (goal !== 'stand' && goal !== 'move') throw new Error('알 수 없는 캐릭터 목표입니다.')
  const first = await stageAsset(target)
  if (first.meta.kind !== 'character' || first.meta.method !== 'pixel') throw new Error('픽셀 캐릭터만 목표를 고를 수 있습니다.')
  await graphLock(first, () => saveAssetGoal(first.dir, goal))
}

/** M51 「들고 있는 팔」: the person's choice, kept on the character for every motion built from now on. */
export async function setHeldArm(target: AssetTarget, arm: HeldArm): Promise<void> {
  if (!HELD_ARMS.includes(arm)) throw new Error(`모르는 팔입니다: ${String(arm)}`)
  // M51 리뷰 1: through the graph lock, so a build that read the meta earlier cannot write the old choice back over it.
  const first = await stageAsset(target)
  await graphLock(first, async () => saveHeldArm(await stageAsset(target), arm))
}
