import { isPortrait } from '../../shared/initialPose'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { assetBodyTemplate, bodySlides, motionBodyNames, motionPartText } from '../../shared/bodyWords'
import type { MannequinTemplate } from '../../shared/mannequin'
import { partLabel, type PartNames } from '../../shared/partNames'
import { assetBodyPlan } from '../../shared/bodyPlan'
import { checkIsOff, checkKeyOf } from '../../shared/checkSettings'
import { isMotionStage, isPictureRigIssue, MOTION_REVIEW_CHECK, reviewNoWords, type ModelSource, type MotionKind, type MotionList, type MotionMeasurement, type MotionPicture, type MotionPlan, type MotionRequest, type MotionReviewIssue, type MotionView, type PoseOverride, type PoseReview, type RigMotionIssue } from '../../shared/motions'
import { CONFIRM_REASON_LIMIT } from '../../shared/tileKinds'
import { planStaleCuts, type AiMotionPlan } from '../../shared/motionPlan'
import { isPoseCopy, lookOf, rewalkOffer } from './motionPose'
import { polishPlan } from './motionPolishPlan'
import type { CellsChange } from '../methods/pixel/cells'
import { nearestColor } from '../methods/pixel/tools/color'
import { motionParts } from './motionLayers'
import { foreignCells } from './motionResultChecks'
import { keepCut, polishProducers, poseStamp, readPolish, savePolish } from './motionPolishState'
import { polishView } from './motionPolishView'
import { poseRoom, roomOf, wideAsked, widened } from './planCanvas'
import { handEditedCuts, planChecks, planGround, planWithDraftTimes } from './plannedMotion'
import { DIRECTION_WORDS, DIRECTIONS_STAGE, directionPartsLabel, directionPartsStage, mirroredMotionFrom, type Direction, type DirectionSetName, type RigMotionPlan } from '../../shared/rig'
import type { RunWorker } from '../../shared/runs'
import type { StageTarget } from '../../shared/stages'
import { motionIdFor, outlineRule, rigConfigurationNumber, saveAssetMeta, type AssetHandle } from '../asset'
import { checkTrial, offRowsFor, readCheckSettings } from '../checkSettings'
import { finishPreviewFor } from './finishStep'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import type { JsonValue } from '../../shared/json'
import { BASE_PICTURE, motionFrames } from '../methods/pixel'
import { parsePixelDocument, type PixelDocument } from '../methods/pixel/document'
import { UNMAPPED_BONES_GUIDE } from '../methods/pixel/modelPose'
import { BODY_KINDS, currentCutCleanup, renderFrame } from '../methods/pixel/render'
import { findRigLayer } from '../methods/pixel/rigChanges'
import { partOwners } from '../methods/pixel/rigOverlay'
import { decodePng, encodePng, type Rgba } from '../png'
import { documentHash, StageStore, type DraftFile, type InputRef, type VersionFile } from '../stage'
import { exportStageOf } from './kinds'
import { withStageLock } from '../stageLock'
import { dropClaim, stageClaims, withRunClaims, type RunClaim } from '../runClaims'
import { pinnedAssetInputs } from './assetInputs'
import { mannequinProblem, PARTS, partRigProblem, stageAsset, TOUCH } from './character'
import { characterTaskIds } from './characterTaskKinds'
import { pngUrl } from './pictures'
import { pendingHandConflicts, templateMade } from './modelMotion'
import { handCarryView, handConflictView, resolveHandConflicts } from './handCarry'
import { modelOptions, modelUpdate, rigRefreshStage } from './modelOffer'
import { pickInfo } from './motionPick'
import { shortView } from './shortShapes'
import { strideView, type SavedStrides } from './strides'
import { cutKinds, cutViews, drawnBlocks as drawnBlockWords, drawnRunReceipts, ensureDrawnFile, isDrawn, pictureOf, readDrawn } from './drawnCuts'
import { graphLock, readPinned, versionRef, type SkippedCheck } from './state'
import { bundleHistory, readPublishedBundle } from '../exportBundle'

type AssetTarget = Omit<StageTarget, 'stageId'>
export type MotionTool = 'claude' | 'codex'

export interface MotionSettings {
  request: MotionRequest
  plan: MotionPlan
  source: InputRef
  keptThrough?: InputRef
  imported?: { smooth: boolean; anchor: { x: number; y: number }; directions?: { set: DirectionSetName; base: Direction } }
  /** M10d: made from a library 모형 동작 (its 판, the character's 모형 판, the cut ids and the projection notes). */
  model?: ModelSource
  /**
   * M10f: a direction's motion (design 7-4): built on that direction's 08 부위, exported with `of` (the base direction's
   * motion name) and `dir` so the game picks it when the character faces that way.
   */
  dir?: Direction
  of?: string
  /** W71: how a rig motion's cuts are made (`drawn`: an AI draws each cut from its pose picture). Missing: `parts`. */
  picture?: MotionPicture
  /**
   * W99 k4 ②안: the AI planned the cuts and a person edits the plan before one sheet is drawn. The plan's cuts are the
   * `draw` plan's rows (same order and times); the 기준 그림 is the rig character's 부위 like a drawn motion's.
   */
  aiPlan?: AiMotionPlan
  /** W166: the motion id this one is drawn in the place of. That motion's 판 is what the game gets until this one is confirmed. */
  replaces?: string
  /** W201: how far the body goes in each cut, as a person set it on one picture. Missing: the app reads it from the feet. */
  strides?: SavedStrides
}

/** A motion made before poses came first, or by turning 부위: its cuts stay, and new ones start in 「자세 정하기」 (W166). */
export const needsPose = (settings: Pick<MotionSettings, 'aiPlan' | 'plan'>): boolean => settings.aiPlan ? !settings.aiPlan.pose : settings.plan.kind === 'rig'
/** The plan kind a motion's 기준 그림 is looked up by: an AI-planned motion of a rig character builds on 부위. */
export const motionSourceKind = (settings: Pick<MotionSettings, 'plan' | 'aiPlan'>): MotionKind => settings.aiPlan ? settings.aiPlan.basis ?? 'rig' : settings.plan.kind

export const motionStageId = (id: string): string => `motion-${id}`
export const settingsPath = (stage: StageStore<PixelDocument>): string => join(stage.dir, 'motion.json')
const reviewPath = (stage: StageStore<PixelDocument>, hash: string): string => join(stage.dir, 'reviews', `${hash}.json`)
export const producerPath = (stage: StageStore<PixelDocument>, runId: string): string => join(stage.dir, 'producers', `${runId}.json`)

/** A rig run's rejected pose review, with what it was given (`settingsHash`, `draftHash`, the run's task). */
export const poseReviewPath = (stage: StageStore<PixelDocument>, runId: string): string => join(stage.dir, 'pose-reviews', `${runId}.json`)
export const poseOverridesPath = (stage: StageStore<PixelDocument>): string => join(stage.dir, 'pose-overrides.json')
/** W55b: a pose review that let the build go and what it still said (그림 흠), by the run that built the cuts. */
export const poseNotePath = (stage: StageStore<PixelDocument>, runId: string): string => join(stage.dir, 'pose-notes', `${runId}.json`)

/**
 * The passing pose review of the run that built the draft, or (W56a) the newest after-review of a 기본 동작 the app
 * built (`of` that run), or null.
 */
export async function poseNoteView(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument> | null): Promise<PoseReview | null> {
  const runId = draft?.origin?.runId
  if (!runId || !/^[\w-]+$/.test(runId)) return null
  if (await exists(poseNotePath(stage, runId))) return await readJson(poseNotePath(stage, runId)) as PoseReview
  const dir = join(stage.dir, 'pose-notes')
  if (!await exists(dir)) return null
  const notes = await Promise.all((await readdir(dir)).filter((name) => name.endsWith('.json')).map(async (name) => await readJson(join(dir, name)) as PoseReview))
  return notes.filter((note) => note.of === runId).sort((a, b) => a.at.localeCompare(b.at)).at(-1) ?? null
}

