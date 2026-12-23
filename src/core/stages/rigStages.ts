import { POSE_GUIDE_RECUT, poseGuidesChanged, resolvePoseRigInputs } from './taskInputs'

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BROKEN_PARTS_CHECK, PART_REACH_CHECK, directionCheckWords } from '../../shared/rig'
import { skipPatterns } from '../../shared/checkSettings'
import type { PartGuides } from '../../shared/partGuides'
import { partGuideHash } from '../methods/pixel/guideEdits'
import type { StageCheck } from '../../shared/stages'
import { checkTrial, readCheckSettings } from '../checkSettings'
import { hashJson } from '../hash'
import { writeJsonAtomic } from '../fsx'
import { asArray, asBool, asRecord, asString } from '../../shared/json'
import { parsePixelDocument, type PixelDocument, type RigPartLayer, type RigSkeleton } from '../methods/pixel/document'
import type { RigFitJson, RigFolderJson } from '../methods/pixel/rigFolder'
import { applyFit, fitFromSkeleton, writeRigFolder, readRigFolder } from '../methods/pixel/rigFolderIo'
import { encodePng, type Rgba } from '../png'
import { partOwners } from '../methods/pixel/rigOverlay'
import { MANNEQUIN_STAGE, type MannequinFit } from '../../shared/mannequin'
import { mannequinLayer, ON_PICTURE_MIN } from '../methods/pixel/mannequin'
import { partNamesIn } from '../methods/pixel/rigNames'
import type { PartNames } from '../../shared/partNames'
import { bodyPartNames, stageBody } from '../../shared/bodyWords'
import { MODEL_JOINT_GAP, modelJointGaps, modelOverlap, rigCutModel, skeletonFromModel, usesDrawnSideLegs } from '../methods/pixel/mannequinRig'
import { CheckSupersededError } from '../draftErrors'
import { documentHash } from '../stage'
import { JOINTS, PARTS, TOUCH, type StageContext } from './character'
import { guideRgba } from '../../shared/mannequinModel'
import { body, pngUrl, reference } from './pictures'
import { guideCells, runRigPython, writeRigInputs } from './rigPython'
import { assertStageInputs, type PixelStageOptions, type PixelStageResult, type PreparedStageRun } from './runs'
import { graphLock, readDraft, readPinned, saveStageArtifacts, type SkippedCheck } from './state'
import { addWeaponBone } from '../methods/pixel/weaponBone'
import { autoWeapon, weaponFacts } from './rigWeapon'

export function rigLayer(doc: PixelDocument): RigPartLayer | undefined {
  return doc.layers.find((layer): layer is RigPartLayer => layer.kind === 'rig-part')
}

const labels: Record<string, string> = {
  tileFinish: '타일 마무리',
  rigBody: '몸 종류', boneOnFill: '그림 위의 뼈', offPicture: '그림 밖 관절', sharedLine: '팔다리 구분',
  boneLength: '뼈 길이', sides: '앞뒤 밝기', recompose: '합친 그림', crumbs: '부스러기', joints: '관절 연결',
  misassigned: '부위 배정', hidden: '가려진 곳', fit: '관절 맞춤', emptyParts: '빈 부위', tinyParts: '작은 부위',
  boneOnPart: '부위 위의 뼈', stand: '기본 자세', whole: '부위 전체', stub: '관절 쪽 끝', flex: '팔다리 굽힘',
  look: '다른 모델의 검토', weapon: '무기', brokenParts: '빈 몸통과 팔다리', partReach: '모형보다 넓은 부위', directions: '방향 그림', flipHand: '뒤집는 방향의 손', jointsChecked: '관절 검사', modelJoints: '모형과 다른 관절', modelOverlap: '모형과 손질 그림 겹침'
}

export function rigCheck(id: string, ok: boolean, text: string, level: StageCheck['level'] = 'notice'): StageCheck {
  return { id, label: labels[id] ?? id, level, ok, text, amount: '', cells: [], cellCount: 0, frameId: null, candidateId: null, proposalId: null }
}