export interface PoseRejection extends PoseReview {
  task: string
  settingsHash: string
  draftHash: string | null
}

/** The newest rejected pose review of a first build that still fits the plan and the draft as they are. */
export async function currentRejection(stage: StageStore<PixelDocument>, settings: MotionSettings, draft: DraftFile<PixelDocument> | null, reviews?: PoseRejection[]): Promise<PoseRejection | null> {
  const draftHash = draft ? documentHash(draft.document) : null
  return (reviews ?? await readPoseRejections(stage)).filter((r) => r.task === 'stage' && r.settingsHash === hashJson(settings) && r.draftHash === draftHash)
    .sort((a, b) => a.at.localeCompare(b.at)).at(-1) ?? null
}

export async function readPoseRejections(stage: StageStore<PixelDocument>): Promise<PoseRejection[]> {
  const dir = join(stage.dir, 'pose-reviews')
  if (!await exists(dir)) return []
  return Promise.all((await readdir(dir)).filter((name) => name.endsWith('.json')).map(async (name) =>
    await readJson(join(dir, name)) as PoseRejection))
}

export async function readPoseOverrides(stage: StageStore<PixelDocument>): Promise<PoseOverride[]> {
  return await exists(poseOverridesPath(stage)) ? await readJson(poseOverridesPath(stage)) as PoseOverride[] : []
}

export const retryPath = (stage: StageStore<PixelDocument>, source: InputRef): string => join(stage.dir, 'retries', `v${source.version}.json`)

export const sameSource = (a: InputRef | undefined, b: InputRef): boolean =>
  a?.stageId === b.stageId && a.version === b.version && a.hash === b.hash

export async function motionGeneration(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument> | null) {
  const runId = draft?.origin?.runId
  if (!runId) return null
  const path = producerPath(stage, runId)
  return await exists(path) ? await readJson(path) as { kind?: MotionKind; frameIds?: string[]; poses?: string[]; rig?: RigMotionPlan } : null
}

/** The newest confirmed picture a motion builds on: 04, 06, or (M10f) the 08 of the motion's direction. */
export function latestReference(asset: AssetHandle, kind?: MotionKind, dir?: Direction) {
  return new StageStore<PixelDocument>(asset, kind === 'rig' ? dir ? directionPartsStage(dir) : PARTS : TOUCH).latestVersion()
}

/**
 * W99 k4: the character's 기준 판, one rule for 계획, 그리기, 다시 열기 and 보내기 (`bundleStage`): the confirmed 06 부위 of
 * a part-rig character, else the confirmed 04 손질 (a part rig whose 06 is not confirmed yet included).
 */
export async function basisReference(asset: AssetHandle) {
  return (asset.meta.partRig ? await latestReference(asset, 'rig') : null) ?? await latestReference(asset)
}

/**
 * The newest 기준 판 a motion is held to (its 「앞이 바뀜」 and 「새 기준 고르기」): an AI-planned motion follows the
 * character's 기준 판 (`basisReference`), so one planned on 04 is told when 06 is first confirmed; others their kind's.
 */
export function motionReference(asset: AssetHandle, settings: Pick<MotionSettings, 'plan' | 'aiPlan' | 'dir' | 'imported'>) {
  if (settings.imported) return basisReference(asset)
  if (settings.aiPlan?.pose) return drawnReference(asset, settings.dir)
  return settings.aiPlan && !settings.dir ? basisReference(asset) : latestReference(asset, motionSourceKind(settings), settings.dir)
}

/** W126: the whole picture a redrawn motion follows: the confirmed 04, or the 07 that drew the direction. Never 부위. */
export async function drawnReference(asset: AssetHandle, dir?: Direction) {
  if (!dir) return latestReference(asset)
  const pictures = await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).latestVersion()
  return pictures?.document.directions?.drawn[dir] ? pictures : null
}

/** W71 2-4: who drew a drawn motion's cuts. Codex and Claude both draw with Codex image generation; agy is left unnamed so either reviews. */
export const drawnTool = (worker: RunWorker): MotionTool | null =>
  worker.type === 'cli' && (worker.choice.tool === 'claude' || worker.choice.tool === 'codex') ? 'codex' : null

export const motionSourceLabel = (kind: MotionKind, dir?: Direction): string => kind === 'rig' ? dir ? directionPartsLabel(dir) : '부위' : dir ? '방향 그림' : '손질'

export function motionReferenceImage(asset: AssetHandle, doc: PixelDocument, dir?: Direction) {
  const turned = dir && doc.directions?.drawn[dir]
  if (turned) return renderFrame(doc, { blobs: asset.blobs }, turned, BODY_KINDS)
  const tag = doc.tags.find(({ name }) => name.normalize('NFC') === BASE_PICTURE)
  return renderFrame(doc, { blobs: asset.blobs }, tag?.from ?? doc.frames[0].id, BODY_KINDS)
}

export async function motionContext(target: StageTarget) {
  const asset = await stageAsset(target)
  if (!isMotionStage(target.stageId) || !Object.values(asset.meta.motions).some((id) => motionStageId(id) === target.stageId)) {
    throw new Error('동작을 찾을 수 없습니다')
  }
  const stage = new StageStore<PixelDocument>(asset, target.stageId)
  return { asset, stage }
}

export async function readMotion(stage: StageStore<PixelDocument>): Promise<MotionSettings> {
  return await readJson(settingsPath(stage)) as MotionSettings
}

export async function motionProducer(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument> | null): Promise<MotionTool | null> {
  if (!draft) return null
  const runs = [...draft.history.done].reverse()
  for (const id of runs) {
    const edit = await stage.readEdit(id)
    if (!edit.author.startsWith('run:')) continue
    const path = producerPath(stage, edit.author.slice(4))
    if (await exists(path)) return (await readJson(path) as { tool: MotionTool | null }).tool
  }
  const initial = draft.origin?.runId
  const path = initial && producerPath(stage, initial)
  return path && await exists(path) ? (await readJson(path) as { tool: MotionTool | null }).tool : null
}

export const findMotions = (asset: AssetHandle) => motionsOf(asset, Object.values(asset.meta.motions))

async function motionsOf(asset: AssetHandle, ids: string[]) {
  const items = await Promise.all(ids.map(async (id) => {
    const stage = new StageStore<PixelDocument>(asset, motionStageId(id))
    if (!(await exists(settingsPath(stage)))) return null
    return { stage, settings: await readMotion(stage), latest: await stage.latestVersion() }
  }))
  return items.flatMap((item) => item ? [item] : [])
}

type FoundMotion = Awaited<ReturnType<typeof findMotions>>[number]

/** The motions the game gets: one drawn again goes out as its older 판 until the new picture is confirmed. */
export async function sentMotions(asset: AssetHandle): Promise<FoundMotion[]> {
  return Promise.all((await findMotions(asset)).map(async (motion) => {
    if (motion.latest || !motion.settings.replaces) return motion
    const [older] = await motionsOf(asset, [motion.settings.replaces])
    return older?.latest ? older : motion
  }))
}

const motionGroup = ({ settings }: FoundMotion): string => settings.of ?? settings.request.name
/** Drawn in an older motion's place and not confirmed yet: its draft can go, and the older motion comes back. */
const drawnAgain = ({ settings, latest }: FoundMotion): boolean => !latest && !!settings.replaces

async function protectedMotionGroups(asset: AssetHandle, motions: FoundMotion[]): Promise<Set<string>> {
  const history = await bundleHistory(asset, await readPublishedBundle(asset), undefined, rigConfigurationNumber(asset.meta))
  const sent = new Set(history.flatMap(({ stages }) => stages.map(({ stageId }) => stageId)))
  return new Set(motions.filter(({ latest, stage }) => latest || sent.has(stage.stageId)).map(motionGroup))
}