/** 2판 2-11: the flex check's pose tags and review file names, as a person reads them. */
const POSE_TAG_WORDS: Record<string, string> = { fwd60: '앞으로 60°', back45: '뒤로 45°', bend60: '아래 마디 60° 굽힘', up: '위로 듦' }

export function plainRigText(text: string): string {
  return text
    .replace(/채운 뒤 review\/[\w-]+\.png를 봅니다/g, '채웁니다')
    .replace(/\s*—\s*review\/[\w-]+\.png를 봅니다/g, '')
    .replace(/\s*\(review\/[\w-]+\.png\)/g, '')
    .replace(/ (fwd60|back45|bend60|up) (?=조각)/g, (_all, tag: string) => ` ${POSE_TAG_WORDS[tag]} `)
    .replace(/(조각 \d+개)·(작은 구멍)/g, '$1, $2')
}

/** Python checks that stop 확정. W75 「모형보다 넓은 부위」 (partReach) may be passed with a reason, as 빈 몸통과 팔다리. */
const RIG_BLOCKS = new Set(['recompose', 'crumbs', 'guideBounds', PART_REACH_CHECK])

export interface GuideJointFinding { group: string; part: string; x: number; y: number }

export function readRigChecks(raw: unknown, names?: PartNames): StageCheck[] {
  return asArray(raw, '리그 검사').map((item) => {
    const check = asRecord(item, '리그 검사 항목')
    const id = asString(check.id, '리그 검사 이름')
    // U5: Python writes part ids (`fl_l_lo (19, 17)`); the screen shows part names (checks.json keeps the ids). A `look-`
    // line keeps its id: 「이 부위만 다시」 reads the part from it.
    const out = rigCheck(id, asBool(check.ok, '리그 검사 성공 여부') && check.severity !== 'warning',
      id.startsWith('look-') ? asString(check.detail, '리그 검사 내용') : plainRigText(partNamesIn(asString(check.detail, '리그 검사 내용'), names)), RIG_BLOCKS.has(id) ? 'block' : 'notice')
    if (id === 'guideBounds') {
      const cells = asArray(check.parts, '울타리 밖 부위').flatMap((part) =>
        guideCells(asRecord(part, '울타리 밖 부위').cells)).map(([x, y]) => ({ x, y }))
      return { ...out, label: '울타리 범위', text: cells.length ? `울타리 밖 픽셀 ${cells.length}` : '울타리 범위 안',
        cells: cells.slice(0, 200), cellCount: cells.length }
    }
    if (id === 'guideJoints') {
      const guideJoints: GuideJointFinding[] = asArray(check.joints, '울타리 밖 관절').map((item) => {
        const { group, part, joint } = asRecord(item, '울타리 밖 관절')
        const [x, y] = asArray(joint, '관절 좌표')
        if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
          throw new Error('울타리 밖 관절의 좌표를 읽을 수 없습니다')
        }
        return { group: asString(group, '울타리 묶음'), part: asString(part, '관절 부위'), x, y }
      })
      return { ...out, label: '관절 밖', text: guideJoints.length ? `관절 밖 ${guideJoints.length}` : '관절이 울타리 안에 있음',
        guideJoints }
    }
    const words = directionCheckWords(id, out.text)
    if (!words) return out
    const cells = check.cells === undefined ? [] : guideCells(check.cells).map(([x, y]) => ({ x, y }))
    return { ...out, ...words, cells: cells.slice(0, 200), cellCount: cells.length }
  })
}

/** W75: `names`, the body plan's own part names (bodyPartNames), so a saved check says 몸 앞, not the shared 몸 1. */
export function readRigCheckReport(raw: unknown, names?: PartNames): { checks: StageCheck[]; skipped: SkippedCheck[] } {
  if (Array.isArray(raw)) return { checks: readRigChecks(raw, names), skipped: [] }
  const report = asRecord(raw, '리그 검사 결과')
  return { checks: readRigChecks(report.checks, names), skipped: asArray(report.skipped, '건너뛴 리그 검사') as SkippedCheck[] }
}

export { BROKEN_PARTS_CHECK, PART_REACH_CHECK }