/**
 * `checkRuns` gets the claims of starts on the motion's stages that are not listed as runs yet (`runClaims`), and is
 * called under the claims lock: the check and the removal are one step against a start.
 */
export async function discardMotionDraft(target: StageTarget, checkRuns: (name: string, stageIds: string[], starting: RunClaim[]) => Promise<void>): Promise<void> {
  const first = await stageAsset(target)
  await graphLock(first, () => withStageLock(join(first.dir, '.export-lock'), () => withRunClaims(first.dir, async () => {
    const asset = await stageAsset(target)
    const motions = await findMotions(asset)
    const motion = motions.find(({ stage }) => stage.stageId === target.stageId)
    if (!motion) throw new Error('버릴 동작 초안이 없습니다')
    const name = motionGroup(motion)
    const kept = (await protectedMotionGroups(asset, motions)).has(name)
    if (kept && !drawnAgain(motion)) throw new Error('확정했거나 보낸 동작은 초안을 버릴 수 없습니다')
    const group = motions.filter((item) => motionGroup(item) === name && (!kept || drawnAgain(item)))
    const ids = new Set(group.map(({ stage }) => stage.stageId))
    const claims = await stageClaims(asset.dir, [...ids])
    await checkRuns(name, [...ids], claims)
    // review-runrace 10: the claims left behind (their holder let go or stopped renewing) go with the motion.
    await Promise.all(claims.map(({ runId }) => dropClaim(asset.dir, runId)))
    for (const [key, id] of Object.entries(asset.meta.motions)) {
      if (!ids.has(motionStageId(id))) continue
      const older = group.find(({ stage }) => stage.stageId === motionStageId(id))?.settings.replaces
      if (older) asset.meta.motions[key] = older
      else delete asset.meta.motions[key]
    }
    await saveAssetMeta(asset)
    await Promise.all(group.map(({ stage }) => rm(stage.dir, { recursive: true, force: true })))
  })))
}

/**
 * W60m (audit-w60k 상 4): confirmed motions whose newest 판 was built on an older 기준 그림 (부위, a direction's 부위, or
 * 손질) than the newest confirmed one. A motion the person chose to keep on its old 기준 (「옛 기준 그대로 쓰기」) is
 * not counted. `label` is the name people read (a direction motion: 「걷기 · 왼쪽 위」).
 */
export async function oldBaseMotions(asset: AssetHandle, motions?: FoundMotion[]): Promise<{ stageId: string; name: string; label: string; rebuilt: boolean }[]> {
  const out: { stageId: string; name: string; label: string; rebuilt: boolean }[] = []
  for (const { stage, settings, latest } of motions ?? await findMotions(asset)) {
    if (!latest) continue
    const newest = await motionReference(asset, settings)
    if (!newest) continue
    const ref = versionRef(asset, newest)
    if (sameSource(latest.inputs[0], ref) || sameSource(settings.keptThrough, ref)) continue
    const { name } = settings.request
    const label = settings.dir && settings.of ? `${settings.of} · ${DIRECTION_WORDS[settings.dir]}` : name
    // Built again on the newest 기준 and waiting on the person's review and confirm.
    const draft = await stage.hasDraft() ? await stage.readDraft() : null
    out.push({ stageId: stage.stageId, name, label, rebuilt: sameSource(draft?.origin?.inputs[0], ref) })
  }
  return out.sort((a, b) => a.label.localeCompare(b.label, 'ko'))
}

export async function listMotions(target: AssetTarget, options?: { resourceRoot: string; pythonPath?: string }): Promise<MotionList> {
  const asset = await stageAsset(target)
  const hasCharacterTasks = (await characterTaskIds(asset)).length > 0
  const latest = await basisReference(asset)
  const found = await findMotions(asset)
  const protectedGroups = found.some(({ latest }) => !latest) ? await protectedMotionGroups(asset, found) : new Set<string>()
  const copies = found.some(item => item.settings.model || item.settings.aiPlan?.pose) ? (await lookOf(asset)).copies : []
  const set = (await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).latestVersion())?.document.directions
  const mirrored = ({ settings: { dir, of }, latest }: (typeof found)[number]): Direction | undefined =>
    set && dir && of && !latest ? mirroredMotionFrom(set, dir, (side) => found.some((other) =>
      !!other.latest && (side === set.base ? !other.settings.dir && other.settings.request.name === of : other.settings.dir === side && other.settings.of === of))) : undefined
  const motions = await Promise.all(found.map(async (item) => {
    const { stage, settings, latest: version } = item
    const poseId = settings.aiPlan?.pose?.motionId
    const mirroredFrom = mirrored(item)
    const draft = await stage.hasDraft() ? await stage.readDraft() : null
    const upstream = await motionReference(asset, settings)
    const source = draft?.origin?.inputs[0] ?? settings.source
    const rewalk = settings.model && !settings.dir && await rewalkOffer(asset, settings.request.name)
    return {
      stageId: stage.stageId, name: settings.request.name, version: version?.version ?? null,
      ...(settings.model && (version?.source === 'model-draft' || copies.some(c => isPoseCopy(settings, c))) &&
        { poseId: settings.model.motionId }),
      ...(poseId && copies.some((c) => c.id === poseId) && { drawnFrom: poseId }),
      ...(settings.aiPlan?.pose && { whole: true as const }),
      ...(needsPose(settings) && { poseFirst: true as const }),
      ...(!settings.aiPlan && settings.plan.kind === 'rig' && !isDrawn(settings) && { turned: true as const }),
      ...(settings.replaces && !version && { replaces: motionStageId(settings.replaces) }),
      ...(settings.imported && { imported: true as const }),
      hasDraft: draft !== null,
      draftChanged: !!draft && (documentHash(draft.document) !== version?.documentHash
        || hashJson(draft.origin?.inputs ?? []) !== hashJson(version.inputs)),
      ...(rewalk && { rewalk }),
      ...(!version && !protectedGroups.has(motionGroup(item)) && { canDiscard: true as const }),
      sourceVersion: source.version,
      ...(settings.dir && settings.of && { direction: { dir: settings.dir, of: settings.of } }),
      ...(mirroredFrom && { mirroredFrom }),
      upstreamChanged: !upstream || !sameSource(source, versionRef(asset, upstream)) ||
        (!!settings.model && !!await modelUpdate(asset, settings.model)),
      ...(version && upstream && { confirmedOnOld: !sameSource(version.inputs[0], versionRef(asset, upstream)) && !sameSource(settings.keptThrough, versionRef(asset, upstream)) })
    }
  }))
  const designInput = latest && (await pinnedAssetInputs(asset, latest)).find(({ slot }) => slot === 'design')?.pick
  // U1 (2): no 모형 stage yet, and one can be added: the screen sends the person to 04, where 「모형 단계 더하기」 is.
  // A 직접 구성 rig with no 몸 틀 has no 모형 to add yet: the screen sends the person to 06 to make the 몸 틀 first.
  const offered = asset.meta.partRig ? await modelOptions(asset) : undefined
  const models = !offered || asset.meta.mannequin ? offered
    : !assetBodyPlan(asset.meta) ? { ...offered, addBody: true }
    : !mannequinProblem(asset.meta) ? { ...offered, addModel: true } : offered
  const pick = await pickInfo(asset, options)
  // M20 (6): no part rig, so no 기본 동작. 「모형 단계 더하기」 comes first when there is no 모형 (the plain 「부위 리그 더하기」
  // follows it), else 「부위 리그 더하기」 alone.
  const addRig = asset.meta.partRig ? undefined : mannequinProblem(asset.meta) === null ? 'model' as const
    : partRigProblem(asset.meta) === null ? 'rig' as const : undefined
  const old = await oldBaseMotions(asset)
  const oldBase = { names: old.map(({ label }) => label), toBuild: old.filter(({ rebuilt }) => !rebuilt).map(({ label }) => label) }
  return { motions, hasCharacterTasks, sourceVersion: latest?.version ?? null, ...(old.length > 0 && { oldBase }), ...(designInput && { designInput }), ...(models && { models }), ...(pick && { pick }), ...(addRig && { addRig }) }
}

export async function fixPolishPalette(target: StageTarget, hash: string) {
  const { asset, stage } = await motionContext(target)
  await graphLock(asset, async () => {
    const state = await readPolish(stage)
    const { document } = await stage.readDraft()
    if (!state || documentHash(document) !== hash) throw new Error('그림이 바뀌었습니다. 다시 확인해 주세요.')
    if (!document.palette.length) throw new Error('팔레트에 색을 먼저 넣어 주세요.')
    const allowed = new Set(document.palette)
    const changes: CellsChange[] = []
    for (const { id: frameId } of document.frames) {
      for (const { id: layerId, image } of await motionParts(asset, document, frameId, state.plan.info)) {
        const cells = foreignCells(image, allowed).map(cell => ({ ...cell, after: nearestColor(cell.before.slice(0, 7), document.palette)! }))
        if (cells.length) changes.push({ type: 'cells', layerId, frameId, cells })
      }
    }
    if (changes.length) await stage.saveEdit({ author: 'human', reason: '가장 가까운 팔레트 색으로 바꾸기', baseHash: hash, changes })
  })
  return openMotion(target)
}

export async function keepPolishCut(target: StageTarget, id: string, hash: string, stamp: string, options: { resourceRoot: string; pythonPath?: string }) {
  const { asset, stage } = await motionContext(target)
  await graphLock(asset, () => stage.withLock(async () => {
    const state = await readPolish(stage)
    const plan = await polishPlan(asset, await readMotion(stage), options)
    const { document } = await stage.readDraft()
    if (!state || poseStamp(plan) !== stamp || documentHash(document) !== hash) {
      throw new Error('자세나 그림이 바뀌었습니다. 다시 확인해 주세요.')
    }
    await savePolish(stage, keepCut(state, plan, id, document))
  }))
  return openMotion(target)
}