/**
 * 2판 2-2 「빈 몸통과 팔다리」 (06, 막음, 까닭을 적으면 넘김): in the setup cut, the root part (몸통) shows no cell, or a
 * part hanging on it (머리, 한쪽 팔이나 다리) has no cell at all with everything under it. Such a rig poses as a body
 * with a hole or a missing limb. A single small part (발, 손) left empty stays the 빈 부위 notice; a far limb hidden
 * behind the body still has cells, so it is not counted. An empty tail or fin is not counted either (M51). W75: nor
 * may a part on the near side keep cells that all hide (가까운 쪽 마디, 팔다리·지느러미·날개 alike).
 */
export function brokenPartsCheck(layer: RigPartLayer, frameId: string, sizes: ReadonlyMap<string, Rgba>, width: number, height: number, names?: PartNames): StageCheck | null {
  const body = layer.parts.filter(({ role }) => role !== 'equip' && role !== 'fx')
  const root = body.find(({ parent }) => parent === null)
  if (!root) return null
  const ids = layer.parts.map(({ id }) => id)
  const shapes = new Map(layer.shapes.map((shape) => [shape.id, shape]))
  const own = new Map<string, number>()
  const index = new Map(ids.map((id, i) => [id, i]))
  for (const place of layer.frames[frameId] ?? []) {
    const image = shapes.get(place.shapeId) && sizes.get(shapes.get(place.shapeId)!.image.hash)
    if (!image) continue
    let cells = 0
    for (let i = 3; i < image.data.length; i += 4) if (image.data[i] !== 0) cells++
    own.set(place.partId, (own.get(place.partId) ?? 0) + cells)
  }
  const top = partOwners(layer, frameId, sizes, width, height)
  const rootShown = top.reduce((n, at) => n + (at === index.get(root.id) ? 1 : 0), 0)
  const under = (id: string): string[] => [id, ...body.filter(({ parent }) => parent === id).flatMap((child) => under(child.id))]
  // M51: a tail or fin with no cell is a body drawn without one (네발 몸 틀 always has 꼬리), not a missing limb.
  const optional = ({ id, name }: { id: string; name: string }): boolean => /^(tail|fin)(_|$)/.test(id) || /꼬리|지느러미/.test(name)
  const lost = body.filter(({ parent }) => parent === root.id).filter((p) => !optional(p)).filter(({ id }) => under(id).every((part) => !own.get(part)))
  // W75: a plan made of parts names its parts itself (the stored name of 물고기 `fin_l` is 「fin l」).
  const named = ({ id, name }: { id: string; name: string }): string => names?.[id] ?? name
  // W75: a part on the near side (the camera's side) with cells that all hide under other parts lost its picture to
  // a neighbour (the 태엽 쥐's lower foreleg to its foot): nothing should hide it. Far parts may hide behind the body;
  // a near part with no cell at all is a body drawn without it (a folded wing), the 빈 부위 notice.
  // Equipment in front (a shield over the hand) is the picture, so only body parts count as hiding one.
  const bodyIds = new Set(body.map(({ id }) => id))
  const bodyTop = partOwners({ ...layer, frames: { [frameId]: (layer.frames[frameId] ?? []).filter(({ partId }) => bodyIds.has(partId)) } }, frameId, sizes, width, height)
  const near = new Set((layer.skeleton?.bones ?? []).filter(({ side }) => side === 'near').map(({ partId }) => partId))
  const hidden = body.filter(({ id }) => near.has(id) && (own.get(id) ?? 0) > 0 && !bodyTop.some((at) => at === index.get(id)))
  const words = [...(rootShown === 0 ? [`${named(root)} 보이는 픽셀 0개`] : []), ...lost.map((part) => `${named(part)}부터 끝까지 0픽셀`),
    ...hidden.map((part) => `가까운 쪽 ${named(part)} 보이는 픽셀 0개`)]
  return {
    ...rigCheck(BROKEN_PARTS_CHECK, words.length === 0, words.length === 0 ? '몸통과 팔다리에 픽셀 있음'
      : `${words.join(', ')} · 움직이면 몸에 구멍이 나거나 팔다리가 사라질 수 있음`, 'block'),
    amount: words.length ? `${words.length}곳` : '', frameId
  }
}