export async function openMotion(target: StageTarget, off?: readonly string[], onCheckSkipped?: (key: string) => void): Promise<MotionView> {
  const { asset, stage } = await motionContext(target)
  const settings = await readMotion(stage)
  const [latest, versions, draft, confirmed] = await Promise.all([
    motionReference(asset, settings), stage.listVersions(),
    (async () => await stage.hasDraft() ? await stage.readDraft() : null)(), stage.latestVersion()
  ])
  const used = draft?.origin?.inputs[0] ?? settings.source
  const newest = latest && versionRef(asset, latest)
  const upstreamChanged = !!newest && !sameSource(used, newest)
  const needsSourceChoice = upstreamChanged && !sameSource(settings.keptThrough, newest)
  const generation = await motionGeneration(stage, draft)
  const draftHash = draft ? documentHash(draft.document) : null
  const priorReview = draftHash ? await readMotionReview(stage, draftHash, used) : null
  const polished = draft && settings.model ? await readPolish(stage) : null
  const producers = polished ? polishProducers(polished) : []
  const review = priorReview && !producers.includes(priorReview.tool) ? priorReview : null
  const rig = !polished && (generation?.kind ?? settings.plan.kind) === 'rig'
  const rigFailures = draft && rig ? await readRigMotionChecks(stage, draft.document, used, off, onCheckSkipped) : undefined
  const layer = draft && settings.model ? findRigLayer(draft.document) : null
  // W71: a drawn motion's cut states and pose pictures (4-2), and what stops confirming it (3-2).
  const picture = pictureOf(settings)
  const drawnRecord = draft && isDrawn(settings) ? await readDrawn(stage) : null
  const drawnViews = draft && drawnRecord ? await cutViews(asset, draft.document, drawnRecord) : null
  const drawnHistory = draft && drawnRecord ? {
    since: drawnRecord.switchedAt ?? draft.createdAt,
    received: await drawnRunReceipts(stage)
  } : undefined
  const drawnBlocks = draft && drawnRecord && drawnViews ? drawnBlockWords(draft.document, drawnRecord, drawnViews) : []
  // W99 k4: an AI-planned motion's cuts are checked on their pictures; what stops confirming joins the drawn blocks.
  const aiPlan = settings.aiPlan && planWithDraftTimes(settings.aiPlan, draft?.document ?? null)
  const stale = aiPlan && draft ? planStaleCuts(aiPlan, settings.request.loop) : []
  const plannedChecks = aiPlan && draft ? await planChecks(asset, stage, settings, draft, stale) : []
  const handCuts = (aiPlan || polished) && draft ? await handEditedCuts(stage, draft, draft.document.frames.map(({ id }) => id)) : []
  // W99 k4 리뷰 14: a 기준 판 whose feet were not found sends its lowest row as the floor, for a person to check.
  const now = roomOf(settings)
  const room = aiPlan && (draft ? wideAsked(aiPlan, plannedChecks) : await poseRoom(asset, settings))
  const groundGuess = !!aiPlan && !!(await planGround(asset, (await readPinned(asset, used)).document, undefined, settings.dir, aiPlan.pose))?.guessed
  const cutNumber = (id: string): number => (aiPlan?.cuts.findIndex(({ cutId }) => cutId === id) ?? -1) + 1
  drawnBlocks.push(...plannedChecks.filter(({ level }) => level === 'block').map(({ cutId, text }) => `${cutNumber(cutId)}번 컷 · ${text}`))
  const frames = draft ? await Promise.all(draft.document.frames.map(async ({ id, durationMs }, i) => {
    // W74f: a drawn cut was not cleaned; the count belongs to the hidden pose picture.
    const cleanedCells = layer && !drawnViews ? currentCutCleanup(layer, id)?.cells.length : undefined
    return {
      id, durationMs, preview: pngUrl(encodePng(await renderFrame(draft.document, { blobs: asset.blobs }, id, cutKinds(settings), settings.imported?.smooth))),
      ...(cleanedCells !== undefined && { cleanedCells }),
      ...(drawnViews && { drawn: drawnViews[i] })
    }
  })) : []
  const newer = settings.model ? await modelUpdate(asset, settings.model) : null
  const template = settings.model ? assetBodyTemplate(asset.meta) : null
  const names = motionBodyNames(template)
  const model = settings.model && {
    motionId: settings.model.motionId, version: settings.model.version,
    latest: newer && { name: newer.name, version: newer.latest },
    notes: modelMotionNotes(settings.model, template, settings.plan.rig?.travel),
    cutNotes: settings.model.cutIds.map((id) => (settings.model!.cutNotes[id] ?? []).map((note) => motionPartText(note, names))),
    blocks: (settings.model.blocks ?? []).map((note) => motionPartText(note, names)),
    shapes: await shortView(asset, settings, draft?.document ?? null).catch(() => []),
    conflicts: newer && draft ? await pendingHandConflicts(asset, settings.model, draft.document, newer.latest, drawnRecord).catch(() => []) : [],
    template: await templateMade(asset, settings.model)
  }
  const blockingIssues = rigFailures?.filter(({ notice }) => !notice) ?? []
  // W60m (audit-w60k 중 5): the reason the newest 판 was confirmed with, offered again; `same` when its review said
  // the same 「아니요」 as the draft's.
  const lastNote = confirmed?.confirmNote?.reason.trim()
  const lastReview = confirmed?.inputs[0] && (lastNote || !confirmed.review)
    ? await readMotionReview(stage, confirmed.documentHash, confirmed.inputs[0]) : null
  const lastReason = lastNote ? { version: confirmed!.version, reason: lastNote, same: !!review && !!lastReview && reviewNoWords(lastReview.report) === reviewNoWords(review.report) } : null
  const handConflicts = await handConflictView(stage, draft)
  const handCarried = await handCarryView(stage, draft)
  const polish = polished && draft ? await polishView(stage, polished, draft.document, settings, handCuts) : undefined
  const modelDraft = polish && (confirmed?.source === 'model-draft' || (await lookOf(asset)).copies.some(c => isPoseCopy(settings, c)))
  const pictureIssueCount = polish
    ? polish.frames.reduce((n, f) => n + Object.values(f.checks).filter(value => value > 0).length, 0)
    : blockingIssues.filter((issue) => !issue.recheck && isPictureRigIssue(issue)).length
  const confirmedSame = !!draftHash && confirmed?.documentHash === draftHash && confirmed?.inputs[0]?.version === used.version &&
    (!modelDraft || confirmed.poseVersion === settings.model?.version)
  const readyToConfirm = (settings.imported ? !!draft : polish ? !!modelDraft && polish.frames.every(f => f.received && !f.stale && !f.foreign) : !!review) &&
    (!rig || !!rigFailures) && !(settings.model?.blocks?.length) && !drawnBlocks.length &&
    !review?.measurements.some((measurement) => measurement.top === null) && !needsSourceChoice && !handConflicts.length &&
    sameSource(used, settings.source) && !confirmedSame
  const strides = draft ? await strideView(asset, stage, settings, draft.document) : undefined
  const usedVersion = await readPinned(asset, used)
  const planVersion = sameSource(used, settings.source) ? usedVersion : await readPinned(asset, settings.source)
  const usedDocument = usedVersion.document
  const planDocument = planVersion.document
  const planRigRefresh = settings.model ? await rigRefreshStage(asset, planVersion).catch(() => undefined) : undefined
  const rigRefresh = planRigRefresh && latest && latest.version !== planVersion.version
    ? (await rigRefreshStage(asset, latest).catch(() => planRigRefresh)) ?? 'source' : planRigRefresh
  const imageUrl = async (document: PixelDocument): Promise<string> => pngUrl(encodePng(widened(await motionReferenceImage(asset, document, settings.dir), now)))
  const reference = await imageUrl(usedDocument)
  const planBones = settings.plan.kind === 'rig' && !settings.model
    ? findRigLayer(planDocument)?.skeleton?.bones.map(({ id, parent }) => ({ id, parent })) : undefined
  return {
    ...(polish && { polish }),
    ...(strides && { strides }),
    ...(confirmed && { versionReview: versionReview(confirmed, lastReview) }),
    ...(model && { model }),
    ...(handConflicts.length > 0 && { handConflicts }),
    ...(handCarried && { handCarried }),
    ...(lastReason && { lastReason }),
    ...(rigRefresh && { rigRefresh }),
    ...(settings.dir && settings.of && { direction: { dir: settings.dir, of: settings.of } }),
    ...(picture && { picture }),
    ...(aiPlan && { aiPlan: { state: aiPlan.state, cuts: aiPlan.cuts, stale, reference: aiPlan.reference, handCuts, ...(aiPlan.pose && { posed: true as const }), ...(room && { widen: { room, by: { wide: room.wide - now.wide, tall: room.tall - now.tall }, blocked: plannedChecks.some((check) => check.level === 'block' && check.wide) } }), ...(aiPlan.loopText && { loopText: aiPlan.loopText }), ...(aiPlan.plannedBy && { plannedAt: aiPlan.plannedBy.at }), ...(groundGuess && { groundGuess: true as const }) } }),
    ...(aiPlan && draft && { planChecks: plannedChecks }),
    ...(drawnHistory && { drawnHistory }),
    ...(drawnBlocks.length > 0 && { drawnBlocks }),
    request: settings.request, plan: settings.plan, stageId: stage.stageId, name: settings.request.name, version: versions.at(-1) ?? null,
    hasDraft: draft !== null,
    upstreamChanged,
    sourceVersion: used.version, selectedSourceVersion: settings.source.version, latestSourceVersion: latest?.version ?? settings.source.version,
    sourceIsSelected: sameSource(used, settings.source), selectedIsLatest: !newest || sameSource(settings.source, newest),
    latestSourceLabel: settings.aiPlan ? motionSourceLabel(settings.aiPlan.pose || newest?.stageId === TOUCH ? 'draw' : 'rig', settings.dir) : motionSourceLabel(motionSourceKind(settings), settings.dir),
    sendVersion: (await new StageStore(asset, await exportStageOf(asset)).latestVersion())?.version ?? null,
    reference,
    planReference: planDocument === usedDocument ? reference : await imageUrl(planDocument),
    ...(planBones && { planBones }),
    draftHash, frames, versions, review, producer: polished ? producers.length === 1 ? producers[0] : null : await motionProducer(stage, draft),
    ...(polished && { producers }),
    needsSourceChoice,
    canRetryDraw: !settings.imported && !!draft && !needsSourceChoice && sameSource(used, settings.source) && settings.plan.kind === 'draw' &&
      (generation?.kind ?? settings.plan.kind) === 'draw' && !(await exists(retryPath(stage, used))),
    rigFailures: rigFailures?.map((issue) => ({
      ...issue,
      text: issue.text.replace(/^(\d+번 컷): 바뀐 관절이나 부위 배치로 다시 지어 주세요\.$/, '$1 · 다시 만들기 필요')
    })),
    ...(rig && { outlineRequired: outlineRule(asset.meta) !== null }),
    finish: settings.imported ? null : await finishPreviewFor(asset, stage.stageId, draft?.document ?? confirmed?.document ?? null),
    ...(rig ? { poseRejected: await poseRejectedView(stage, settings, draft), poseOverrides: await currentPoseOverrides(stage, draft), poseNote: await poseNoteView(stage, draft) } : {}),
    canConfirm: readyToConfirm && blockingIssues.length === 0 && !pictureIssueCount,
    pictureIssueCount,
    canConfirmWithIssues: readyToConfirm && pictureIssueCount > 0 && (!!polish || pictureIssueCount === blockingIssues.length),
    confirmedSame,
    reviewNo: review ? reviewNoWords(review.report) : null
  }
}

async function currentPoseOverrides(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument> | null): Promise<PoseOverride[]> {
  const runId = draft?.origin?.runId
  return runId ? (await readPoseOverrides(stage)).filter((record) => record.runId === runId) : []
}

export function modelMotionNotes(model: ModelSource, template: MannequinTemplate | null = null, travel?: number): string[] {
  const slides = bodySlides(template)
  const names = motionBodyNames(template)
  const inPlace = !!names && travel === 0
  // Earlier motion.json files also used the 발 wording for other bodies.
  return model.notes.filter((note) => !(slides && note.startsWith('모형의 디딘 발은 컷마다 ')) &&
    !(inPlace && /^모형의 (?:디딤 부위는|디딘 발은) 컷마다 /.test(note))).map((note) => /^모형에 없는 뼈 \d+개\(.+\)는 기준 각도로 두고 부모를 따릅니다$/.test(note)
    ? `${motionPartText(note, names)}. ${UNMAPPED_BONES_GUIDE}` : motionPartText(note, names))
}

async function poseRejectedView(stage: StageStore<PixelDocument>, settings: MotionSettings, draft: DraftFile<PixelDocument> | null): Promise<MotionView['poseRejected']> {
  const found = await currentRejection(stage, settings, draft)
  if (!found) return null
  const { runId, at, tool, note } = found
  const path = join(stage.asset.dir, 'runs', runId, 'work', 'rig', 'out', 'sheet.png')
  const sheet = /^[\w-]+$/.test(runId) && await exists(path) ? pngUrl(await readFile(path)) : undefined
  return { runId, at, tool, note, ...(sheet && { sheet }) }
}