/** M10c 「모형과 다른 관절」: 05 joints moved away from the model's projection (알림; the picture wins). */
export function modelJointsCheck(skeleton: RigSkeleton, fit: MannequinFit): StageCheck {
  const gaps = modelJointGaps(skeleton, fit)
  const shown = gaps.slice(0, 6).map(({ label, cells }) => `${label} ${cells}픽셀`).join(', ')
  return {
    ...rigCheck('modelJoints', gaps.length === 0, gaps.length === 0 ? `모든 관절 · 모형과 ${MODEL_JOINT_GAP}픽셀 이내`
      : `모형과 ${MODEL_JOINT_GAP}픽셀 넘게 다른 관절 ${gaps.length}개: ${shown}${gaps.length > 6 ? ' …' : ''} · 그림 우선`),
    amount: `${gaps.length}개`,
    joints: gaps.map(({ id }) => id)
  }
}

/**
 * M10c 「모형과 04 겹침」 (05, 알림): how much of the 04 picture the 모형 covers and which parts lie off it, with the
 * uncovered painted cells marked.
 */
export function modelOverlapCheck(fit: MannequinFit, picture: Rgba, frameId: string, skeleton?: RigSkeleton): StageCheck {
  const o = modelOverlap(fit, picture)
  const share = o.painted ? Math.round((o.covered / o.painted) * 100) : 0
  const onPicture = o.modelCells ? Math.round((o.covered / o.modelCells) * 100) : 0
  const ok = onPicture >= ON_PICTURE_MIN && o.off.length === 0
  const coverage = `모형이 덮은 그림 ${share}%(${o.covered}/${o.painted}픽셀) · 그림 안 모형 ${onPicture}%`
  const words = skeleton && usesDrawnSideLegs(fit, picture, skeleton) ? [
    coverage,
    o.uncovered.length ? `덮지 않은 픽셀 ${o.uncovered.length}개` : '',
    '손질 그림의 다리를 따라 부위 배정'
  ] : [
    coverage,
    o.uncovered.length ? `덮지 않은 픽셀 ${o.uncovered.length}개 · 가까운 관절의 부위에 배정` : '',
    o.off.length ? `그림과 어긋난 부위 ${o.off.map(({ label, share }) => `${label} ${share}%`).join(', ')}` : '',
    o.hidden.length ? `가려진 부위 ${o.hidden.map(({ label }) => label).join(', ')} · 모형 모양으로 가려진 곳만 채움` : '',
    ok ? '' : '모형을 다시 맞춘 뒤 모형에서 관절 채우기'
  ]
  const overlay = guideRgba(o.mask, null)
  const data = picture.data.slice()
  for (let i = 0; i < data.length; i += 4) {
    if (!overlay[i + 3]) continue
    if (!data[i + 3]) data.set(overlay.subarray(i, i + 4), i)
    else {
      for (let channel = 0; channel < 3; channel++) {
        data[i + channel] = Math.round((data[i + channel] + overlay[i + channel]) / 2)
      }
    }
  }
  return {
    ...rigCheck('modelOverlap', ok, words.filter(Boolean).join(' · ')), amount: `그림 덮음 ${share}% · 그림 위 ${onPicture}%`,
    cells: o.uncovered.slice(0, 200), cellCount: o.uncovered.length, frameId,
    pictureUrl: pngUrl(encodePng({ ...picture, data }))
  }
}

export function rigBodyCheck(ctx: Pick<StageContext, 'asset'>, doc: PixelDocument): StageCheck {
  const expected = ctx.asset.meta.partRig
  const found = rigLayer(doc)?.skeleton?.body
  const ok = expected !== undefined && expected === found
  const kinds = { biped: '두발', quadruped: '네발', custom: '직접 구성' }
  return rigCheck('rigBody', ok, ok ? `에셋과 뼈대의 몸 종류가 모두 ${kinds[expected]}입니다.`
    : `에셋의 몸 종류는 ${expected ? kinds[expected] : '미지정'}, 뼈대는 ${found ? kinds[found] : '미지정'}입니다. 에셋의 몸 종류에 맞는 뼈대로 관절을 시작해 주세요.`, 'block')
}