export async function createMotion(target: AssetTarget, input: MotionRequest): Promise<MotionView> {
  const name = input.name.trim().normalize('NFC')
  if (!name || name === BASE_PICTURE || name.length > 80 || /[/\\\u0000-\u001f]|^\.|\.\./.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name)) {
    throw new Error('PNG 파일 이름으로 쓸 수 있는 동작 이름을 입력해 주세요')
  }
  const description = input.description.trim()
  const { frameCount, loop } = input
  if (!description || description.length > 4000) throw new Error('동작을 1~4000자로 설명해 주세요')
  if (!Number.isInteger(frameCount) || frameCount < 1 || frameCount > 24 || typeof loop !== 'boolean') {
    throw new Error('컷 수는 1~24 사이로 입력하고 반복 여부를 골라 주세요')
  }
  const first = await stageAsset(target)
  const stageId = await graphLock(first, () => withStageLock(join(first.dir, '.export-lock'), async () => {
    const asset = await stageAsset(target)
    if (isPortrait(asset.meta.composition)) throw new Error('상반신과 얼굴만 그린 캐릭터는 동작을 만들 수 없습니다')
    const kind = asset.meta.partRig ? 'rig' : 'draw'
    const source = await latestReference(asset, kind)
    if (!source) throw new Error(`${motionSourceLabel(kind)}에서 기준 그림을 먼저 확정해 주세요`)
    const base = kind === 'rig' ? await latestReference(asset) : source
    if ([...Object.keys(asset.meta.motions), ...motionFrames(base?.document ?? source.document).map((motion) => motion.name)]
      .some((other) => other.toLowerCase() === name.toLowerCase())) {
      throw new Error('같은 이름의 동작이 있습니다')
    }
    const id = motionStageId(motionIdFor(asset.meta, name))
    const stage = new StageStore<PixelDocument>(asset, id)
    const design = input.pictureSetDirection === undefined ? null
      : (await pinnedAssetInputs(asset, source)).find(({ slot }) => slot === 'design')?.pick
    const frames = design?.directions.find(({ id }) => id === input.pictureSetDirection)?.frames
    if (input.pictureSetDirection !== undefined && (!frames || frames.length !== frameCount || design?.loop !== loop)) {
      throw new Error('기준 그림의 디자인 입력이 바뀌었습니다. 방향과 컷 시간을 다시 골라 주세요.')
    }
    const rows = Array.from({ length: frameCount }, (_, index) => ({ pose: '', durationMs: frames?.[index].durationMs ?? 100, x: 0, y: 0 }))
    const plan: MotionPlan = { kind, rows }
    if (kind === 'rig') plan.rig = {
      poses: rows.map(() => ({ rot: {}, world: {}, move: {}, ik: {}, attach: {}, order: {} })),
      cuts: rows.map(() => ({})), loop, ground: 'floor', travel: 0, hit: null
    }
    // W71 사용자 결정 3: every new rig motion is drawn (its turned parts are the pose pictures only).
    await writeJsonAtomic(settingsPath(stage), { request: { name, description, frameCount, loop }, source: versionRef(asset, source), plan, ...(kind === 'rig' && { picture: 'drawn' }) })
    if (kind === 'rig') await ensureDrawnFile(stage)
    await saveAssetMeta(asset)
    return id
  }))
  return openMotion({ ...target, stageId })
}

export function validatePlan(settings: MotionSettings, plan: MotionPlan): MotionPlan {
  if (!['hold', 'draw', 'rig'].includes(plan.kind) || !Array.isArray(plan.rows) || plan.rows.length !== settings.request.frameCount) {
    throw new Error('요청한 컷 수에 맞춰 계획을 작성해 주세요')
  }
  const rows = plan.rows.map(({ pose, durationMs, x, y, topRow, bottomRow }) => {
    if (typeof pose !== 'string' || !pose.trim() || pose.length > 400) throw new Error('모든 컷의 자세를 1~400자로 적어 주세요')
    if (!Number.isInteger(durationMs) || durationMs < 1 || durationMs > 60000) throw new Error('컷 시간은 1~60000ms 사이여야 합니다')
    if (plan.kind === 'hold' && [x, y].some((n) => !Number.isInteger(n) || Math.abs(n) > 4096)) throw new Error('칸 이동은 정수로 입력해 주세요')
    if (plan.kind === 'hold' && (
      [topRow, bottomRow].some((n) => n !== undefined && (!Number.isInteger(n) || n < 0 || n > 4095)) ||
      (topRow !== undefined && bottomRow !== undefined && topRow > bottomRow)
    )) throw new Error('옮길 행은 위에서 아래 순으로 적어 주세요.')
    return {
      pose: pose.trim(), durationMs, x: plan.kind === 'hold' ? x : 0, y: plan.kind === 'hold' ? y : 0,
      ...(plan.kind === 'hold' && { topRow, bottomRow })
    }
  })
  if (plan.kind !== 'rig') return { kind: plan.kind, rows }
  const rig = plan.rig
  if (!rig || !Array.isArray(rig.poses) || !Array.isArray(rig.cuts) || rig.poses.length !== rows.length || rig.cuts.length !== rows.length ||
      rig.loop !== settings.request.loop || !['none', 'floor'].includes(rig.ground) || !Number.isFinite(rig.travel)) {
    throw new Error('리그 자세와 컷 설정을 컷마다 하나씩 쓰고 반복 여부와 바닥을 지정해 주세요')
  }
  const fields = (value: unknown, valid: (item: unknown) => boolean) =>
    !!value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(valid)
  const point = (value: unknown) => !!value && typeof value === 'object' && 'x' in value && 'y' in value &&
    Number.isFinite(value.x) && Number.isFinite(value.y)
  const ids = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.every((id) => typeof id === 'string'))
  if (!ids(rig.slide) || !ids(rig.support) || rig.poses.some((pose) => !pose || !fields(pose.rot, Number.isFinite) || !fields(pose.world, Number.isFinite) ||
      !fields(pose.move, point) || !fields(pose.ik, point) || !fields(pose.order, Number.isInteger) ||
      !fields(pose.attach, (id) => id === null || typeof id === 'string')) ||
      rig.cuts.some((cut) => !cut || typeof cut !== 'object' || Array.isArray(cut) ||
        [cut.air, cut.turn].some((flag) => flag !== undefined && typeof flag !== 'boolean') ||
        (cut.wheelPatterns !== undefined && !fields(cut.wheelPatterns, (phase) => Number.isInteger(phase) && Number(phase) > 0)) ||
        (cut.hand != null && (typeof cut.hand.pose !== 'string' || !['back', 'front'].includes(cut.hand.layer)))) ||
      (rig.hit !== null && (!rig.hit || typeof rig.hit.chain !== 'string' || typeof rig.hit.cutId !== 'string' || !rig.hit.cutId))) {
    throw new Error('리그 자세, 컷 설정 또는 타격 위치의 형식을 확인해 주세요')
  }
  return { kind: plan.kind, rows, rig }
}

export async function saveMotionPlan(target: StageTarget, plan: MotionPlan): Promise<MotionView> {
  const { asset, stage } = await motionContext(target)
  await graphLock(asset, async () => {
    const settings = await readMotion(stage)
    if ((settings.plan.kind === 'rig') !== (plan.kind === 'rig')) throw new Error('리그로 짓는 동작과 픽셀 동작의 계획을 같은 단계에서 바꿀 수 없습니다')
    await writeJsonAtomic(settingsPath(stage), { ...settings, plan: validatePlan(settings, plan) })
  })
  return openMotion(target)
}

async function saveSourceChoice(stage: StageStore<PixelDocument>, settings: MotionSettings, reason: string): Promise<void> {
  if (settings.aiPlan) {
    const { basis: _basis, ...plan } = settings.aiPlan
    settings = { ...settings, aiPlan: plan.pose || settings.source.stageId === TOUCH ? { ...plan, basis: 'draw' } : plan }
  }
  if (!settings.aiPlan || !await stage.hasDraft()) {
    await writeJsonAtomic(settingsPath(stage), settings as unknown as JsonValue)
    return
  }
  const draft = await stage.readDraft()
  await stage.saveEdit({
    author: 'human', reason, baseHash: documentHash(draft.document), changes: [],
    linked: [{ name: 'motion.json', after: settings as unknown as JsonValue }]
  })
}

export async function rebaseMotion(target: StageTarget): Promise<MotionView> {
  const { asset, stage } = await motionContext(target)
  await graphLock(asset, async () => {
    const settings = await readMotion(stage)
    const latest = await motionReference(asset, settings)
    if (!latest) throw new Error(`${motionSourceLabel(motionSourceKind(settings), settings.dir)}에서 기준 그림을 먼저 확정해 주세요`)
    const { keptThrough: _kept, ...rest } = settings
    await saveSourceChoice(stage, { ...rest, source: versionRef(asset, latest) }, '새 기준 고르기')
  })
  return openMotion(target)
}

/** W60m 「고른 대로 정하기」: the painted cells of the parts the person keeps go back over the new 기준. */
export async function chooseHandConflicts(target: StageTarget, keep: string[]): Promise<MotionView> {
  const { asset, stage } = await motionContext(target)
  await graphLock(asset, () => resolveHandConflicts(stage, asset, keep))
  return openMotion(target)
}

export async function keepMotionSource(target: StageTarget): Promise<MotionView> {
  const { asset, stage } = await motionContext(target)
  await graphLock(asset, async () => {
    const settings = await readMotion(stage)
    const latest = await motionReference(asset, settings)
    if (!latest) throw new Error(`${motionSourceLabel(motionSourceKind(settings), settings.dir)}에서 기준 그림을 먼저 확정해 주세요`)
    const draft = await stage.hasDraft() ? await stage.readDraft() : null
    const source = draft?.origin?.inputs[0] ?? settings.source
    await saveSourceChoice(stage, { ...settings, source, keptThrough: versionRef(asset, latest) }, '옛 기준 그대로 쓰기')
  })
  return openMotion(target)
}

const reviewKey = (hash: string, source: InputRef): string => `v${source.version}-${hash}`

function rigCheckPath(stage: StageStore<PixelDocument>, document: PixelDocument, source: InputRef, outline = outlineRule(stage.asset.meta) !== null): string {
  // Earlier takes are kept as hidden reference layers when a result is accepted.
  const layers = document.layers.filter((layer) => layer.kind !== 'reference').map(({ orderOffset: _offset, ...layer }) => layer)
  const body = parsePixelDocument({ ...document, layers })
  const mode = outline ? '' : '-no-outline'
  return join(stage.dir, 'rig-checks', `${reviewKey(documentHash(body), source)}${mode}.json`)
}

const savedEndNotice = /^(?:\d+, )*\d+번: ((?:부위 끝|끝\(주먹·손·발\))이 덜 보이거나.+?) — (.+)$/

async function hiddenSetupNames(asset: AssetHandle, source: InputRef, names: PartNames): Promise<Set<string>> {
  const { document } = await readPinned(asset, source)
  const layer = findRigLayer(document)
  const frameId = document.frames[0]?.id
  if (!layer || !frameId) return new Set()
  const images = new Map<string, Rgba>()
  for (const { shapeId } of layer.frames[frameId] ?? []) {
    const shape = layer.shapes.find(({ id }) => id === shapeId)
    if (shape && !images.has(shape.image.hash)) images.set(shape.image.hash, decodePng(await asset.blobs.get(shape.image)))
  }
  const shown = new Set(partOwners(layer, frameId, images, document.width, document.height))
  const labels = layer.parts.map(({ id }) => motionPartText(partLabel(id, names), names))
  const visible = new Set(labels.filter((_, index) => shown.has(index)))
  return new Set(labels.filter((label) => !visible.has(label)))
}

function visibleSavedEnd(issue: RigMotionIssue, document: PixelDocument, names: PartNames, hidden: Set<string>): RigMotionIssue[] {
  if ((issue.rule && issue.rule !== 'end') || isPictureRigIssue(issue)) return [issue]
  const match = savedEndNotice.exec(issue.text)
  if (!match) return [issue]
  const [, title, details] = match
  const parts = details.split(' / ').map((detail) => /^(.+?) (\d+번 \d+%·\d+%(?:, \d+번 \d+%·\d+%)*)$/.exec(detail))
  if (!parts.every((part) => part !== null)) return [issue]
  const visible = parts.filter((part) => !hidden.has(motionPartText(part[1], names)))
  if (visible.length === parts.length) return [issue]
  if (!visible.length) return []
  const cuts = [...new Set(visible.flatMap((part) => [...part[2].matchAll(/(\d+)번/g)].map((cut) => Number(cut[1]))))]
    .sort((a, b) => a - b)
  const { frameId: _old, ...entry } = issue
  const frameId = document.frames[cuts[0] - 1]?.id
  return [{ ...entry, ...(frameId && { frameId }), text: `${cuts.join(', ')}번: ${title} — ${visible.map(([detail]) => detail).join(' / ')}` }]
}

export async function readRigMotionChecks(stage: StageStore<PixelDocument>, document: PixelDocument, source: InputRef, off?: readonly string[], onCheckSkipped?: (key: string) => void): Promise<RigMotionIssue[] | undefined> {
  const outline = outlineRule(stage.asset.meta) !== null
  let file = rigCheckPath(stage, document, source, outline)
  if (!await exists(file)) {
    if (outline) return undefined
    file = rigCheckPath(stage, document, source, true)
    if (!await exists(file)) return undefined
  }
  const { failures, skipped, weightIncludesSlide } = await readJson(file).then((saved) => Array.isArray(saved)
    ? { failures: saved as (RigMotionIssue | string)[], skipped: [], weightIncludesSlide: false }
    : saved as { failures: RigMotionIssue[]; skipped: SkippedCheck[]; weightIncludesSlide?: boolean })
  const template = assetBodyTemplate(stage.asset.meta)
  const names = motionBodyNames(template)
  const slides = bodySlides(template)
  // Old weight results may have ignored the sliding parts holding up the body.
  const oldSlidingWeight = slides && !weightIncludesSlide
  const checksOff = off ?? await readCheckSettings(stage.asset)
  const trial = checkTrial()
  const isOff = (entry: Pick<SkippedCheck, 'id' | 'level'>) => {
    if (!checkIsOff(stage.stageId, entry, checksOff, trial)) return false
    const key = checkKeyOf(stage.stageId, entry.id)
    if (key) onCheckSkipped?.(key)
    return true
  }
  const issues: RigMotionIssue[] = failures.map((issue) => typeof issue === 'string' ? { text: issue } : issue)
  // Older outline results had just a cell or the Python report's text, before checks carried a rule.
  let visible = issues.filter((issue) => {
    const { rule, cell, text, notice } = issue
    if (!outline && (rule ? rule === 'outline' : cell || /^\d+번: 외곽선 기준 /.test(text))) return false
    const origin = issue.check ?? (isPictureRigIssue(issue) ? 'drawn' : 'plan')
    if (origin === 'plan' && slides && rule === 'swap') return false
    if (origin === 'plan' && oldSlidingWeight && (rule === 'weight' ||
      (!rule && /^\d+번(?:\(마지막\))?: 몸의 중심\([^)]*열\)이 디딘 곳\(/.test(text)))) return false
    const id = `${origin}.${rule ?? (cell ? 'outline' : '')}`
    return !isOff({ id, level: notice ? 'notice' : 'block' })
  })
  if (names && visible.some(({ rule, text }) => (!rule || rule === 'end') && savedEndNotice.test(text))) {
    // If the original setup cannot be read, the saved notice is the only record available.
    const hidden = await hiddenSetupNames(stage.asset, source, names).catch(() => null)
    if (hidden?.size) visible = visible.flatMap((issue) => visibleSavedEnd(issue, document, names, hidden))
  }
  for (const entry of skipped) {
    if ((oldSlidingWeight && entry.id === 'plan.weight') || (slides && entry.id === 'plan.swap')) continue
    if ((!outline && entry.id === 'drawn.outline') || isOff(entry)) continue
    visible.push({
      text: `${entry.label} 검사가 꺼져 있을 때 실행했습니다. 다시 검토해 주세요.`,
      check: entry.id.startsWith('drawn.') ? 'drawn' : 'plan', recheck: true,
      ...(entry.level === 'notice' && { notice: true })
    })
  }
  return names ? visible.map((issue) => ({
    ...issue,
    text: motionPartText(issue.text, names)
      .replace('일부(팔꿈치·주먹)', '부위의 일부')
      .replace('팔다리·끝(주먹·손·발)', '부위와 부위 끝')
      .replaceAll('끝(주먹·손·발)', '부위 끝')
      .replace('팔이 몸 뒤로 돌아가는 것처럼 의도한 것인지', '부위가 몸 뒤로 돌아가도록 그린 것인지')
      .replaceAll('팔다리가', '부위가')
  })) : visible
}