function starterSkeleton(kind: NonNullable<RigSkeleton['body']>, image: Rgba): RigSkeleton {
  let left = image.width, right = -1, top = image.height, ground = -1
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (!image.data[(y * image.width + x) * 4 + 3]) continue
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      ground = Math.max(ground, y)
    }
  }
  if (right < left) throw new Error('손질 그림에 관절을 맞출 기준 그림이 없습니다')
  const at = (x: number, y: number) => ({ x: Math.round(left + x * (right - left)), y: Math.round(top + y * (ground - top)) })
  const skeleton: RigSkeleton = { body: kind, groundY: ground, height: ground - top + 1, bones: [], ik: {}, tips: {}, rest: null }
  const add = (id: string, parent: string | null, x: number, y: number, partId = id) => {
    const pivot = at(x, y)
    skeleton.bones.push({ id, parent, partId, pivot, radius: Math.max(1, Math.round((right - left + 1) * (parent ? 0.09 : 0.2))) })
    return pivot
  }
  const limb = (name: string, parent: string, x: number, y: number, endX: number, endY: number, bend: 1 | -1) => {
    const upper = `${name}_up`, lower = `${name}_lo`
    add(upper, parent, x, y)
    add(lower, upper, (x + endX) / 2 + bend * 0.02, (y + endY) / 2)
    skeleton.ik[name] = { bones: [upper, lower], end: at(endX, endY), bend }
  }
  if (kind === 'biped') {
    add('torso', null, 0.49, 0.54)
    add('head', 'torso', 0.53, 0.31)
    skeleton.tips.head = at(0.56, 0.03)
    limb('arm_far', 'torso', 0.54, 0.36, 0.80, 0.58, -1)
    limb('arm_near', 'torso', 0.43, 0.37, 0.25, 0.66, 1)
    limb('leg_far', 'torso', 0.53, 0.56, 0.71, 0.97, -1)
    limb('leg_near', 'torso', 0.44, 0.57, 0.32, 0.99, 1)
  } else if (kind === 'quadruped') {
    add('spine', null, 0.34, 0.49)
    add('chest', 'spine', 0.64, 0.43, 'spine')
    add('head', 'chest', 0.78, 0.27)
    add('tail', 'spine', 0.25, 0.47)
    skeleton.tips = { head: at(0.97, 0.10), tail: at(0.03, 0.35) }
    limb('fl_far', 'chest', 0.69, 0.53, 0.80, 0.98, -1)
    limb('fl_near', 'chest', 0.63, 0.55, 0.62, 0.99, 1)
    limb('hl_far', 'spine', 0.34, 0.55, 0.38, 0.98, -1)
    limb('hl_near', 'spine', 0.29, 0.55, 0.20, 0.99, 1)
  } else {
    add('torso', null, 0.50, 0.67)
    skeleton.tips.torso = at(0.50, 0.15)
  }
  skeleton.rest = {
    pivots: Object.fromEntries(skeleton.bones.map(({ id, pivot }) => [id, pivot])),
    ends: Object.fromEntries(Object.entries(skeleton.ik).map(([id, chain]) => [id, chain.end]))
  }
  const slots = new Map<string, NonNullable<RigSkeleton['slots']>[number]>()
  for (const { id, partId } of skeleton.bones) {
    const slot = slots.get(partId)
    if (slot) slot.bones.push(id)
    else slots.set(partId, { id: partId, bone: id, bones: [id], shown: true })
  }
  const depth = (id: string) => id.includes('_far') || id === 'tail' ? 0 : id.includes('_near') ? 2 : 1
  skeleton.slots = [...slots.values()].sort((a, b) => depth(a.id) - depth(b.id))
  return skeleton
}

/** W56b: the skeleton filled from the 모형 with a weapon bone when the app makes one by itself (`autoWeapon`). */
async function withHeldWeapon(asset: StageContext['asset'], fit: MannequinFit, picture: Rgba, skeleton: RigSkeleton): Promise<RigSkeleton> {
  const item = autoWeapon(await weaponFacts(asset, fit, picture, skeleton))
  return item ? addWeaponBone(skeleton, item) : skeleton
}

export function shownSlots(rig: RigFolderJson, skeleton: RigSkeleton): void {
  for (const slot of rig.slots) {
    const source = skeleton.slots?.find(({ id }) => id === slot.name)
    if (source?.shown && !source.fx) slot.part = slot.name
  }
}

/**
 * The 04 picture a rig stage cuts, the 05 joints 06 cuts by, and the 3D model the joints were filled from (M10c): 05
 * pins the model next to 04; 06 finds it among the inputs of the 05 version it uses. Null without a model.
 */
export async function setupInputs(prepared: PreparedStageRun) {
  // W74 C3: a run on a 자세 확인 draft reads the drafts the pose calculation used (A2), so every rig run takes one path.
  if (prepared.pose) return resolvePoseRigInputs(prepared.asset, prepared.ctx.id, prepared.pose.source)
  const first = prepared.inputs[0]
  if (!first) throw new Error('앞 단계를 먼저 확정해 주세요')
  const pinned = await readPinned(prepared.asset, first)
  if (prepared.ctx.id !== PARTS) {
    const ref = prepared.inputs.find(({ stageId }) => stageId === MANNEQUIN_STAGE)
    if (!ref) return { setup: pinned.document, joints: null, model: null }
    const model = await readPinned(prepared.asset, ref)
    const fitted = model.inputs.find(({ stageId }) => stageId === TOUCH)
    if (fitted && fitted.version !== first.version) throw new Error(`모형이 손질 ${fitted.version}판에 맞춰져 있습니다. 모형을 손질 ${first.version}판에 다시 맞추세요`)
    return { setup: pinned.document, joints: null, model: modelFit(model.document) }
  }
  const touch = pinned.inputs.find(({ stageId }) => stageId === TOUCH)
  if (!touch) throw new Error('관절 확정 판에서 사용한 손질 판을 찾을 수 없습니다')
  const ref = pinned.inputs.find(({ stageId }) => stageId === MANNEQUIN_STAGE)
  return { setup: (await readPinned(prepared.asset, touch)).document, joints: pinned.document, model: ref ? modelFit((await readPinned(prepared.asset, ref)).document) : null }
}

export function modelFit(doc: PixelDocument): MannequinFit {
  const found = mannequinLayer(doc)
  if (!found) throw new Error('모형 판에 모형이 없습니다')
  return found.layer.mannequin
}

export async function runRigStage(prepared: PreparedStageRun, dir: string, options: PixelStageOptions): Promise<PixelStageResult> {
  const { asset, ctx, baseDocument } = prepared
  if (!baseDocument) throw new Error('실행할 그림이 없습니다')
  const check = prepared.task.kind === 'check'
  if (ctx.id === PARTS && prepared.draft && poseGuidesChanged(baseDocument, prepared.draft.origin?.pose)) {
    throw new Error(POSE_GUIDE_RECUT)
  }
  const sources = await (prepared.pose ? resolvePoseRigInputs(asset, ctx.id, prepared.pose.source) : setupInputs(prepared))
  const previousParts = prepared.draft?.origin?.inputs[0]?.hash === prepared.inputs[0]?.hash ? prepared.draft?.document : undefined
  const result = await calculateRigStage({ ctx, baseDocument, check, previousParts, guides: ctx.id === PARTS ? rigLayer(baseDocument)?.guides : undefined, ...sources }, dir, {
    resourceRoot: prepared.resourceRoot, pythonPath: options.pythonPath ?? prepared.pythonPath, signal: options.signal, progress: options.progress
  })
  if (check) await graphLock(asset, async () => {
    options.signal?.throwIfAborted()
    await assertStageInputs(prepared)
    const current = await readDraft(ctx)
    if (!current || documentHash(current.document) !== documentHash(baseDocument)) throw new CheckSupersededError('검사하는 사이 리그 작업본이 바뀌었습니다')
    const { checks, proposals, skipped } = result
    await saveStageArtifacts(ctx, baseDocument, { checks, proposals, skipped })
  })
  options.progress?.('리그 검사를 마쳤습니다', 1, 1)
  return result
}