export async function recordRigMotionChecks(stage: StageStore<PixelDocument>, document: PixelDocument, source: InputRef, failures: RigMotionIssue[], skipped: SkippedCheck[] = []): Promise<void> {
  await writeJsonAtomic(rigCheckPath(stage, document, source), { failures, skipped, weightIncludesSlide: true })
}

export function versionReview(version: Pick<VersionFile<PixelDocument>, 'review'>, previous: MotionView['review']) {
  if (version.review === 'skipped') return '검토 안 함'
  return version.review || previous ? '검토함' : '검토 안 함'
}

export async function readMotionReview(stage: StageStore<PixelDocument>, hash: string, source: InputRef): Promise<MotionView['review']> {
  const path = reviewPath(stage, reviewKey(hash, source))
  if (!await exists(path)) return null
  const review = await readJson(path) as MotionView['review']
  const names = motionBodyNames(assetBodyTemplate(stage.asset.meta))
  if (!review || !names) return review
  return {
    ...review,
    report: motionPartText(review.report, names),
    ...(review.issues && { issues: review.issues.map((issue) => ({
      ...issue,
      part: motionPartText(issue.part, names),
      note: motionPartText(issue.note, names)
    })) })
  }
}

export async function recordMotionReview(stage: StageStore<PixelDocument>, hash: string, source: InputRef, tool: MotionTool, report: string, measurements: MotionMeasurement[], issues?: MotionReviewIssue[]): Promise<void> {
  await writeJsonAtomic(reviewPath(stage, reviewKey(hash, source)), { tool, report, measurements, issues })
}

/**
 * M51 (2판 리뷰): the editor's 「판 확정」 on a motion. A draft the picture review said 「아니요」 to asks for the reason, as
 * the motion screen does, instead of failing with no place to write it.
 */
export async function editorConfirmMotion(target: StageTarget, seenHash: string, reason = ''): Promise<{ version: number } | { reasonFor: string }> {
  if (!reason.trim()) {
    const view = await openMotion(target)
    if (view.reviewNo && view.draftHash === seenHash && view.canConfirm) return { reasonFor: view.reviewNo }
  }
  const done = await confirmMotion(target, seenHash, false, reason)
  return { version: done.version! }
}

export async function prepareMotionVersion(stage: StageStore<PixelDocument>, view: MotionView, seenHash: string,
  leavePictureIssues: boolean, reason: string, checksOff: string[] = []) {
  const foreign = view.polish?.frames.reduce((n, f) => n + f.foreign, 0)
  if (foreign) throw new Error(`팔레트 밖 색 ${foreign}칸을 먼저 고쳐 주세요.`)
  const canConfirm = leavePictureIssues ? view.canConfirmWithIssues : view.canConfirm
  if (!canConfirm || view.draftHash !== seenHash) {
    if (view.draftHash === seenHash && view.drawnBlocks?.length) throw new Error(view.drawnBlocks[0])
    if (view.draftHash === seenHash && view.rigFailures?.some(({ notice }) => !notice)) throw new Error('리그 검사에서 나온 곳을 손질한 뒤 다시 검토해 주세요')
    if (view.polish?.frames.some(f => f.stale)) throw new Error('자세가 바뀐 컷을 다시 다듬거나 그대로 둘지 골라 주세요.')
    if (view.canConfirmWithIssues) throw new Error('그림 검사 지적을 고치거나 지적 남긴 채 확정을 골라 주세요.')
    throw new Error('지금 작업본의 그림을 검토한 뒤 확정해 주세요')
  }
  const why = reason.trim()
  if (view.reviewNo && !why) throw new Error(`그림 검토가 ${view.reviewNo}를 냈습니다. 손질한 뒤 다시 검토하거나, 그대로 확정하는 까닭을 적어 주세요`)
  const overrideChecks = view.polish && leavePictureIssues
    ? [...new Set(view.polish.frames.flatMap(f => Object.keys(f.checks).filter(key => f.checks[key] > 0)))] : []
  if (overrideChecks.length && !why) throw new Error('그림 검사 지적을 남긴 채 확정하는 까닭을 적어 주세요.')
  if (view.reviewNo) overrideChecks.push(MOTION_REVIEW_CHECK)
  if (why.length > CONFIRM_REASON_LIMIT) throw new Error(`확정 까닭은 ${CONFIRM_REASON_LIMIT}자까지 적을 수 있습니다`)
  const draft = await stage.readDraft()
  const polished = view.polish && await readPolish(stage)
  if (view.polish && (!polished || !view.model)) throw new Error('다듬은 작업본을 다시 열어 주세요.')
  const motion = polished && view.polish && view.model && {
    source: 'model-draft' as const,
    poseVersion: view.model.version,
    draftHash: documentHash(polished.plan.shaded),
    resultChecks: view.polish.frames.map(({ id, checks }) => ({ id, checks })),
    review: view.review ? hashJson(await readJson(reviewPath(stage, reviewKey(seenHash, draft.origin!.inputs[0])))) : 'skipped'
  }
  return stage.prepareVersion(draft, {
    seenHash, checksOff, motion: motion ?? undefined,
    confirmNote: overrideChecks.length ? { reason: why, checks: overrideChecks } : undefined,
    pictureIssueOverride: leavePictureIssues ? { accepted: true, count: view.pictureIssueCount } : undefined
  })
}

export async function confirmMotion(target: StageTarget, seenHash: string, leavePictureIssues = false, reason = ''): Promise<MotionView> {
  const { asset, stage } = await motionContext(target)
  await graphLock(asset, async () => {
    const off = await readCheckSettings(asset)
    const skipped = new Set<string>()
    const view = await openMotion(target, off, (key) => skipped.add(key))
    const checksOff = offRowsFor(stage.stageId, [...skipped]).map(({ key }) => key)
    await stage.withLock(async () => {
      const version = await prepareMotionVersion(stage, view, seenHash, leavePictureIssues, reason, checksOff)
      await stage.publishVersionInLock(version)
    })
    // W99 k4: the plan the confirmed cuts were drawn from, by 판 (cut ids, words, footing and times as confirmed).
    const settings = await readMotion(stage)
    const confirmed = await stage.latestVersion()
    if (settings.aiPlan && confirmed) await writeJsonAtomic(join(stage.dir, 'plans', `${confirmed.version}.json`), planWithDraftTimes(settings.aiPlan, confirmed.document) as unknown as JsonValue)
  })
  return openMotion(target)
}