interface RigCalculation {
  ctx: Pick<StageContext, 'asset' | 'id'>
  setup: PixelDocument
  joints: PixelDocument | null
  model: MannequinFit | null
  baseDocument: PixelDocument
  previousParts?: PixelDocument
  blockCut?: import('../../shared/partGuides').GuideCutInput
  guides?: PartGuides
  slotOrder?: string[]
  check?: boolean
}

export type RigCalculationOptions = Pick<PixelStageOptions, 'pythonPath' | 'signal' | 'progress'> & { resourceRoot: string }

export async function withRigWorkFolder<T>(calculate: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'aixel-rig-'))
  try {
    return await calculate(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Calculates from caller-supplied documents. Stage checks, drafts and versions are written by callers. */
export async function calculateRigStage(input: RigCalculation, dir: string, options: RigCalculationOptions): Promise<PixelStageResult> {
  const { ctx, setup, joints, model, baseDocument, previousParts, check = false } = input
  const { asset } = ctx
  const kind = asset.meta.partRig
  if (!kind) throw new Error('에셋에 부위 리그 몸 종류를 먼저 정해 주세요')
  const method = { blobs: asset.blobs }
  const dither = new Set<number>()
  const setupImage = await body(asset, setup, dither)
  const base = encodePng(setupImage)
  let source = documentHash(baseDocument)
  const skip = skipPatterns(ctx.id, await readCheckSettings(asset), checkTrial())
  const execute = (mode: Parameters<typeof runRigPython>[1]) => runRigPython(dir, mode, source, options, { skip, reviewOnly: mode === 'look-input' })
  let document = baseDocument
  let checks: StageCheck[] = []
  let skipped: SkippedCheck[] = []
  options.progress?.(ctx.id === JOINTS ? '관절을 확인합니다' : '부위를 확인합니다', 0, 1)
  if (ctx.id === JOINTS) {
    const previous = rigLayer(baseDocument)
    if (previous && !rigBodyCheck(ctx, baseDocument).ok) {
      checks = [rigBodyCheck(ctx, baseDocument)]
      if (!check) throw new Error(checks[0].text)
    } else {
      if (check && !previous) throw new Error('관절 작업본을 먼저 만들어 주세요')
      // M10c: with the model pinned, the joints start from the model and Python's propose does not run. M11b: a
      // `custom` rig with a body plan too; one without a 모형 (a migrated rig) starts as before.
      const fromModel = !previous && model !== null
      const initial: RigPartLayer = previous ?? {
        id: 'rig', name: '관절', kind: 'rig-part', visible: true, parts: [], shapes: [], frames: {},
        skeleton: fromModel ? await withHeldWeapon(asset, model, setupImage, skeletonFromModel(model, kind, setupImage)) : starterSkeleton(kind, setupImage)
      }
      const files = await writeRigFolder(setup, initial, method, { char: asset.meta.name, frameId: setup.frames[0].id, moves: [] })
      shownSlots(files.rig, initial.skeleton!)
      await writeRigInputs(dir, files)
      await writeFile(join(dir, 'base.png'), base)
      const layer = previous || fromModel ? initial : {
        ...initial, skeleton: applyFit(initial.skeleton!, await (await execute('propose')).json('fit.json') as RigFitJson)
      }
      await writeJsonAtomic(join(dir, 'fit.json'), fitFromSkeleton(layer.skeleton!))
      document = previous ? baseDocument : { ...setup, layers: [...setup.layers, layer] }
      const report = readRigCheckReport(await (await execute('joints')).json('checks.json'), bodyPartNames(stageBody(asset.meta)))
      checks = [rigBodyCheck(ctx, document), ...report.checks]
      skipped = report.skipped
    }
  } else {
    const pinnedRig = joints && rigLayer(joints)
    if (!pinnedRig?.skeleton || pinnedRig.skeleton.body !== kind) throw new Error('에셋의 몸 종류와 같은 관절 판을 확정해 주세요')
    const old = check ? baseDocument : previousParts
    const oldParts = old && rigLayer(old)
    if (check && !oldParts?.parts.length) throw new Error('검사할 부위 작업본을 먼저 만들어 주세요')
    const guides = ctx.id === PARTS ? check ? oldParts?.guides : input.guides : undefined
    const moves = oldParts?.moves ?? []
    const saved = old && oldParts && await writeRigFolder(old, oldParts, method, { char: asset.meta.name, frameId: old.frames[0].id, moves })
    const files = check && saved ? saved : await writeRigFolder(setup, pinnedRig, method, { char: asset.meta.name, frameId: setup.frames[0].id, moves })
    if (!check) {
      shownSlots(files.rig, pinnedRig.skeleton)
      if (saved) {
        const slots = new Map(saved.rig.slots.filter(({ fx, part }) => fx && part && saved.parts[part]).map((slot) => [slot.name, slot]))
        files.rig.slots = files.rig.slots.map((slot) => {
          const fx = slots.get(slot.name)
          if (fx?.part) files.parts[fx.part] = saved.parts[fx.part]
          return fx ?? slot
        })
      }
    }
    if (!check && input.slotOrder) {
      const positions = new Map(input.slotOrder.map((id, index) => [id, index]))
      const ordered = files.rig.slots.filter(({ name }) => positions.has(name))
        .sort((a, b) => positions.get(a.name)! - positions.get(b.name)!)
      let next = 0
      files.rig.slots = files.rig.slots.map((slot) => positions.has(slot.name) ? ordered[next++] : slot)
    }
    if (guides) {
      if (guides.width !== setup.width || guides.height !== setup.height) throw new Error('울타리와 손질 그림의 크기가 다릅니다')
      source = hashJson([source, partGuideHash(guides, files.rig.slots.map(({ name }) => name))])
    }
    await writeRigInputs(dir, files, guides)
    if (input.blockCut && !check) await writeJsonAtomic(join(dir, 'guides.json'), input.blockCut)
    await writeFile(join(dir, 'base.png'), base)
    if (!check) await writeJsonAtomic(join(dir, 'moves.json'), moves)
    // W75: a check run gets the model too, so 「모형보다 넓은 부위」 is judged again and does not vanish on 다시 검사.
    if (model) await writeJsonAtomic(join(dir, 'model.json'), rigCutModel(model, setupImage, pinnedRig.skeleton))
    const output = await execute(check ? 'look-input' : 'recut')
    const report = readRigCheckReport(await output.json('checks.json'), bodyPartNames(stageBody(asset.meta)))
    checks = report.checks
    skipped = report.skipped
    // M10c: the bend sheet goes with the flex check, so 06 shows it beside the empty parts and joint failures.
    const flexFile = ['review/flex-4x.png', 'look/flex-4x.png'].find((name) => output.files.includes(name))
    if (flexFile) {
      const picture = (await asset.blobs.put(await output.read(flexFile), 'png')).hash
      checks = checks.map((c) => (c.id === 'flex' ? { ...c, picture } : c))
    }
    if (!check) {
      const frameId = setup.frames[0].id
      const result = await readRigFolder({ ...await output.rigFolder(), guides }, method, { layerId: 'rig', frameId, dither })
      const oldPlacements = ctx.id === PARTS && old && oldParts?.frames[old.frames[0].id]
      if (oldPlacements) {
        const depth = new Map(oldPlacements.map(({ partId, z }) => [partId, z]))
        result.layer.frames[frameId] = result.layer.frames[frameId].map((place) => ({ ...place, z: depth.get(place.partId) ?? place.z }))
      }
      const original = reference('base-reference', '손질 그림', await asset.blobs.put(base, 'png'), false)
      // These effects get new slots in the rebuilt document, so old reference offsets no longer apply.
      const effects = (old ?? setup).layers.filter(({ kind }) => kind === 'fx').map(({ orderOffset: _offset, ...layer }) => layer)
      document = { ...setup, layers: [original, { ...result.layer, moves: result.moves }, ...effects] }
    }
  }
  // Parsed as the store will save it: a skeleton with sides is schema 4, and the checks go under that hash.
  return { document: parsePixelDocument(document), checks, proposals: [], skipped }
}
