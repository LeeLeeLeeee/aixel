import { referenceLimbWarnings } from './referenceLimbDepth'
import { isArmPose, isPortrait } from '../../shared/initialPose'
import { configurationRoot } from '../asset'
import { activePoseInputs, confirmsWithPose, POSE_GUIDE_RECUT, POSE_TASK_CONFIRM_WHY, poseGuidesChanged, readPoseBaseline, resolveStageSource } from './taskInputs'
import type { PoseDraftInputs } from '../stage'
import { SCENE_METHOD, SCENE_STAGES } from '../../shared/scene'
import { randomUUID } from 'node:crypto'
import { partsBodyStatus } from '../bodyPlanLibrary'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { BOX_WALL_MATERIAL_SLOT, DOOR_WALL_SLOT, isBoxWall, CONFIRM_REASON_LIMIT, REASON_CONFIRMABLE_CHECKS, TILESET_FINISH_STAGE, TILESET_MOTION_STAGE, WALL_FINISH_STAGE, TILE_KIND_STAGE_IDS, tileMotionSettingsProblem, tilesetDrawsPack, MATERIAL_FINISH_STAGE } from '../../shared/tileKinds'
import { pickPictureSet, type ConfirmNote, type PictureSetPick } from '../../shared/assetInputs'
import { candidateAlphaRule, inputKey, isAssetInputRef, type AssetInputRef } from '../kinds/tileRegistry'
import { withTestMapRevision } from '../kinds/tileTestMap'
import { composedIsland } from '../kinds/tileCompose'
import { tilesetRepeatDiff } from '../kinds/tileReferences'
import { inspectTilePackBorders, tilePackHasFixedBorder } from '../kinds/tilePack'
import { TILE_PACK_BORDER_CHECK } from '../../shared/tilePack'
import { wordJosa } from '../../shared/korean'
import { assetInputOutputChange, assetInputViews, tilesetMaterialUpdates, choiceRef, latestAssetInput, materialVariantStrip, pinnedAssetInputs, readAssetInputs, readAssetOutput } from './assetInputs'
import type { DesignCandidate, InputVersionRef, KindDesignTake, StageBody, StageCheck, StageGraph, StageTarget, StageView, UpstreamChange, UpstreamChoice } from '../../shared/stages'
import { openAsset, outlineRule, rigConfigurationNumber, rigConfigurationRevision, saveAssetMeta, supportsOutline, type AssetHandle } from '../asset'
import { assetFinishView, finishPreviewFor } from './finishStep'
import { parseFinishSettings } from '../../shared/finish'
import { isValueChange, type EditChange } from '../edits'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import type { JsonValue } from '../../shared/json'
import { getMethod } from '../method'
import { chooseMethodUpstream, ensureMethodInput, viewMethodStage } from './methodStage'
import { checkPixelDocument, type CheckFinding } from '../methods/pixel/checks'
import type { PixelDocument } from '../methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt } from '../png'
import { tooBigWhy } from './gridPicture'
import { documentHash, StageStore, type DraftFile, type DraftOrigin, type InputRef, type VersionFile } from '../stage'
import { bundleExportedAs } from '../sendToGame'
import { directionsLink } from '../exportBundle'
import { withTaskGraphLock } from './taskCommit'
import { pixelTaskBase } from './taskCleanup'
import { CLEAN, DESIGN, JOINTS, PARTS, PIXEL, TOUCH, directionChoices, directionsModelWhy, isDirectionParts, mannequinProblem, partRigProblem, directionDefaults, readCharacterSpec, stageAsset, stageContext, stageContextOf, type StageContext } from './character'
import { directionPictureChecks, directionInputChange, initialDirectionSet, modelBehind } from './directionParts'
import { withoutPropShadow, EFFECT_FRAMES_STAGE, ITEM_FINISH_STAGE, ITEM_POSES_STAGE, KIND_DRAFT_FROM_INPUT, KIND_JUDGED_STAGES, PROP_FINISH_STAGE, PROP_LAYERS_STAGE, PROP_STATES_STAGE, topExitFrameProblem, type KindFinish, type PropSettings } from '../../shared/kinds'
import { itemTip, shiftedGrip } from '../kinds/rotateItem'
import { WEAPON_POSES, WEAPON_POSE_ANGLES } from '../../shared/kinds'
import { framePng } from '../kinds/run'
import { effectLayersDocument, finishFromLayers, layerBlobs, layerFinishPicture, startingLayers } from '../kinds/layeredStages'
import type { LayeredDoc } from '../../shared/layered/types'
import { layeredProblems, parseLayered } from '../../shared/layered/validate'
import { finishEdit, finishProblem } from '../kinds/finishChanges'
import { propCanvasShift, propCanvasView, shiftedPropFinish } from '../kinds/propCanvas'
import { effectFrameCount, effectFramesCheck, finishRunCheck, finishValuesCheck, kindPanelView, posesPointsCheck, readCoverPlan, readKindRequest, readTileRequest, stageGraph, type KindArtifacts } from './kinds'
import { wallFloorJudged } from './wallRoom'
import { body, changedCells, directionPictures, FRAME_SHEET_STAGES, frameChanges, frameSheet, pixelDocument, pngUrl, preview, reference, sheetPreview, touchChanges } from './pictures'
import { kindPixelizationTake, redrawRunning } from './designRedraw'
import { drawnOutlineRule, itemDefaults, type KindPixelizationPin } from './kindPixelization'
import { regionReference } from './regionReference'
import { jointSnapshot, rigPartPicture } from '../methods/pixel/rigOverlay'
import { directionCheckWords, DIRECTIONS_STAGE, partsStageDirection, type Direction } from '../../shared/rig'
import { countPartEdits } from './partEdits'
import { BROKEN_PARTS_CHECK, PART_REACH_CHECK, rigCheck } from './rigStages'
import { stageCheckRule } from './stageCheckTable'
import { partNamesIn } from '../methods/pixel/rigNames'
import { renderPixelLayers } from '../methods/pixel/render'
import { initialCharacterView } from '../partsToBody'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { LAYERS_STAGE } from '../../shared/characterLayers'
import { confirmLayers, layersView } from './layerConfirm'
import { assetBodyPlan, isBuiltInBodyPlan } from '../../shared/bodyPlan'
import { bodyPartNames, limbWords, stageBody } from '../../shared/bodyWords'
import { MANNEQUIN_REASON_CHECKS, mannequinCheckLabel, drawPoseFit, guidePng, mannequinChecks, mannequinLayer, modelEditReason } from '../methods/pixel/mannequin'
import { blockingChecks, staleChecks } from './recheck'
import { holdWhy, readHold, refuseHeld } from '../migrationHold'
import { saveCharacterElevation } from '../library'
import { checkSettingsView, checkTrial, offRowsFor, offRowsOf, readCheckSettings, readLibraryCheckDefaults, writeCheckSettings } from '../checkSettings'
import { checkIsOff, checkKeyOf, type CheckOffRow, type CheckSettingsView } from '../../shared/checkSettings'
import { readAssetStyleSnapshot } from '../styles'
import { propStatesStale, statesOnNewProp } from './propStates'
import { gridRedraw } from './wallGrid'
import { ALREADY_CONFIRMED, confirmWhy, stageState, stageVersionMatch, type DraftFacts } from './stageStatus'

export const isTileKindStage = (id: string): id is (typeof TILE_KIND_STAGE_IDS)[number] =>
  TILE_KIND_STAGE_IDS.some((stageId) => stageId === id)

export type PixelDraft = DraftFile<PixelDocument>
type PixelVersion = VersionFile<PixelDocument>
type CandidateRecord = Omit<DesignCandidate, 'preview' | 'assetInputs' | 'tileJoinBefore'> & {
  inputs?: InputRef[]
  tileJoinBeforeBlob?: string
  /** W107: the one-cell tiles this tileset 시안 was joined from, for the sides the AI drew (blob hashes). */
  materials?: Partial<Record<'upper' | 'lower', string>>
  styleSnapshotId?: string
}

/** M19: a check a script skipped because the asset had turned it off (`input.json` `skip`). */
export interface SkippedCheck {
  id: string
  label: string
  level: StageCheck['level']
}

interface StageArtifacts {
  checks: StageCheck[]
  proposals: StageView['proposals']
  /** M6a. Left by a finishing script beside its checks. */
  kind?: KindArtifacts
  /** M19: checks skipped when these were worked out. */
  skipped?: SkippedCheck[]
  /** M19: the keys whose rows were actually left out or not worked out here (the view's and the version's `checksOff`). */
  offRows?: CheckOffRow[]
}

/** The rig checks a written reason may pass: 06 부위 both, a direction's parts only 「모형보다 넓은 부위」 (its own checks). */
export function partsReasonChecks(stageId: string): string[] {
  return stageId === PARTS ? [BROKEN_PARTS_CHECK, PART_REACH_CHECK] : isDirectionParts(stageId) ? [PART_REACH_CHECK] : []
}

/** 06's 확정 reason line, for what stops it: an empty body or limb, a part spread past its model (W75), or both. */
export function partsReasonText(failed: readonly string[], stageId: string = PARTS): string {
  if (isDirectionParts(stageId)) return '모형보다 넓게 퍼진 부위가 있습니다. 방향 그림과 모형이 맞는지 확인하고, 그대로 확정하려면 까닭을 적어 주세요.'
  const empty = failed.includes(BROKEN_PARTS_CHECK) ? '몸통이나 팔다리 칸이 비었습니다. 편집기에서 칸을 그 부위로 옮기거나' : ''
  const wide = failed.includes(PART_REACH_CHECK) ? '모형보다 넓게 퍼진 부위가 있습니다. 「AI로 모형 맞추기」나 「모형 맞추기」로 모형을 다시 맞춘 뒤 관절과 부위를 다시 준비하거나' : ''
  if (empty && wide) return `몸통이나 팔다리 칸이 비었고 모형보다 넓게 퍼진 부위가 있습니다. 칸을 고치거나 모형을 다시 맞추고, 그대로 확정하려면 까닭을 적어 주세요.`
  return `${empty || wide}, 그대로 확정하려면 까닭을 적어 주세요.`
}

export function store(ctx: StageContext): StageStore<PixelDocument> {
  return new StageStore<PixelDocument>(ctx.asset, ctx.id)
}

export function graphLock<T>(asset: AssetHandle, work: () => Promise<T>): Promise<T> {
  return withTaskGraphLock(asset, work)
}

const waitingReads = new Map<string, Promise<unknown>>()
/**
 * W144: every screen reads the asset again on each change, one read at a time. The same reads waiting for the lock pile up,
 * and a screen just opened waits for all of them. One that has not begun yet answers everyone: it sees all saved by then.
 * Not across a body setting change: the lock refuses a read asked before it.
 */
export function sharedRead<T>(asset: AssetHandle, name: string, read: () => Promise<T>): Promise<T> {
  const key = [asset.dir, rigConfigurationNumber(asset.meta), rigConfigurationRevision(asset.meta), name].join('\n')
  const waiting = waitingReads.get(key)
  if (waiting) return waiting as Promise<T>
  const next = graphLock(asset, () => {
    waitingReads.delete(key)
    return read()
  }).finally(() => { if (waitingReads.get(key) === next) waitingReads.delete(key) })
  waitingReads.set(key, next)
  return next
}

export function versionRef(asset: AssetHandle, version: PixelVersion): InputRef {
  return { assetId: asset.meta.assetId, stageId: version.stageId, version: version.version, hash: version.documentHash }
}

export async function readPinned(asset: AssetHandle, input: InputRef): Promise<PixelVersion> {
  if (input.assetId !== asset.meta.assetId) throw new Error('이 단계는 같은 에셋의 앞 판을 사용합니다')
  const version = await new StageStore<PixelDocument>(asset, input.stageId).readVersion(input.version)
  if (input.hash !== version.documentHash) throw new Error('앞 판의 그림이 기록한 해시와 다릅니다')
  return version
}

export function designReferenceOrigin(origin: DraftOrigin | undefined): string {
  return hashJson([origin?.pixelDesign ?? null, origin?.pose?.touch ?? null, origin?.inputs ?? []])
}

export async function pinnedStage(asset: AssetHandle, inputs: readonly InputRef[], stageId: string): Promise<PixelVersion | null> {
  const refs = [...inputs]
  const seen = new Set<string>()
  for (const ref of refs) {
    const key = `${ref.stageId}/${ref.version}/${ref.hash}`
    if (ref.assetId !== asset.meta.assetId || !/^[a-z0-9-]+$/.test(ref.stageId) || !Number.isSafeInteger(ref.version) || ref.version < 1 || seen.has(key)) continue
    seen.add(key)
    const version = await readPinned(asset, ref).catch(() => null)
    if (version?.stageId === stageId) return version
    if (version) refs.push(...version.inputs)
  }
  return null
}

export async function newestInputs(ctx: StageContext): Promise<InputRef[]> {
  const inputs = await Promise.all(ctx.def.inputs.map((id) => new StageStore<PixelDocument>(ctx.asset, id).latestVersion()))
  const own = inputs.flatMap((version) => version ? [versionRef(ctx.asset, version)] : [])
  if (ctx.asset.meta.kind === 'tileset' && ctx.asset.meta.nativeTiles && ctx.id === MATERIAL_FINISH_STAGE) {
    const tile = (await readTileRequest(ctx.asset))?.settings
    if (tile?.kind === 'tileset' && tilesetDrawsPack(tile.tileset)) return (await readAssetInputs(ctx.asset)).map(choiceRef)
  }
  if (ctx.id !== DESIGN) return own
  const foreign = await Promise.all((await readAssetInputs(ctx.asset)).map((choice) =>
    latestAssetInput(ctx.asset, choiceRef(choice)).catch(() => null)))
  return [...own, ...foreign.flatMap((value) => value ? [value.ref] : [])]
}

export async function readDraft(ctx: StageContext): Promise<PixelDraft | null> {
  const stage = store(ctx)
  return await stage.hasDraft() ? stage.readDraft() : null
}

function nextInputPath(ctx: StageContext): string {
  return join(store(ctx).dir, 'next-input.json')
}

export async function selectedRestartInput(ctx: StageContext, origin: DraftOrigin | undefined, latest: InputRef[]): Promise<InputRef | undefined> {
  const path = nextInputPath(ctx)
  if (!(await exists(path))) return
  const choice = await readJson(path) as { originHash: string; input: InputRef }
  if (choice.originHash === hashJson(origin ?? null)) return latest.find((input) => hashJson(input) === hashJson(choice.input))
}

type DesignChoice = { choice: UpstreamChoice; latest: AssetInputRef }

const designChoicesPath = (ctx: StageContext): string => join(store(ctx).dir, 'design-input-state.json')

async function designChoices(ctx: StageContext): Promise<DesignChoice[]> {
  const path = designChoicesPath(ctx)
  return await exists(path) ? await readJson(path) as DesignChoice[] : []
}

async function initialDesignInputs(ctx: StageContext): Promise<AssetInputRef[]> {
  return (await readAssetInputs(ctx.asset)).map(choiceRef)
}

export async function designRunInputs(ctx: StageContext, used: InputRef[] | undefined, latest: InputRef[]): Promise<InputRef[]> {
  const chosen = await designChoices(ctx)
  const initial = await initialDesignInputs(ctx)
  const base = initial.map((pin) => used?.find((input) => inputKey(input) === inputKey(pin)) ?? pin)
  return base.map((input) => {
    const current = latest.find((ref) => inputKey(ref) === inputKey(input))
    const decision = chosen.find(({ latest }) => sameInput(latest, current))
    if (current && current.version > input.version && !decision) throw new Error('바뀐 입력 판을 어떻게 쓸지 먼저 골라 주세요')
    return decision?.choice === 'restart' ? decision.latest : input
  })
}

function sameInput(input: InputRef, other: InputRef | undefined): boolean {
  return !!other && inputKey(input) === inputKey(other) && input.assetId === other.assetId &&
    input.stageId === other.stageId && input.version === other.version && input.hash === other.hash
}

async function comparePicture(asset: AssetHandle, doc: PixelDocument, compareFinish: boolean) {
  if (compareFinish && doc.layered) return layerFinishPicture(asset, doc.layered, await framePng(asset, doc))
  const first = doc.layers[0]
  if (doc.layers.length === 1 && first.kind === 'reference') return decodePng(await asset.blobs.get(first.image))
  return body(asset, doc)
}

/**
 * W60l (audit-w60k 상 2): 관절 takes 손질 and 모형. When the newest 모형 is newer than the one used and was fitted to the
 * newest 손질, starting again from that 모형 takes the 손질 it was fitted to too (runs.ts withFittedModel), so the 손질
 * change is not asked on its own: asking both made each 「다시 시작」 ask the other one again.
 */
async function touchCoveredByModel(ctx: StageContext, used: InputRef[], newest: InputRef[]): Promise<boolean> {
  if (ctx.id !== JOINTS) return false
  const usedModel = used.find(({ stageId }) => stageId === MANNEQUIN_STAGE)
  const model = newest.find(({ stageId }) => stageId === MANNEQUIN_STAGE)
  const touch = newest.find(({ stageId }) => stageId === TOUCH)
  if (!usedModel || !model || !touch || model.version <= usedModel.version) return false
  const fitted = (await readPinned(ctx.asset, model)).inputs.find(({ stageId }) => stageId === TOUCH)
  return fitted?.version === touch.version
}

async function upstreamChanges(ctx: StageContext, state: { inputs: InputRef[]; kept?: InputRef[] }): Promise<UpstreamChange[]> {
  const newest = await newestInputs(ctx)
  const changes: UpstreamChange[] = []
  const coveredTouch = await touchCoveredByModel(ctx, state.inputs, newest)
  for (const used of state.inputs) {
    const latest = newest.find((input) => inputKey(input) === inputKey(used))
    if (!latest || latest.version <= used.version || state.kept?.some((input) => sameInput(input, latest))) continue
    if (coveredTouch && used.stageId === TOUCH) continue
    if (isAssetInputRef(used)) {
      const input = (await assetInputViews(ctx.asset, [used])).find(({ slot }) => slot === used.slot)
      if (input?.source) {
        const { name, assetId } = input.source
        const outputChange = await assetInputOutputChange(ctx.asset, used, latest)
        changes.push({ key: inputKey(used), stageId: used.stageId, used, latest, changedCells: [], ...(outputChange && { outputChange }),
          asset: { slot: used.slot, source: { name, assetId }, text: `${input.label} 「${name}」 ${used.version}판 → ${latest.version}판` } })
      }
      continue
    }
    // Each 08 depends on its own 07 picture and its recorded model placement.
    const direction = partsStageDirection(ctx.id)
    if (direction && used.stageId === DIRECTIONS_STAGE) {
      const change = await directionInputChange(ctx.asset, direction, used, latest)
      if (change.same) continue
      changes.push({ key: inputKey(used), stageId: used.stageId, used, latest, changedCells: change.cells,
        ...(change.gone ? { note: `새 방향 그림 판에는 ${direction} 방향 그림이 없습니다` } :
          !change.cells.length && { note: '새 방향 그림 판의 모형 배치가 바뀌었습니다' }) })
      continue
    }
    const [before, after] = await Promise.all([readPinned(ctx.asset, used), readPinned(ctx.asset, latest)])
    const times = (doc: PixelDocument): number[] => doc.frames.map(({ durationMs }) => durationMs)
    const frameTimes = { before: times(before.document), after: times(after.document) }
    const change = { key: inputKey(used), stageId: used.stageId, used, latest,
      ...(hashJson(frameTimes.before) === hashJson(frameTimes.after) ? {} : { frameTimes }) }
    const resize = (a: { width: number; height: number }, b: { width: number; height: number }) =>
      a.width === b.width && a.height === b.height ? null : { from: { width: a.width, height: a.height }, to: { width: b.width, height: b.height } }
    if (FRAME_SHEET_STAGES.includes(used.stageId)) {
      const resized = resize(before.document, after.document)
      const difference = resized ? { resized }
        : { frameDiff: { ...await frameChanges(ctx.asset, before.document, after.document), sheet: frameSheet(after.document) } }
      changes.push({ ...change, changedCells: [], ...difference })
      continue
    }
    const compareFinish = ctx.id === PROP_FINISH_STAGE && used.stageId === PROP_LAYERS_STAGE
    const [a, b] = await Promise.all([before, after].map(({ document }) => comparePicture(ctx.asset, document, compareFinish)))
    const resized = resize(a, b)
    const cells = resized ? [] : changedCells(a, b)
    changes.push({ ...change, changedCells: cells,
      ...(ctx.id === PROP_STATES_STAGE && !resized && !cells.length && { note: '그림은 같고 기준점이나 영역 같은 마무리 값만 바뀌었습니다' }),
      ...(resized && { resized }),
      ...(compareFinish && { pictures: { used: pngUrl(encodePng(a)), latest: pngUrl(encodePng(b)) } }) })
  }
  return changes
}

function candidateFile(asset: AssetHandle): string {
  return join(configurationRoot(asset), 'stages', DESIGN, 'candidates.json')
}

export async function readCandidates(asset: AssetHandle): Promise<CandidateRecord[]> {
  const path = candidateFile(asset)
  return await exists(path) ? await readJson(path) as CandidateRecord[] : []
}

async function candidateView(asset: AssetHandle, candidate: CandidateRecord): Promise<DesignCandidate> {
  const { inputs, tileJoinBeforeBlob, materials: _materials, styleSnapshotId: _styleSnapshotId, ...visible } = candidate
  const assetInputs = inputs?.length ? (await assetInputViews(asset, inputs)).flatMap(({ slot, label, source, used }) =>
    used && (!source || used.assetId === source.assetId) ? [{ slot, label,
      source: source ?? { assetId: used.assetId, name: used.assetId }, version: used.version }] : []) : []
  const render = inputs?.filter(isAssetInputRef).find((input) => input.slot === 'design' && input.stageId === SCENE_STAGES.render)
  if (render && !assetInputs.some(({ slot }) => slot === 'design')) {
    const source = await openAsset(asset.lib, render.assetId).catch(() => null)
    assetInputs.push({ slot: 'design', label: '3D 렌더',
      source: { assetId: render.assetId, name: source?.meta.name ?? render.assetId }, version: render.version })
  }
  return { ...visible, assetInputs, ...(tileJoinBeforeBlob && { tileJoinBefore: pngUrl(await asset.blobs.get({ hash: tileJoinBeforeBlob, ext: 'png' })) }), preview: pngUrl(await asset.blobs.get({ hash: candidate.blob, ext: 'png' })) }
}

export interface CandidateInput {
  directMaterial?: true
  file?: string
  bytes?: Uint8Array
  runId?: string | null
  tool?: string
  fromCandidate?: string | null
  band?: true
  tileJoinCorrections?: number[]
  tileJoinBefore?: Uint8Array
  materials?: Partial<Record<'upper' | 'lower', Uint8Array>>
  note?: string | null
  inputs?: InputRef[]
  styleSnapshotId?: string
}

export async function appendCandidates(ctx: StageContext, inputs: CandidateInput[], guard?: () => void, verify?: () => Promise<void>): Promise<DesignCandidate[]> {
  await refuseHeld(ctx.asset.dir, 'edit')
  guard?.()
  const candidates = await readCandidates(ctx.asset)
  const draft = await readDraft(ctx)
  const defaultInputs = draft?.origin?.inputs ?? await initialDesignInputs(ctx)
  const tile = await readTileRequest(ctx.asset)
  const fit = tile?.settings.kind === 'door' && tile.settings.door.leafWords ? 'tile'
    : tile?.fit ?? (await readKindRequest(ctx.asset))?.fit ?? 'stand'
  const added: CandidateRecord[] = []
  for (const input of inputs) {
    const bytes = input.bytes ?? (input.file ? await readFile(input.file) : null)
    if (!bytes) throw new Error('시안 PNG 파일이 없습니다')
    const { width, height, data } = decodePng(bytes)
    const needsTransparent = candidateAlphaRule(fit, input.tool ?? 'human') === 'transparent-background'
    if (!data.some((alpha, i) => i % 4 === 3 && alpha >= (needsTransparent ? 1 : 128))) throw new Error('시안 PNG에 그림이 없습니다')
    if (needsTransparent && !data.some((alpha, i) => i % 4 === 3 && alpha === 0)) throw new Error('시안 PNG는 배경이 투명해야 합니다')
    if (input.fromCandidate && !candidates.some(({ id }) => id === input.fromCandidate)) throw new Error('다시 그릴 시안이 없습니다')
    const blob = await ctx.asset.blobs.put(bytes, 'png')
    added.push({
      // Cleanup can remove old designs, so the next number follows the highest one left, not the count.
      id: randomUUID(), number: Math.max(0, ...candidates.map(({ number }) => number)) + added.length + 1, runId: input.runId ?? null,
      tool: input.tool ?? 'human', fromCandidate: input.fromCandidate ?? null, ...(input.band && { band: true as const }), note: input.note ?? null,
      ...(input.directMaterial && { directMaterial: true as const }),
      ...(input.tileJoinCorrections && { tileJoinCorrections: input.tileJoinCorrections }),
      ...(input.tileJoinBefore && { tileJoinBeforeBlob: (await ctx.asset.blobs.put(input.tileJoinBefore, 'png')).hash }),
      ...(input.materials && { materials: Object.fromEntries(await Promise.all(Object.entries(input.materials)
        .map(async ([side, tile]) => [side, (await ctx.asset.blobs.put(tile, 'png')).hash]))) }),
      ...(input.styleSnapshotId && { styleSnapshotId: input.styleSnapshotId }),
      blob: blob.hash, width, height, createdAt: new Date().toISOString(), inputs: input.inputs ?? defaultInputs
    })
  }
  await verify?.()
  guard?.()
  await writeJsonAtomic(candidateFile(ctx.asset), [...candidates, ...added])
  // An automatic pick only holds while there is one choice, even if the screen was closed.
  if (added.length && draft?.origin?.autoPicked && !await store(ctx).latestVersion()) await store(ctx).archiveDraft(draft)
  return Promise.all(added.map((candidate) => candidateView(ctx.asset, candidate)))
}

export async function appendDesignCandidates(target: StageTarget, inputs: CandidateInput[], guard?: () => void, verify?: () => Promise<void>): Promise<DesignCandidate[]> {
  const ctx = await stageContext(target)
  if (ctx.id !== DESIGN || inputs.length === 0) throw new Error('디자인 단계에 추가할 시안이 없습니다')
  return graphLock(ctx.asset, () => appendCandidates(ctx, inputs, guard, verify))
}

async function seedDesign(ctx: StageContext, pin: AssetInputRef, inputs: InputRef[], guard?: () => void, styleSnapshotId?: string): Promise<void> {
  const { source, output } = await readAssetOutput(ctx.asset.lib.root, pin)
  if (output.shape !== 'picture-set' || !pin.pick) throw new Error('디자인 입력의 방향과 컷을 골라 주세요')
  const { direction, frame } = pickPictureSet(output.set, pin.pick).design
  const picture = output.set.directions.find(({ id }) => id === direction)!.frames[frame]
  await appendCandidates(ctx, [{ bytes: await source.blobs.get(picture.blob), tool: 'asset',
    note: source.meta.kind === 'prop' && source.meta.method === 'pixel' ? `소품 「${source.meta.name}」 ${pin.version}판`
      : `${source.meta.method === SCENE_METHOD ? '3D 렌더' : '그림 세트'} 「${source.meta.name}」 ${pin.version}판 · ${direction} · ${frame + 1}번째 컷`, inputs, styleSnapshotId }], guard)
}

/**
 * M54: two material sides join into the first 시안 (tool `compose`), picked so the stage can be confirmed at once.
 * Returns false when a side is described in words.
 */
async function seedComposed(ctx: StageContext, inputs: InputRef[], previous?: Parameters<typeof composedIsland>[3]): Promise<boolean> {
  const tile = await readTileRequest(ctx.asset)
  if (tile?.settings.kind !== 'tileset') return false
  const island = await composedIsland(ctx.asset.lib.root, tile.settings.tileset, inputs, previous, undefined, undefined, ctx.asset.meta.nativeTiles)
  if (!island) return false
  const [added] = await appendCandidates(ctx, [{ bytes: encodePng(island.image), tool: 'compose',
    tileJoinCorrections: island.corrections, tileJoinBefore: encodePng(island.original),
    note: `${island.names.upper}${wordJosa(island.names.upper, '과', '와')} ${island.names.lower}${wordJosa(island.names.lower, '을', '를')} 섬 모양대로 합쳤습니다`, inputs }])
  const candidate = (await readCandidates(ctx.asset)).find(({ id }) => id === added.id)!
  await pickInLock(ctx, candidate)
  return true
}

/**
 * W95 (w95-box-wall.md 5-4): a box wall's material asset becomes the first 시안 (tool `asset`), all its variants side by
 * side, picked so 01 can be confirmed at once. Returns false when the material is described in words.
 */
async function seedWallMaterial(ctx: StageContext, inputs: InputRef[]): Promise<boolean> {
  const pin = inputs.filter(isAssetInputRef).find(({ slot }) => slot === BOX_WALL_MATERIAL_SLOT)
  if (!pin) return false
  const { source, bytes, variants } = await materialVariantStrip(ctx.asset.lib, pin)
  const [added] = await appendCandidates(ctx, [{ bytes, tool: 'asset', note: `재질 「${source.meta.name}」 ${pin.version}판 · 변형 ${variants}장`, inputs }])
  const candidate = (await readCandidates(ctx.asset)).find(({ id }) => id === added.id)!
  await pickInLock(ctx, candidate)
  return true
}

export async function restartTilesetDesign(target: StageTarget, inputs: InputRef[], previous?: Parameters<typeof composedIsland>[3]): Promise<StageView> {
  const ctx = await stageContext(target)
  await graphLock(ctx.asset, async () => {
    await refuseHeld(ctx.asset.dir, 'edit')
    if (ctx.id !== DESIGN || hashJson(inputs) !== hashJson(await newestInputs(ctx))) {
      throw new Error('실행하려던 사이 재질의 확정 판이 바뀌었습니다.')
    }
    if (!await seedComposed(ctx, inputs, previous)) throw new Error('위와 아래를 합쳐 시안을 만들 수 없습니다.')
    await rm(designChoicesPath(ctx), { force: true })
  })
  return viewStage(ctx)
}

export async function ensureDesign(ctx: StageContext): Promise<void> {
  if (ctx.id !== DESIGN) return
  await graphLock(ctx.asset, async () => {
    if (holdWhy(await readHold(ctx.asset.dir), 'edit')) return
    const inputs = await initialDesignInputs(ctx)
    const design = inputs.find(({ slot }) => slot === 'design')
    if (!design) {
      // Only a new tileset: an older one (M54 before) keeps its candidates and confirmed design as they are.
      if ((await readCandidates(ctx.asset)).length || await store(ctx).latestVersion()) return
      if (!await seedComposed(ctx, inputs)) await seedWallMaterial(ctx, inputs)
      return
    }
    if ((await readCandidates(ctx.asset)).some(({ tool }) => tool === 'asset')) return
    const view = (await assetInputViews(ctx.asset, inputs)).find(({ slot }) => slot === 'design')
    if (!view?.problem) await seedDesign(ctx, design, inputs)
  })
}

/** Picks a 시안 of an asset still being made (not yet in the library, so no lock): W90 토리 ② publishes it picked. */
export async function pickStartingCandidate(ctx: StageContext, candidateId: string): Promise<void> {
  const candidate = (await readCandidates(ctx.asset)).find(({ id }) => id === candidateId)
  if (!candidate) throw new Error('선택한 시안을 찾을 수 없습니다')
  await pickInLock(ctx, candidate)
}

/** Makes a candidate the 디자인 draft; the caller holds the graph lock. */
async function pickInLock(ctx: StageContext, candidate: CandidateRecord, automatic = false): Promise<void> {
  const old = await readDraft(ctx)
  // W66 리뷰 7: the confirmed 시안 picked again puts the confirmed 판 back as it was and marks the 시안 there are now as
  // seen, so the stage is 확정 again, also after newer 시안 were looked at.
  const latest = await store(ctx).latestVersion()
  if (automatic && (latest || old?.origin?.candidateId)) return
  if (latest?.candidateId === candidate.id) {
    const seen = (await readCandidates(ctx.asset)).at(-1)?.number ?? candidate.number
    if (old && documentHash(old.document) === latest.documentHash && old.origin?.candidateId === candidate.id && old.origin.candidatesSeen === seen) return
    await store(ctx).replaceDraft(latest.document, 'human', {
      inputs: latest.inputs, startedFrom: null, candidateId: candidate.id, candidatesSeen: seen, ...(latest.runId ? { runId: latest.runId } : {})
    }, old)
    return
  }
  if (old?.origin?.candidateId === candidate.id) {
    if (!old.origin.autoPicked) return
    const { autoPicked, ...origin } = old.origin
    return store(ctx).updateOrigin(old.origin, origin)
  }
  const doc = pixelDocument(candidate.width, candidate.height, [])
  doc.layers = [reference('design', `시안 ${candidate.number}`, { hash: candidate.blob, ext: 'png' })]
  await store(ctx).replaceDraft(doc, 'human', {
    ...(automatic && { autoPicked: true as const }),
    inputs: candidate.inputs ?? [], startedFrom: null, candidateId: candidate.id, ...(candidate.runId ? { runId: candidate.runId } : {})
  }, old)
}

export async function pickCandidate(target: StageTarget, candidateId: string, automatic = false): Promise<StageView> {
  const owned = await ownMethodStage(target)
  if (owned) {
    const { asset, def } = owned
    const design = getMethod(asset.meta.method).design
    if (!def.candidates || !design) throw new Error('이 단계에서는 시안을 고를 수 없습니다.')
    await design.pick(asset, candidateId)
    return viewMethodStage(asset, def)
  }
  const ctx = await stageContext(target)
  if (ctx.id !== DESIGN) throw new Error('디자인 단계에서 시안을 고를 수 있습니다')
  await graphLock(ctx.asset, async () => {
    const candidates = await readCandidates(ctx.asset)
    if (automatic && candidates.length !== 1) return
    const candidate = candidates.find(({ id }) => id === candidateId)
    if (!candidate) throw new Error('선택한 시안을 찾을 수 없습니다')
    await pickInLock(ctx, candidate, automatic)
  })
  return viewStage(ctx)
}

export async function addDesignRender(target: StageTarget, version: InputVersionRef, pick: PictureSetPick, guard?: () => void): Promise<StageView> {
  const ctx = await stageContext(target)
  if (ctx.id !== DESIGN || ctx.asset.meta.method !== 'pixel' || !['character', 'item', 'prop', 'effect'].includes(ctx.asset.meta.kind)) {
    throw new Error('픽셀 에셋의 디자인 단계에서 3D 렌더를 추가해 주세요.')
  }
  if (version.stageId !== SCENE_STAGES.render || version.assetId === target.assetId) throw new Error('확정한 3D 렌더를 골라 주세요.')
  await graphLock(ctx.asset, async () => {
    if (await redrawRunning(ctx.asset)) throw new Error('이미지 개선과 픽셀화가 끝난 뒤 렌더를 추가해 주세요.')
    const source = await openAsset(ctx.asset.lib, version.assetId)
    if (source.meta.method !== SCENE_METHOD) throw new Error('확정한 3D 렌더를 골라 주세요.')
    const pin = choiceRef({ slot: 'design', assetId: version.assetId, version, pick })
    const otherInputs = (await initialDesignInputs(ctx)).filter(({ slot }) => slot !== pin.slot)
    const style = await readAssetStyleSnapshot(ctx.asset)
    await seedDesign(ctx, pin, [...otherInputs, pin], guard, style?.snapshotId)
  })
  return viewStage(ctx)
}

/**
 * W90 토리 ①: 「새 시안으로 저장」 after 지우개 on a 시안. `erased` has one byte per cell of the 시안 (row-major, not 0 =
 * erased): those cells become fully transparent, every other cell keeps its exact bytes. The picture joins the list as a
 * new 시안 next to its source (same size, same inputs); the source stays as it is. `seenBlob`: the picture erased on.
 */
export async function addErasedCandidate(target: StageTarget, fromId: string, seenBlob: string, erased: Uint8Array, guard?: () => void): Promise<StageView> {
  const ctx = await stageContext(target)
  if (ctx.id !== DESIGN) throw new Error('디자인 단계에서 시안을 지울 수 있습니다.')
  await graphLock(ctx.asset, async () => {
    if (await redrawRunning(ctx.asset)) throw new Error('이미지 개선과 픽셀화가 끝난 뒤 저장해 주세요.')
    const source = (await readCandidates(ctx.asset)).find(({ id }) => id === fromId)
    if (!source || source.blob !== seenBlob) throw new Error('지우던 시안이 그사이 바뀌었습니다. 다시 열어 주세요.')
    const image = decodePng(await ctx.asset.blobs.get({ hash: source.blob, ext: 'png' }))
    if (erased.length !== image.width * image.height) throw new Error('지운 곳의 크기가 시안과 다릅니다. 다시 열어 주세요.')
    let count = 0
    for (let i = 0; i < erased.length; i++) {
      if (!erased[i] || image.data[i * 4 + 3] === 0) continue
      image.data.fill(0, i * 4, i * 4 + 4)
      count++
    }
    if (!count) throw new Error('지운 칸이 없습니다.')
    await appendCandidates(ctx, [{ bytes: encodePng(image), tool: 'human', fromCandidate: fromId, note: `시안 ${source.number}에서 지움`, inputs: source.inputs }], guard)
  })
  return viewStage(ctx)
}

export async function unpickCandidate(target: StageTarget, candidateId: string): Promise<StageView> {
  const ctx = await stageContext(target)
  if (ctx.asset.meta.kind !== 'character' || ctx.id !== DESIGN) throw new Error('캐릭터 디자인에서 시안 선택을 취소할 수 있습니다.')
  await graphLock(ctx.asset, async () => {
    const draft = await readDraft(ctx)
    if (!draft || draft.origin?.pending || draft.origin?.candidateId !== candidateId) throw new Error('선택한 시안이 바뀌었습니다.')
    const latest = await store(ctx).latestVersion()
    if (latest?.candidateId === candidateId) throw new Error('이미 확정한 시안입니다.')
    if (!latest) return store(ctx).archiveDraft(draft)
    await store(ctx).replaceDraft(latest.document, 'human', {
      inputs: latest.inputs, startedFrom: versionRef(ctx.asset, latest),
      ...(latest.candidateId && { candidateId: latest.candidateId }),
      ...(latest.runId && { runId: latest.runId }),
      candidatesSeen: (await readCandidates(ctx.asset)).at(-1)?.number ?? 0
    }, draft)
  })
  return viewStage(ctx)
}

export async function inputDraft(ctx: StageContext, inputs: InputRef[]): Promise<PixelDocument> {
  const input = inputs[0]
  if (!input && ctx.id === PROP_LAYERS_STAGE) {
    // M38 3-2: a layered effect's 레이어 편집 has no input; starting again makes the template document anew.
    const request = await readKindRequest(ctx.asset)
    if (request?.settings.kind === 'effect') return effectLayersDocument(request, request.defaults.palette ?? [])
  }
  if (!input) throw new Error('앞 단계를 먼저 확정해 주세요')
  if (ctx.id === PIXEL) {
    const { defaults } = await readCharacterSpec(ctx.asset)
    // Each fresh 02 starts from the size before any widening; the script widens again if the body needs it.
    const canvas = defaults.widenedFrom ?? defaults.canvas
    return pixelDocument(canvas.width, canvas.height, defaults.palette ?? [])
  }
  const document = (await readPinned(ctx.asset, input)).document
  if (ctx.id === MANNEQUIN_STAGE) return mannequinDraft(ctx, document)
  // M37 (m37-layers.md 3-3, 3-4): 레이어 편집 starts from the 04 base with the template's layers; 05 마무리 of a
  // layered prop gets the base and the normal still and first-cut pictures as one picture.
  if (ctx.id === PROP_LAYERS_STAGE) {
    const request = await readKindRequest(ctx.asset)
    const layered = document.layered ?? (request && startingLayers(request, document.palette))
    if (!layered) throw new Error('레이어 소품의 요청 파일에 템플릿이 없습니다.')
    return { ...document, layered }
  }
  if (ctx.id === PROP_FINISH_STAGE && input.stageId === PROP_LAYERS_STAGE) return finishFromLayers(ctx.asset, document)
  if (ctx.id !== EFFECT_FRAMES_STAGE) return document
  // 04 프레임 starts from the 02 picture as cut 1, at the time the request asked for (2-1절).
  const request = await readKindRequest(ctx.asset)
  const durationMs = request?.settings.kind === 'effect' ? request.settings.effect.durationMs : null
  return durationMs ? { ...document, frames: document.frames.map((frame, i) => i === 0 ? { ...frame, durationMs } : frame) } : document
}

/** M10a 모형: the 04 picture plus one rig-part layer holding the model; M50: in its 그리기 자세, placed on the picture. */
async function mannequinDraft(ctx: StageContext, touch: PixelDocument): Promise<PixelDocument> {
  // M11b: the plan and version the asset names (design v4 2-9), so a later version never changes a new draft.
  const template = assetBodyPlan(ctx.asset.meta)
  if (!template) throw new Error('몸 틀이 있는 부위 캐릭터만 모형을 씁니다')
  const { initialPose } = ctx.asset.meta
  const fit = drawPoseFit(template, await initialCharacterView(ctx.asset, touch), await body(ctx.asset, touch), isArmPose(initialPose) ? initialPose : initialPose === 't')
  const layer = { id: 'mannequin', name: '모형', visible: true, kind: 'rig-part' as const, parts: [], shapes: [], frames: {}, mannequin: fit }
  return { ...touch, layers: [...touch.layers, layer] }
}

export async function ensureTouch(ctx: StageContext): Promise<void> {
  if ((ctx.id !== TOUCH && ctx.id !== MANNEQUIN_STAGE && !KIND_DRAFT_FROM_INPUT.includes(ctx.id)) || await readDraft(ctx)) return
  await graphLock(ctx.asset, async () => {
    if (await readDraft(ctx)) return
    const inputs = await newestInputs(ctx)
    if (!inputs.some((input) => !isAssetInputRef(input))) return
    await store(ctx).createDraft(await inputDraft(ctx, inputs), 'tool:stage', { inputs, startedFrom: inputs[0] })
  })
}

const outlineStages = new Set([CLEAN, TOUCH, DIRECTIONS_STAGE, ITEM_FINISH_STAGE, ITEM_POSES_STAGE, PROP_FINISH_STAGE])
const outlineCheck = /(?:outline2px|outlineGaps|outlineMix|outlineClumps|\.outline)$/

function artifactPath(stage: StageStore<PixelDocument>, hash: string, outline = outlineRule(stage.asset.meta) !== null): string {
  const mode = !outline && outlineStages.has(stage.stageId) ? '-no-outline' : ''
  return join(stage.dir, 'checks', `${hash}${mode}.json`)
}

/** Whether this stage's script has judged any draft (a saved checks file under any hash). */
async function judgedOnce(ctx: StageContext): Promise<boolean> {
  const dir = join(store(ctx).dir, 'checks')
  return await exists(dir) && (await readdir(dir)).some((name) => name.endsWith('.json'))
}

export async function saveStageArtifacts(ctx: StageContext, doc: PixelDocument, artifacts: StageArtifacts): Promise<void> {
  const judged = documentHash(doc)
  await writeJsonAtomic(artifactPath(store(ctx), judged), { documentHash: judged, ...artifacts, ...await propJudgedOn(ctx.asset, ctx.id) })
}

/**
 * W61c: a prop's 마무리 is judged on its request values too (footprint, 위쪽 여유: the canvas checks), so its saved results
 * keep them. Two canvas changes can bring back an earlier picture under other values; those results are then not this draft's.
 */
async function propJudgedOn(asset: AssetHandle, stageId: string): Promise<{ propSettings?: PropSettings }> {
  if (stageId !== PROP_FINISH_STAGE) return {}
  const request = await readKindRequest(asset)
  return request?.settings.kind === 'prop' ? { propSettings: request.settings.prop } : {}
}

/** Results saved before W61c carry no values: they still count until the canvas was changed. */
async function judgedOnOtherProp(asset: AssetHandle, saved: { propSettings?: PropSettings }): Promise<boolean> {
  const now = (await propJudgedOn(asset, PROP_FINISH_STAGE)).propSettings
  if (!saved.propSettings) return (await readKindRequest(asset))?.canvasChanges?.length ? true : false
  return JSON.stringify(withoutPropShadow(saved.propSettings)) !== JSON.stringify(now)
}

/** M41: what a stage's script left for `document` (06 compares with the confirmed version's island). */
export async function stageArtifactsOf(asset: AssetHandle, stageId: string, document: PixelDocument): Promise<StageArtifacts | null> {
  return readStageArtifacts(new StageStore<PixelDocument>(asset, stageId), documentHash(document))
}

export async function readStageArtifacts(stage: StageStore<PixelDocument>, hash: string): Promise<StageArtifacts | null> {
  const path = artifactPath(stage, hash)
  const file = await exists(path) ? path : artifactPath(stage, hash, true)
  if (!await exists(file)) return null
  const { propSettings, ...saved } = await readJson(file) as StageArtifacts & { propSettings?: PropSettings }
  if (stage.stageId === PROP_FINISH_STAGE && await judgedOnOtherProp(stage.asset, { propSettings })) return null
  // W95: a box wall's floor checks count for the floor they looked at. Once the chosen floor has a newer version (or
  // another floor was chosen) the sample rooms show that one, so the two rows wait for 다시 검사.
  if (stage.stageId === WALL_FINISH_STAGE && saved.kind && saved.kind.wallFloor !== undefined) {
    const settings = (await readTileRequest(stage.asset))?.settings
    if (settings?.kind === 'wall' && await wallFloorJudged(stage.asset, settings) !== saved.kind.wallFloor) {
      saved.checks = saved.checks.map((check) => !REASON_CONFIRMABLE_CHECKS[WALL_FINISH_STAGE].includes(check.id) ? check
        : { ...check, ok: false, level: 'block' as const, text: '견본 방의 바닥이 바뀌었습니다. 다시 검사해 주세요.', amount: '다시 검사 필요' })
    }
  }
  if (file !== path) {
    const removed = saved.checks.filter(({ id }) => outlineCheck.test(id))
    const proposals = new Set(removed.map(({ proposalId }) => proposalId))
    saved.checks = saved.checks.filter(({ id }) => !outlineCheck.test(id))
    saved.proposals = saved.proposals.filter(({ id }) => !proposals.has(id))
    if (stage.stageId === ITEM_POSES_STAGE && saved.kind) {
      saved.kind.review = saved.kind.review.filter(({ label }) => !label.endsWith(' · 지금 그림 / 제안 / 바뀐 칸'))
    }
  }
  // 07 checks saved before they had names show as `n-height`; use the same words as the stage.
  if (stage.stageId === DIRECTIONS_STAGE) return { ...saved, checks: saved.checks.map((check) => ({ ...check, ...directionCheckWords(check.id, check.text) })) }
  // U5: rig checks saved with part ids (`arm_l_lo (29, 37)`) show part names. A 다른 모델의 검토 line (`look-`) keeps its
  // id: 「이 부위만 다시」 reads the part from it.
  // W75: a plan made of parts names its own parts (물고기 `fin_l` → 왼 가슴지느러미).
  const names = bodyPartNames(stageBody(stage.asset.meta))
  if (isRigStage(stage.stageId)) return { ...saved, checks: saved.checks.map((check) => (check.id.startsWith('look-') ? check : { ...check, text: partNamesIn(check.text, names) })) }
  return saved
}

async function stageArtifacts(ctx: StageContext, doc: PixelDocument, inputs: InputRef[], base?: PixelDocument, pose?: PoseDraftInputs): Promise<StageArtifacts> {
  const artifacts = await stageChecks(ctx, doc, inputs, base, pose)
  const checks = await Promise.all(artifacts.checks.map(async (check) => {
    if (!check.picture) return check
    const bytes = await ctx.asset.blobs.get({ hash: check.picture, ext: 'png' }).catch(() => null)
    return bytes ? { ...check, pictureUrl: pngUrl(bytes) } : check
  }))
  return { ...artifacts, checks }
}

/**
 * The checks the stage screen shows for `doc`: the saved script results plus the ones worked out from the saved
 * documents here (관절 검사 필요, 04·07 기준 그림과 다른 칸, 부스러기 다시 검사, 팔레트, …). It runs no Python or AI and
 * writes nothing, so the 할 일 list reads the very same checks.
 */
export async function stageChecks(ctx: StageContext, doc: PixelDocument, inputs: InputRef[], base?: PixelDocument, pose?: PoseDraftInputs): Promise<StageArtifacts> {
  if (ctx.id === DESIGN) return { checks: [], proposals: [] }
  return bodyCheckWords(ctx, withoutChecksOff(ctx, await allStageChecks(ctx, doc, inputs, base, pose), await readCheckSettings(ctx.asset)))
}

const isRigStage = (stageId: string): boolean => stageId === JOINTS || stageId === PARTS || isDirectionParts(stageId)

/**
 * W75: the 관절 and 부위 checks of a body made of parts (물고기, 탈것, 물개) say 부위 where they say 팔다리 (「팔다리 구분」
 * → 「부위 구분」); the 사람형 and 네발 틀 keep their words.
 */
function bodyCheckWords(ctx: StageContext, artifacts: StageArtifacts): StageArtifacts {
  const body = stageBody(ctx.asset.meta)
  return {
    ...artifacts, checks: bodyCheckRows(ctx.id, artifacts.checks, body),
    ...artifacts.offRows ? { offRows: artifacts.offRows.map((row) => ({ ...row, label: limbWords(row.label, body) })) } : {}
  }
}

export function bodyCheckRows(stageId: string, checks: StageCheck[], body: StageBody | null): StageCheck[] {
  if (!isRigStage(stageId)) return checks
  return checks.map((check) => {
    const text = check.id === 'misassigned' ? check.text.replace(/(\d+)칸(?=,|$)/g, '$1픽셀') : check.text
    return { ...check, label: limbWords(check.label, body), text: limbWords(text, body) }
  })
}

/**
 * M19: leaves out the rows of checks the asset turned off, and the proposals of those rows. A check skipped when the
 * results were worked out but on now has no result yet: it gets a row saying so. 다시 검사 works it out where the stage
 * has one; 02 and 03 have none, so there it waits for the next run.
 */
function withoutChecksOff(ctx: StageContext, artifacts: StageArtifacts, off: readonly string[]): StageArtifacts {
  const trial = checkTrial()
  const checks = artifacts.checks.filter((check) => !checkIsOff(ctx.id, check, off, trial))
  const skippedHere = [...artifacts.checks, ...artifacts.skipped ?? []].filter((check) => checkIsOff(ctx.id, check, off, trial))
  const offRows = offRowsFor(ctx.id, skippedHere.flatMap(({ id }) => checkKeyOf(ctx.id, id) ?? []))
  const shown = new Set(checks.map(({ proposalId }) => proposalId))
  const dropped = new Set(artifacts.checks.flatMap(({ proposalId }) => proposalId && !shown.has(proposalId) ? [proposalId] : []))
  const recheck = ctx.def.editable || KIND_JUDGED_STAGES.includes(ctx.id)
  const waiting = (artifacts.skipped ?? []).filter((check) => !checkIsOff(ctx.id, check, off, trial) && !checks.some(({ id }) => id === check.id))
  checks.push(...waiting.map(({ id, label, level }) => ({
    ...rigCheck(id, false, recheck ? '꺼져 있을 때 검사해 아직 결과가 없습니다. 다시 검사해 주세요.' : '꺼져 있을 때 실행해 아직 결과가 없습니다. 다음 실행 때 검사합니다.', level),
    label, amount: recheck ? '다시 검사 필요' : '다음 실행 때 검사'
  })))
  return { ...artifacts, checks, proposals: artifacts.proposals.filter(({ id }) => !dropped.has(id)), offRows }
}

async function allStageChecks(ctx: StageContext, doc: PixelDocument, inputs: InputRef[], base?: PixelDocument, pose?: PoseDraftInputs): Promise<StageArtifacts> {
  if (ctx.id === MANNEQUIN_STAGE) return { checks: await modelChecks(ctx, doc), proposals: [] }
  const { found, own } = await savedChecks(ctx, doc, inputs, base)
  const rule = stageCheckRule(ctx.id)
  const floors = ctx.id === DIRECTIONS_STAGE ? await directionPictureChecks(ctx.asset, doc, inputs[0]) : []
  const floorIds = new Set(floors.map(({ id }) => id))
  const saved = {
    ...found,
    checks: [...found.checks.filter(({ id }) => id !== rule.redo && !id.endsWith('-pairHeight') && !floorIds.has(id)), ...floors],
    skipped: found.skipped?.filter(({ id }) => !floorIds.has(id))
  }
  const strayOff = checkIsOff(ctx.id, { id: 'stray', level: 'notice' }, await readCheckSettings(ctx.asset), checkTrial())
  const checks = [
    ...await rule.before?.(ctx, doc, inputs, saved, own, pose) ?? [],
    ...await tilesetRepeatChecks(ctx, doc, inputs),
    ...await tilePackBorderChecks(ctx, doc),
    ...cutChecks(doc, await checkPixelDocument(doc, { blobs: ctx.asset.blobs }, undefined, { stray: !strayOff }), saved.checks),
    ...await rule.after?.(ctx, doc, saved) ?? [],
    ...finishRunCheck(ctx.def, own, !own && await judgedOnce(ctx), doc.frames[0].id),
    ...effectFramesCheck(await effectFrameCount(ctx.asset, ctx.def, doc.effectCutCount), doc.frames.length, doc.frames[0].id),
    ...posesPointsCheck(ctx.def, doc.finish, doc.frames.length, doc.frames[0].id),
    ...finishValuesCheck(ctx.def, doc.finish, doc.frames[0].id),
    ...await exitFrameChecks(ctx, doc, saved.checks)
  ]
  const skipped = [...saved.skipped ?? [], ...strayOff ? [{ id: 'stray', label: '떨어진 점', level: 'notice' as const }] : []]
  return { checks: [...saved.checks, ...checks], proposals: saved.proposals, kind: saved.kind, ...skipped.length ? { skipped } : {} }
}

async function exitFrameChecks(ctx: StageContext, doc: PixelDocument, saved: StageCheck[]): Promise<StageCheck[]> {
  if (ctx.id !== PROP_FINISH_STAGE || doc.finish?.kind !== 'prop') return []
  if (saved.some(({ id, ok }) => !ok && (id === 'exitFrameSize' || id === 'exitFrameAnchor'))) return []
  const request = await readKindRequest(ctx.asset)
  if (request?.settings.kind !== 'prop') return []
  const { x, y } = doc.finish.anchor
  const problem = topExitFrameProblem(request.settings.prop, doc, [x, y])
  return problem ? [{
    ...rigCheck('exitFrame', false, problem, 'block'),
    label: '문틀 배치', frameId: doc.frames[0].id
  }] : []
}

async function tilesetRepeatChecks(ctx: StageContext, doc: PixelDocument, inputs: InputRef[]): Promise<StageCheck[]> {
  if (ctx.id !== TOUCH || ctx.asset.meta.kind !== 'tileset') return []
  const input = inputs.find(({ stageId }) => stageId === CLEAN)
  if (!input || documentHash(doc) === input.hash) return []
  const tile = await readTileRequest(ctx.asset)
  if (tile?.settings.kind !== 'tileset') return []
  const pinned = (await readPinned(ctx.asset, input)).document
  const [before, after] = await Promise.all([body(ctx.asset, pinned), body(ctx.asset, doc)])
  const cells = tilesetRepeatDiff(tile.settings.tileset, before, after)
  if (!cells.length) return []
  return [{
    id: 'tileRepeatDiff', label: '같은 모양 조각의 손질 차이', level: pinned.tileContactsPrepared ? 'block' : 'notice', ok: false,
    text: '마무리는 같은 모양의 첫 조각을 반복해서 씁니다. 표시한 칸의 색을 맞춰 주세요.',
    amount: `${cells.length}칸`, cells: cells.slice(0, 4096), cellCount: cells.length,
    frameId: doc.frames[0].id, candidateId: null, proposalId: null
  }]
}

async function tilePackBorderChecks(ctx: StageContext, doc: PixelDocument): Promise<StageCheck[]> {
  if (ctx.id !== MATERIAL_FINISH_STAGE || !ctx.asset.meta.nativeTiles || doc.finish?.kind !== 'material' || !doc.finish.terrainPack) return []
  const tile = await readTileRequest(ctx.asset)
  if (tile?.settings.kind !== 'tileset' || !tilePackHasFixedBorder(tile.settings.tileset)) return []
  const { base, variants } = await inspectTilePackBorders(ctx.asset, doc)
  const checks: StageCheck[] = []
  for (const { id, name, problem } of [base, ...variants]) {
    if (problem) checks.push({
      ...rigCheck(TILE_PACK_BORDER_CHECK, false, problem, 'block'), label: `${name} 테두리`, frameId: id
    })
  }
  if (base.problem) return checks
  for (const { id, name, problem, cells } of variants) {
    if (problem) continue
    checks.push({
      id: TILE_PACK_BORDER_CHECK, label: `${name} 테두리`, frameId: id, level: 'notice', ok: !cells.length,
      text: cells.length ? '게임에 보낼 그림에서 바깥 한 줄을 바탕 1과 맞춥니다.' : '바깥 한 줄이 바탕 1과 같습니다.',
      amount: cells.length ? `${cells.length}칸 맞춤` : '같음', cells, cellCount: cells.length, candidateId: null, proposalId: null
    })
  }
  return checks
}

/**
 * The script results saved for this very draft (`own`). Without them 04 uses the 03 results until 다시 검사 has judged
 * this draft: the proposals that still fit, and on an edited draft the 03 rows judged again where they block.
 */
async function savedChecks(ctx: StageContext, doc: PixelDocument, inputs: InputRef[], base?: PixelDocument): Promise<{ found: StageArtifacts; own: boolean }> {
  const hash = documentHash(doc)
  const artifacts = await readStageArtifacts(store(ctx), hash)
  if (base) {
    const fresh = blockingChecks(await body(ctx.asset, doc), base)
    const ids = new Set(fresh.map(({ id }) => id))
    return {
      found: { ...artifacts, checks: [...fresh, ...artifacts?.checks.filter(({ id }) => !ids.has(id)) ?? []], proposals: artifacts?.proposals ?? [] },
      own: !!artifacts
    }
  }
  if (artifacts) return { found: artifacts, own: true }
  const input = inputs.find(({ stageId }) => stageId === CLEAN)
  const original = ctx.id === TOUCH && input ? await readStageArtifacts(store({ ...ctx, id: CLEAN }), input.hash) : null
  if (!input || !original) return { found: { checks: [], proposals: [] }, own: false }
  const edited = hash !== input.hash
  const image = await body(ctx.asset, doc)
  const proposals = (await Promise.all(original.proposals.map(async (proposal) => {
    const layer = doc.layers.find(({ id }) => id === proposal.layerId)
    if (layer?.kind !== 'pixel' || !doc.frames.some(({ id }) => id === proposal.frameId)) return []
    const cel = layer.cels[proposal.frameId]
    const source = cel ? decodePng(await ctx.asset.blobs.get(cel.image)) : null
    const inBounds = proposal.cells.filter(({ x, y }) => x >= 0 && x < doc.width && y >= 0 && y < doc.height)
    const unchanged = inBounds.filter(({ x, y, before }) => {
      const cx = x - (cel?.x ?? 0), cy = y - (cel?.y ?? 0)
      const color = source && cx >= 0 && cx < source.width && cy >= 0 && cy < source.height ? pixelAt(source, cx, cy) : null
      return color === before
    })
    const changedCellCount = edited ? inBounds.length - unchanged.length : 0
    const cells = unchanged.filter(({ after }) => after === null || doc.palette.includes(after))
    return cells.length || changedCellCount
      ? [{ ...proposal, cells, ...(changedCellCount ? { changedCellCount } : {}) }] : []
  }))).flat()
  // The 03 checks were judged on input.hash; an edited draft keeps every row (막는 검사가 빠지지 않게).
  const pinned = edited ? (await readPinned(ctx.asset, input)).document : null
  const actionable = new Set(proposals.filter(({ cells }) => cells.length > 0).map(({ id }) => id))
  const checks = pinned ? staleChecks(original.checks, blockingChecks(image, pinned, (await readKindRequest(ctx.asset))?.fit), actionable) : original.checks
  return { found: { checks, proposals, skipped: original.skipped }, own: false }
}

/** 팔레트 (unless the saved results have it) and 떨어진 점, one row per cut, named by the cut's tag and number. */
function cutChecks(doc: PixelDocument, findings: CheckFinding[], saved: StageCheck[]): StageCheck[] {
  const frameIndices = new Map(doc.frames.map(({ id }, index) => [id, index]))
  const frameLabels = doc.frames.map((_, index) => {
    if (doc.frames.length === 1) return ''
    const tag = doc.tags.find(({ from, to }) => (frameIndices.get(from) ?? Infinity) <= index && index <= (frameIndices.get(to) ?? -1))
    const start = tag ? frameIndices.get(tag.from) ?? 0 : 0
    return ` · ${tag ? tag.name + ' ' : ''}${index - start + 1}번 컷`
  })
  const cellsOf = (frameId: string, check: string) => findings.filter((cell) => cell.frameId === frameId && cell.check === check).map(({ x, y }) => ({ x, y }))
  const checks: StageCheck[] = []
  if (!saved.some(({ id }) => id === 'palette')) {
    for (const [index, frame] of doc.frames.entries()) {
      const cells = cellsOf(frame.id, 'palette')
      checks.push({
        id: 'palette', label: `팔레트${frameLabels[index]}`, level: 'block', ok: cells.length === 0,
        text: cells.length ? '팔레트에 없는 색을 팔레트 안의 색으로 바꿔 주세요.' : '팔레트에 있는 색만 썼습니다.',
        amount: cells.length ? `${cells.length}칸` : `${doc.palette.length}색`,
        cells: cells.slice(0, 200), cellCount: cells.length, frameId: frame.id, candidateId: null, proposalId: null
      })
    }
  }
  for (const [index, frame] of doc.frames.entries()) {
    const cells = cellsOf(frame.id, 'stray')
    checks.push({
      id: 'stray', label: `떨어진 점${frameLabels[index]}`, level: 'notice', ok: cells.length === 0,
      text: cells.length ? '주변 여덟 칸이 모두 투명한 점이 있습니다.' : '떨어진 점이 없습니다.',
      amount: `${cells.length}칸`, cells: cells.slice(0, 200), cellCount: cells.length,
      frameId: frame.id, candidateId: null, proposalId: null
    })
  }
  return checks
}

/** 모형: the model must stay on the canvas (막음); how it lies over the 04 picture is 알림. */
async function modelChecks(ctx: StageContext, doc: PixelDocument): Promise<StageCheck[]> {
  const found = mannequinLayer(doc)
  if (!found) return [rigCheck('mannequin', false, '모형이 없습니다. 손질을 다시 확정하거나 모형 단계를 새로 시작해 주세요.', 'block')]
  const picture = await body(ctx.asset, doc)
  return mannequinChecks(found.layer.mannequin, picture).map((check) => ({
    ...rigCheck(`mannequin-${check.id}`, check.ok, check.text, check.level === 'block' ? 'block' : 'notice'),
    label: mannequinCheckLabel(check.id, found.layer.mannequin),
    frameId: doc.frames[0].id
  }))
}

/**
 * A kind stage before its first run (KindPanelView.firstRun): 06 자세 before its poses are drawn, a finishing stage whose script never judged a draft, or
 * 04 프레임 holding only the copied 02 picture of a several-frame request. A one-frame request is complete as copied.
 */
async function needsFirstRun(ctx: StageContext, versions: number, draft: PixelDocument | null): Promise<boolean> {
  // 흠 14: a 05 draft without its values (started again from a new 04) needs 05 run again, confirmed versions or not.
  if (draft && finishValuesCheck(ctx.def, draft.finish, draft.frames[0].id).some(({ ok }) => !ok)) return true
  if (versions > 0) return false
  // An item with a grip already placed on the canvas only needs the app's checks.
  if (ctx.def.kindPanel === 'item' && draft?.finish?.kind === 'item' && draft.finish.grip) return false
  // 06 자세: drawing the four poses is the first run; once drawn, 다시 요청 marks points or redraws chosen cuts.
  if (ctx.def.kindPanel === 'poses') return draft?.finish?.kind !== 'poses'
  // M41 06 움직임 keeps the tileset finish and adds motion to it.
  if (ctx.id === TILESET_MOTION_STAGE) return !(draft?.finish?.kind === 'tileset' && draft.finish.motion)
  if (isTileKindStage(ctx.id)) return draft?.finish?.kind !== ctx.def.kindPanel
  if (KIND_JUDGED_STAGES.includes(ctx.id)) return !(await judgedOnce(ctx))
  const wanted = await effectFrameCount(ctx.asset, ctx.def, draft?.effectCutCount)
  return wanted !== null && wanted > 1 && (draft?.frames.length ?? 1) === 1
}

/** M26 C 리뷰 2: draft start previews, by stage folder and draft creation (a new attempt gets a new time). */
const startPreviews = new Map<string, string>()
const cutComparisons = new Map<string, Awaited<ReturnType<typeof touchChanges>>>()

/** The draft as it started, before every edit in its history. */
export async function draftStart(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument>): Promise<PixelDocument | null> {
  let start = draft.document
  let steps = 0
  for await (const doc of stage.earlierDocuments(draft)) {
    start = doc
    steps++
  }
  return steps === draft.history.done.length ? start : null
}

async function startPreview(ctx: StageContext, draft: DraftFile<PixelDocument>): Promise<string | null> {
  const key = `${ctx.asset.dir}\0${ctx.id}\0${draft.createdAt}`
  const known = startPreviews.get(key)
  if (known) return known
  const start = await draftStart(store(ctx), draft)
  if (!start) return null
  const url = await preview(ctx.asset, start)
  startPreviews.set(key, url)
  return url
}

export async function viewStage(ctx: StageContext, reading = false, poseKeptTouch?: InputRef): Promise<StageView> {
  const view = await viewUnheld(ctx, reading, poseKeptTouch)
  if (ctx.asset.meta.kind === 'material') {
    view.coverPlan = await readCoverPlan(ctx.asset)
    const profile = (await readTileRequest(ctx.asset))?.profile
    if (profile) {
      const { view: side, camera, tileSize, palette, paletteRef, style, styleRef } = profile
      view.materialProfile = { view: side, camera, tileSize, palette, paletteRef, style, styleRef }
    }
  }
  if (ctx.id === DESIGN && (ctx.asset.meta.kind === 'wall' || ctx.asset.meta.kind === 'door')) {
    const tile = await readTileRequest(ctx.asset)
    const candidates = await readCandidates(ctx.asset)
    const picked = candidates.find(({ id }) => id === view.design?.pickedId)
    // A material this library no longer has is reported by the input card, not here.
    if (tile && picked) view.gridRedraw = await gridRedraw(ctx.asset, tile.settings, picked).catch(() => null) ?? undefined
  }
  if (ctx.id === DESIGN && ctx.asset.meta.kind === 'tileset') view.tilesetUpdates = await tilesetMaterialUpdates(ctx.asset)
  if (ctx.id === TOUCH && ctx.asset.meta.kind === 'prop') {
    view.propCanvas = propCanvasView(await readKindRequest(ctx.asset), await store(ctx).latestVersion(), view.draft?.documentHash ?? null)
  }
  // A migrating asset (m7a-migrate.md 3절): the buttons stay off with the reason, and every write is refused anyway.
  const heldWhy = holdWhy(await readHold(ctx.asset.dir), 'edit')
  return heldWhy ? { ...view, heldWhy, confirmWhy: heldWhy, redoWhy: heldWhy } : view
}

async function designRequestText(asset: AssetHandle) {
  const spec = asset.meta.kind === 'character' ? await readCharacterSpec(asset) : await readKindRequest(asset)
  return spec ? { designRequest: spec.request, hasDesignReferences: !!spec.references.length } : { designRequest: '' }
}

async function viewUnheld(ctx: StageContext, reading: boolean, poseKeptTouch?: InputRef): Promise<StageView> {
  let lostInput: string | undefined
  const readInput = <T>(work: Promise<T>, fallback: T): Promise<T> => reading ? work.catch(() => {
    lostInput = '이 그림에 연결된 앞 판을 읽을 수 없습니다.'
    return fallback
  }) : work
  const pinnedDocument = async (ref: InputRef) => readInput(readPinned(ctx.asset, ref).then(({ document }) => document), null)
  const stage = store(ctx)
  const versions = await Promise.all((await stage.listVersions()).map((n) => stage.readVersion(n)))
  const latest = versions.at(-1)
  const draft = await readDraft(ctx)
  const origin = draft?.origin
  const ready = draft && !origin?.pending ? draft : null
  const hash = ready ? documentHash(ready.document) : null
  const reference = ready ? await regionReference(ctx.asset, ctx.id, ready).catch(() => null) : null
  const candidates = ctx.id === DESIGN ? await readCandidates(ctx.asset) : null
  const pickedId = origin?.candidateId ?? null
  const picked = candidates?.find(({ id }) => id === pickedId)
  const newestCandidate = candidates?.at(-1)
  // W66 리뷰 7: picking the confirmed 시안 again after looking at newer ones marks those as seen (`candidatesSeen`).
  const newCandidate = !!latest && !!newestCandidate && (latest.candidateCount === undefined
    ? newestCandidate.createdAt > latest.committedAt : newestCandidate.number > latest.candidateCount) &&
    !(origin?.candidatesSeen !== undefined && newestCandidate.number <= origin.candidatesSeen)
  const newest = await newestInputs(ctx)
  const pose = activePoseInputs(ctx.id, ready?.origin)
  const restart = pose ? null : await selectedRestartInput(ctx, origin, newest)
  const inputOrigin = origin ?? { inputs: latest?.inputs ?? (ctx.id === DESIGN ? await initialDesignInputs(ctx) : []) }
  const decisions = ctx.id === DESIGN ? (await designChoices(ctx)).map(({ latest }) => latest) : []
  const upstream = await readInput(upstreamChanges(ctx, {
    ...inputOrigin, kept: [...(origin?.kept ?? []), ...decisions, ...(restart ? [restart] : []), ...(poseKeptTouch ? [poseKeptTouch] : [])]
  }), []).then((changes) => pose ? changes.filter(({ stageId }) => stageId === TOUCH) : changes)
  const pinned = ctx.id === DESIGN ? inputOrigin.inputs : await readInput(pinnedAssetInputs(ctx.asset, inputOrigin), [])
  const assetInputs = await assetInputViews(ctx.asset, pinned)
  const inputProblem = assetInputs.find(({ problem, used }) => problem && (ctx.id === DESIGN || used))?.problem
  const subject = ready?.document ?? latest?.document
  const limbDepthWarnings = subject && await referenceLimbWarnings(ctx, subject, ready?.origin?.inputs ?? latest?.inputs ?? [])
  const guidePending = ctx.id === PARTS && poseGuidesChanged(subject, ready ? ready.origin?.pose : latest)
  const emptyArtifacts: StageArtifacts = { checks: [], proposals: [] }
  const activeTaskBase = ready && ctx.id === TOUCH ? await readInput(pixelTaskBase(ctx, ready), null) : null
  const poseSource = pose ? await resolveStageSource(ctx.asset, ctx.id, pose).catch(() => null) : null
  const poseWhy = pose && !poseSource ? '자세 확인의 앞 작업본이 바뀌었습니다. 다시 계산해 주세요.' : null
  const checkPose = ctx.id === PARTS || poseSource ? pose : undefined
  const artifacts = subject ? await readInput(stageArtifacts(ctx, subject, origin?.inputs ?? latest?.inputs ?? [], activeTaskBase ?? undefined, checkPose), emptyArtifacts) : emptyArtifacts
  if (guidePending) artifacts.checks = artifacts.checks.filter(({ amount }) => amount !== '다시 검사 필요')
  if (picked) artifacts.checks.push({
    id: 'design-png', label: '시안 PNG', level: 'block', ok: true, text: '시안 그림을 읽었습니다.',
    amount: `${picked.width}×${picked.height}`, cells: [], cellCount: 0, frameId: null, candidateId: picked.id, proposalId: null
  })
  const { sameOrigin, matchesLatest, duplicateScript, sameDocument } = stageVersionMatch(ctx.id, latest ?? null, ready ? hash ?? undefined : undefined, origin)
  const facts: DraftFacts = {
    upstreamChanged: upstream.length > 0, restart: !!restart, ready: !!ready, draft: !!draft, confirmed: !!latest,
    candidates: candidates?.length ?? 0, newCandidate, sameDocument: sameDocument && !guidePending
  }
  const state = stageState(facts)
  const migratedFinish = state === 'confirmed' && sameDocument && latest?.version === 1 && ready?.createdBy === 'tool:migrate' &&
    artifacts.checks.some(({ id, ok }) => !ok && (id === 'finish-run' || id === 'tileFinish'))
  if (migratedFinish) {
    artifacts.checks = artifacts.checks.filter(({ id, ok }) => ok || (id !== 'finish-run' && id !== 'tileFinish'))
    artifacts.checks.push({
      id: 'migration-finish', label: '등록본에서 옮긴 마무리', level: 'notice', ok: true,
      text: '이전할 때 등록 자료와 견준 확정판입니다. 작업본을 고치면 다시 검사해 주세요.',
      amount: '이전 비교', cells: [], cellCount: 0, frameId: null, candidateId: null, proposalId: null
    })
  }
  const failedChecks = artifacts.checks.filter((check) => check.level === 'block' && !check.ok)
  const blocked = failedChecks.length
  const reasonChecks: readonly string[] = isTileKindStage(ctx.id) ? REASON_CONFIRMABLE_CHECKS[ctx.id] : ctx.id === MANNEQUIN_STAGE ? MANNEQUIN_REASON_CHECKS
    : partsReasonChecks(ctx.id)
  // M50 리뷰 2: the confirmed version itself, confirmed past these very checks with a written reason, asks no reason again.
  const noted = matchesLatest && latest?.confirmNote ? new Set(latest.confirmNote.checks) : null
  const passedByNote = !!noted && failedChecks.every(({ id }) => noted.has(id))
  // W75real2-01: a confirmed version asks no reason (nothing to confirm), and a row waiting for 다시 검사 is not passed by one.
  const confirmReason = state !== 'confirmed' && blocked > 0 && !passedByNote &&
    failedChecks.every(({ id, amount }) => reasonChecks.includes(id) && amount !== '다시 검사 필요') &&
    (ctx.id !== '05-material' || (subject?.finish?.kind === 'material' && subject.finish.route === 'drafts'))
    ? { checks: [...new Set(failedChecks.map(({ id }) => id))], text: ctx.id === '05-tileset' ? '이웃 타일의 경계가 맞지 않는 곳이 있습니다. 그대로 확정하려면 까닭을 적어 주세요.'
      : ctx.id === TILESET_MOTION_STAGE ? '움직임 경계나 멈춘 경계가 맞지 않는 곳이 있습니다. 그대로 확정하려면 까닭을 적어 주세요.'
      : ctx.id === WALL_FINISH_STAGE ? '견본 방의 바닥과 벽이 잘 구별되지 않습니다. 그대로 확정하려면 까닭을 적어 주세요.'
        : ctx.id === MANNEQUIN_STAGE ? `${stageBody(ctx.asset.meta)?.limbs === false ? '모형의 디딤 부위가' : '모형 다리가'} 그림과 맞지 않습니다. 「AI로 모형 맞추기」나 「모형 맞추기」로 고치거나, 정말 맞출 수 없는 그림이면 까닭을 적고 확정해 주세요.`
          : ctx.id === PARTS || isDirectionParts(ctx.id) ? limbWords(partsReasonText(failedChecks.map(({ id }) => id), ctx.id), stageBody(ctx.asset.meta)) : '이음새 실패가 있습니다. 그대로 확정하려면 까닭을 적어 주세요.' } : undefined
  const startedFrom = sameOrigin && latest ? versionRef(ctx.asset, latest) : origin?.startedFrom ??
    (latest ? versionRef(ctx.asset, latest) : null)
  const sheet = FRAME_SHEET_STAGES.includes(ctx.id)
  const compareCuts = async (base: PixelDocument, baseHash: string) => {
    if (ctx.id !== TOUCH || !subject || (base.frames.length === 1 && subject.frames.length === 1)) return
    const key = `${baseHash}/${hash ?? latest?.documentHash}`
    const known = cutComparisons.get(key)
    if (known) return known
    const comparison = await touchChanges(ctx.asset, base, subject)
    if (cutComparisons.size >= 128) cutComparisons.delete(cutComparisons.keys().next().value!)
    cutComparisons.set(key, comparison)
    return comparison
  }
  const draftChanges = async () => {
    if (!ready || ctx.id === DESIGN) return { changedCells: 0 }
    const base = activeTaskBase ?? poseSource?.touch.document ?? (startedFrom && startedFrom.stageId !== DESIGN ? await pinnedDocument(startedFrom) : null)
    if (lostInput && !base) return { changedCells: 0 }
    if (ctx.id === TOUCH && base && (base.frames.length > 1 || ready.document.frames.length > 1)) {
      const comparison = await compareCuts(base, documentHash(base))
      if (comparison) return comparison
    }
    if (sheet || (ctx.id === TOUCH && !base && ready.document.frames.length > 1)) {
      const { changedCells, cuts } = await frameChanges(ctx.asset, base, ready.document)
      return { changedCells, changedFrames: cuts.length }
    }
    const image = await body(ctx.asset, ready.document)
    const start = base ? await body(ctx.asset, base) : blankImage(image.width, image.height)
    return { changedCells: changedCells(start, image).length }
  }
  const missingInput = ctx.def.inputs.length > newest.filter((input) => !isAssetInputRef(input)).length
  const setupRef = (ready ? origin?.inputs : latest?.inputs)?.find((input) => !isAssetInputRef(input) && ctx.def.inputs.includes(input.stageId))
  const taskConfirmWhy = activeTaskBase && (!setupRef || documentHash(activeTaskBase) !== setupRef.hash)
    ? '픽셀 손질 일에서 함께 확정해 주세요.' : null
  // 2판 2-1: 06 부위 shows its part colours on the picture. W66 리뷰 10: 05 관절 sends its joints (`rig`) for the
  // screen to draw over the picture as a 관절 run's result is drawn, so the picture itself stays plain.
  const method = { blobs: ctx.asset.blobs }
  const firstJoints = ctx.id === JOINTS && !latest && ready ? await draftStart(stage, ready) : null
  const partPicture = ctx.id === PARTS && subject ? await rigPartPicture(subject, method, true) : null
  const partEdits = ctx.id === PARTS && subject ? {
    draft: null as Awaited<ReturnType<typeof countPartEdits>>,
    versions: {} as NonNullable<StageView['partEdits']>['versions']
  } : undefined
  if (partEdits && subject) {
    if (ready) {
      const base = await readInput(readPoseBaseline(ctx.asset, origin?.pose), null) ??
        (startedFrom?.stageId === PARTS ? await pinnedDocument(startedFrom) : await draftStart(stage, ready))
      if (base) partEdits.draft = await countPartEdits(base, ready.document, method)
    }
    await Promise.all(versions.slice(-3).map(async (version) => {
      if (version.documentHash === (hash ?? latest?.documentHash)) return
      const counts = await countPartEdits(version.document, subject, method)
      if (counts) partEdits.versions[version.version] = counts
    }))
  }
  const jointRig = (doc: PixelDocument) => ctx.id === JOINTS ? { rig: jointSnapshot(doc) } : {}
  const picture = async (doc: PixelDocument): Promise<string> => {
    if (sheet) return sheetPreview(doc, method)
    const shown = doc === subject ? partPicture : ctx.id === PARTS ? await rigPartPicture(doc, method, false) : null
    return shown ? pngUrl(encodePng(shown.image)) : preview(ctx.asset, doc)
  }
  const directionPics = ctx.id === DIRECTIONS_STAGE && subject
    ? await directionPictures(ctx.asset, subject, setupRef ? await pinnedDocument(setupRef) : null, setupRef?.version) : null
  let directionBase = ctx.id === DIRECTIONS_STAGE ? subject?.directions?.base : undefined
  let directionInputBases: StageView['directionInputBases']
  if (ctx.id === DIRECTIONS_STAGE) {
    const set = ctx.asset.meta.directionSet
    const game = await directionDefaults(ctx.asset)
    const baseFor = async (ref: InputRef | undefined) => {
      const model = set === 'quarter' ? null : await modelBehind(ctx.asset, ref).catch(() => null)
      return initialDirectionSet(ctx.asset.meta, model, game).base
    }
    const parts = new StageStore<PixelDocument>(ctx.asset, ctx.def.inputs[0])
    const bases: NonNullable<StageView['directionInputBases']> = {}
    await Promise.all((await parts.listVersions()).map(async (version) => {
      const record = await parts.readVersion(version).catch(() => null)
      if (record) bases[version] = await baseFor(versionRef(ctx.asset, record))
    }))
    directionInputBases = bases
    const input = (ready ? origin?.inputs ?? newest : newest)[0]
    directionBase ??= (input && bases[input.version]) ?? await baseFor(input)
  }
  const fit = ctx.id === MANNEQUIN_STAGE && subject ? mannequinLayer(subject)?.layer.mannequin : null
  const modelEditId = fit ? ready?.history.done.at(-1) : null
  const model = fit && subject ? {
    picture: pngUrl(encodePng(await renderPixelLayers(subject, { blobs: ctx.asset.blobs }, subject.frames[0].id))),
    guide: pngUrl(guidePng(fit, fit.rest, subject.width, subject.height, { joints: true })),
    lastEdit: modelEditId ? modelEditReason(fit, await stage.readEdit(modelEditId)) : null
  } : undefined
  const bodyWords = ctx.asset.meta.kind === 'character' ? stageBody(ctx.asset.meta) : null
  const finishToUndo = ready ? await lastFinishEdit(ctx, ready) : null
  const layers = ctx.id === LAYERS_STAGE ? await layersView(ctx, ready) : null
  const iconRef = (origin?.inputs ?? latest?.inputs)?.find(({ stageId }) => stageId === ITEM_FINISH_STAGE)
  return {
    assetId: ctx.asset.meta.assetId, def: ctx.def, state, blocked,
    ...(candidates ? await designRequestText(ctx.asset).catch(() => ({ designRequest: '' })) : {}),
    ...(model ? { model } : {}),
    ...(layers && { layers }),
    ...(limbDepthWarnings?.length && { limbDepthWarnings }),
    versions: await Promise.all(versions.map(async (version) => {
      const exportVersion = await bundleExportedAs(stage, version.version, version.version === latest?.version)
      return {
        version: version.version, inputs: version.inputs, runId: version.runId ?? null, committedAt: version.committedAt,
        documentHash: version.documentHash, confirmNote: version.confirmNote, candidateId: version.candidateId ?? null,
        ...(version.checksOff ? { checksOff: offRowsOf(version.checksOff) } : {}),
        exported: exportVersion !== null, exportVersion,
        preview: await picture(version.document), ...jointRig(version.document),
        cutChanges: (await compareCuts(version.document, version.documentHash))?.cutChanges,
        ...(version.document.finish?.kind === 'prop' ? { propFinish: version.document.finish } : {}),
        directionPictures: ctx.id === DIRECTIONS_STAGE
          ? await directionPictures(ctx.asset, version.document, version.inputs[0] ? await pinnedDocument(version.inputs[0]) : null, version.inputs[0]?.version) : null
      }
    })),
    // M13e 리뷰 중간 1: the same document on other pinned inputs (06 cut again from a new 05) is a new version to
    // confirm, not the confirmed one: the screen reads this, not the document hash alone.
    draft: ready && hash ? {
      documentHash: hash, matchesLatest: matchesLatest && !!latest && hashJson(latest.inputs) === hashJson(origin?.inputs ?? latest.inputs), startedFrom, ...await draftChanges(), preview: await picture(ready.document), ...jointRig(ready.document),
      ...(reference ? { regionReference: reference.kind } : {}),
      referenceOrigin: designReferenceOrigin(origin),
      ...(firstJoints ? { startRig: jointSnapshot(firstJoints) } : {}),
      ...ctx.id === PIXEL && startedFrom?.stageId === DESIGN && ready.history.done.length ? { startPreview: await startPreview(ctx, ready) } : {}
    } : null,
    finish: await finishPreviewFor(ctx.asset, ctx.id, subject ?? null),
    directionPictures: directionPics,
    ...(directionBase ? { directionBase, directionInputBases } : {}),
    ...sheet ? { frameSheet: subject ? frameSheet(subject) : null } : {},
    ...(partPicture ? { partGuide: partPicture.guide } : {}),
    ...(partEdits ? { partEdits } : {}),
    // Only the parts a hidden-part run accepts (runs.ts refuses effect parts).
    checksOff: artifacts.offRows ?? [],
    ...bodyWords ? { body: bodyWords } : {},
    ...ctx.id === PARTS ? { partIds: subject ? subject.layers.flatMap((layer) => layer.kind === 'rig-part' ? layer.parts.flatMap(({ id, role }) => role === 'fx' ? [] : [id]) : []) : [] } : {},
    upstream, restartPending: !!restart, assetInputs, design: candidates && {
      candidates: await Promise.all(candidates.map((candidate) => candidateView(ctx.asset, candidate))), pickedId,
      ...(origin?.autoPicked && { autoPicked: true as const }),
      draftSavedAt: picked && ready ? await stage.draftSavedAt() : undefined,
      confirmed: versions.flatMap((version) => version.candidateId ? [{
        version: version.version, candidateId: version.candidateId
      }] : [])
    },
    checks: subject ? {
      subject: ready && !migratedFinish ? { kind: 'draft' } : { kind: 'version', version: latest!.version },
      documentHash: documentHash(subject), checkedAt: new Date().toISOString(), checks: artifacts.checks
    } : null,
    proposals: artifacts.proposals, activeRunId: null,
    confirmReason,
    sendWhy: ctx.id === PARTS && latest && ctx.asset.meta.directionSet ? (await directionsLink(ctx.asset, latest)).stale
      : ctx.id === PROP_STATES_STAGE && latest ? await readInput(propStatesStale(ctx.asset, latest), null) : null,
    // W74 wfix 21: last, so the pose task still sees what else blocks it (it skips this reason).
    confirmWhy: lostInput ?? (guidePending ? POSE_GUIDE_RECUT : null) ?? poseWhy ?? taskConfirmWhy
      ?? failedChecks.find(({ id }) => id === 'exitFrame' || id === 'exitFrameAnchor' || id === 'exitFrameSize'
        || (ctx.id === DIRECTIONS_STAGE && id.endsWith('-ground')))?.text ?? confirmWhy({
      ...facts, design: ctx.id === DESIGN, duplicateScript, blocked, confirmReason: !!confirmReason,
      rigBodyWhy: artifacts.checks.find(({ id, ok }) => id === 'rigBody' && !ok)?.text ?? null
    }) ?? (await confirmsWithPose(ctx.asset, ctx.id, ready?.origin) ? POSE_TASK_CONFIRM_WHY : null) ?? layers?.confirmWhy ?? null,
    redoWhy: lostInput ?? (guidePending ? POSE_GUIDE_RECUT : null) ?? poseWhy ?? inputProblem ?? await directionsModelWhy(ctx) ?? (upstream.length ? '바뀐 앞 판을 어떻게 쓸지 골라 주세요.' :
      missingInput && !ready ? '앞 단계를 먼저 확정해 주세요.' : null),
    ...ctx.id === PIXEL && ctx.asset.meta.kind === 'character' && ctx.asset.meta.method === 'pixel' ? { restartWhy: await designsOffGrid(ctx) } : {},
    kindPanel: await kindPanelView(ctx.asset, ctx.def, 'kind' in artifacts ? artifacts.kind : undefined, await needsFirstRun(ctx, versions.length, ready?.document ?? null),
      (draft ?? latest)?.document.finish ?? null, {
        lastFinishEdit: finishToUndo?.reason ?? null,
        ...(ctx.def.kindPanel === 'item' && { lastFinishEditId: finishToUndo?.id ?? null }),
        firstCut: ctx.id === EFFECT_FRAMES_STAGE ? (ready ?? latest)?.document.frames[0]?.id ?? null : null
      }, (draft ?? latest)?.document, ctx.id === ITEM_POSES_STAGE && iconRef ? await pinnedDocument(iconRef) ?? undefined : undefined)
  }
}

/** Large 시안 are drawn at the game's size with 「픽셀화」, never scaled: 02 cannot start from them. */
async function designsOffGrid(ctx: StageContext): Promise<Record<number, string>> {
  const { canvas } = (await readCharacterSpec(ctx.asset)).defaults
  const design = new StageStore<PixelDocument>(ctx.asset, DESIGN)
  const rows = await Promise.all((await design.listVersions()).map(async (version) => {
    const picture = (await design.readVersion(version)).document.layers.find((layer) => layer.kind === 'reference')
    const bytes = picture && await ctx.asset.blobs.get(picture.image).catch(() => null)
    return [version, bytes ? tooBigWhy({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }, canvas) : null] as const
  }))
  return Object.fromEntries(rows.flatMap(([version, why]) => why ? [[version, why]] : []))
}

async function ownMethodStage(target: StageTarget) {
  const asset = await stageAsset(target)
  const graph = getMethod(asset.meta.method).graph?.(asset)
  if (!graph) return null
  const def = graph.stages.find(({ id }) => id === target.stageId)
  if (!def) throw new Error('이 에셋에 해당 단계가 없습니다')
  return { asset, def }
}

/**
 * The draft's newest edit when it changed only the panel's values, or null: `finish` on finishing stages, `layered` on
 * the layer editing stage (M37, [되돌리기] in the layer editor).
 */
async function lastFinishEdit(ctx: StageContext, draft: PixelDraft) {
  return (await finishUndoSteps(ctx, draft))?.at(-1) ?? null
}

/**
 * The finish edits one 되돌리기 takes back, newest first, or null. M41 06: 다시 검사 saves the mask it found itself
 * (`tool:stage`) after the person's edit that cleared it, so one press takes back both; alone it would only be found again.
 */
async function finishUndoSteps(ctx: StageContext, draft: PixelDraft) {
  const key = ctx.def.kindPanel === 'layers' ? 'layered' : 'finish'
  const steps = []
  for (const id of draft.history.done.slice(-2).reverse()) {
    const bundle = await store(ctx).readEdit(id)
    const finishOnly = bundle.changes.length > 0 && bundle.changes.every((change) => isValueChange(change) && change.path.length === 1 && change.path[0] === key)
    if (!finishOnly) return null
    steps.push(bundle)
    if (ctx.id !== TILESET_MOTION_STAGE || bundle.author !== 'tool:stage') return steps
  }
  return null
}

export async function openStage(target: StageTarget): Promise<StageView> {
  const methodStage = await ownMethodStage(target)
  if (methodStage) {
    const { asset, def } = methodStage
    if (def.copyInput) await graphLock(asset, () => ensureMethodInput(asset, def))
    return viewMethodStage(asset, def)
  }
  const ctx = await stageContext(target)
  await ensureDesign(ctx)
  await ensureTouch(ctx)
  if (ctx.asset.meta.kind === 'character') return sharedRead(ctx.asset, `open ${target.stageId}`, async () => viewStage(await stageContext(target)))
  return viewStage(ctx)
}

export async function openStageReadOnly(target: StageTarget): Promise<StageView> {
  const owned = await ownMethodStage(target)
  if (owned) return viewMethodStage(owned.asset, owned.def)
  const ctx = await stageContext(target)
  return graphLock(ctx.asset, async () => viewStage(await stageContext(target), true))
}

export async function setOutline(target: Pick<StageTarget, 'root' | 'assetId'>, required: boolean): Promise<void> {
  const first = await stageAsset(target)
  await graphLock(first, async () => {
    const asset = await stageAsset(target)
    await refuseHeld(asset.dir, 'edit')
    if (!supportsOutline(asset.meta) || typeof required !== 'boolean') throw new Error('이 에셋은 외곽선 설정을 바꿀 수 없습니다')
    asset.meta.outline = required
    await saveAssetMeta(asset)
  })
}

/** M14b: the asset's 「마무리」 (meta.json `finish`). Turning every step off removes the field, as on older assets. */
export async function setAssetFinish(target: Pick<StageTarget, 'root' | 'assetId'>, settings: unknown): Promise<void> {
  const parsed = parseFinishSettings(settings)
  const first = await stageAsset(target)
  await graphLock(first, async () => {
    const asset = await stageAsset(target)
    await refuseHeld(asset.dir, 'edit')
    if (!supportsOutline(asset.meta)) throw new Error('이 에셋은 외곽선 효과를 쓸 수 없습니다')
    if (parsed.outline || parsed.shade || parsed.antialias) asset.meta.finish = parsed
    else delete asset.meta.finish
    await saveAssetMeta(asset)
  })
}

export async function listStagesReadOnly(target: Pick<StageTarget, 'root' | 'assetId'>, effectWorkspace = false) {
  const asset = await stageAsset(target)
  const graph = await stageGraph(asset)
  if (effectWorkspace && graph.kind === 'effect' && graph.method === 'pixel') {
    return listStagesFromAsset(target, asset, graph, false, true)
  }
  if (graph.kind !== 'character' || graph.method !== 'pixel') return listStages(target)
  return sharedRead(asset, 'list', async () => {
    const current = await stageAsset(target)
    return listStagesFromAsset(target, current, await stageGraph(current), true)
  })
}

export async function listStages(target: Pick<StageTarget, 'root' | 'assetId'>) {
  const asset = await stageAsset(target)
  return listStagesFromAsset(target, asset, await stageGraph(asset), false)
}

/** Read-only callers hold the graph lock. */
export async function listStagesFromAsset(target: Pick<StageTarget, 'root' | 'assetId'>, asset: AssetHandle, graph: StageGraph, readOnly: boolean, deferEffectFrames = false) {
  const stages = await Promise.all(graph.stages.map((def) => {
    const context = readOnly && stageContextOf(asset, def)
    if (context) return viewStage(context, true)
    if (readOnly) return viewMethodStage(asset, def)
    const stageTarget = { ...target, stageId: def.id }
    return deferEffectFrames && def.id === EFFECT_FRAMES_STAGE ? openStageReadOnly(stageTarget) : openStage(stageTarget)
  }))
  if (!graph.stages.length || asset.meta.method !== 'pixel') return { graph, stages }
  const { sets, blocked } = directionChoices(asset.meta, await directionDefaults(asset))
  const partsBody = asset.meta.partRig && graph.stages.some(({ id }) => id === PARTS) ? await partsBodyStatus(asset) : undefined
  const tile = (await readTileRequest(asset))?.settings
  const tileset = tile?.kind === 'tileset' && tile.tileset ? { on: tile.tileset.motion === 'scroll', why: tileMotionSettingsProblem(tile.tileset) } : null
  return { graph: { ...graph, ...(supportsOutline(asset.meta) && { outline: asset.meta.outline ?? await drawnOutlineRule({ ...asset, meta: { ...asset.meta, finish: undefined } }) !== null, finish: await assetFinishView(asset) }), directionSetsToAdd: sets, directionSetsBlocked: blocked, mannequinAddable: mannequinProblem(asset.meta) === null,
    mannequinNeedsBody: !assetBodyPlan(asset.meta), partRigAddable: partRigProblem(asset.meta) === null,
    aiJoints: asset.meta.partRig === 'custom' && !asset.meta.mannequin, ...(partsBody ? { partsBody } : {}), ...(tileset && { tileMotion: tileset }) }, stages }
}

export function confirmNote(view: Pick<StageView, 'confirmReason'>, note?: ConfirmNote | null): ConfirmNote | undefined {
  const reason = typeof note?.reason === 'string' ? note.reason.trim() : ''
  if (view.confirmReason) {
    if (!reason || Array.from(reason).length > CONFIRM_REASON_LIMIT) throw new Error('확정 까닭을 1–200자로 적어 주세요.')
    if (!Array.isArray(note?.checks) || hashJson([...note.checks].sort()) !== hashJson([...view.confirmReason.checks].sort())) {
      throw new Error('확정을 막는 검사가 바뀌었습니다. 검사 결과를 보고 다시 확정해 주세요.')
    }
  } else if (note) throw new Error('이 단계는 까닭을 적고 확정할 수 없습니다.')
  return view.confirmReason && { reason, checks: view.confirmReason.checks }
}

export async function confirmStage(target: StageTarget, seenHash: string, note?: ConfirmNote | null, take?: KindDesignTake, testMapRevision?: number): Promise<StageView> {
  const methodStage = await ownMethodStage(target)
  if (methodStage) {
    if (take) throw new Error('이 단계에는 받을 픽셀화 결과가 없습니다.')
    const { asset, def } = methodStage
    return graphLock(asset, async () => {
      const store = new StageStore(asset, def.id)
      const draft = await store.readDraft()
      const view = await viewMethodStage(asset, def)
      if (view.confirmWhy) throw new Error(view.confirmWhy)
      const checked = confirmNote(view, note)
      const off = (view.checksOff ?? []).map(({ key }) => key)
      await store.commitVersion('human', undefined, seenHash, (current) => {
        if (hashJson(current) !== hashJson(draft)) throw new Error('작업본의 시작 판이나 편집 기록이 바뀌었습니다.')
      }, view.design?.candidates.at(-1)?.number, checked, undefined, off)
      return viewMethodStage(asset, def)
    })
  }
  const ctx = await stageContext(target)
  if (ctx.id === LAYERS_STAGE) {
    await confirmLayers(ctx, seenHash)
    return viewStage(ctx)
  }
  await graphLock(ctx.asset, async () => {
    const kindDesign = ctx.id === DESIGN && ctx.asset.meta.method === 'pixel' &&
      (ctx.asset.meta.kind !== 'character' || isPortrait(ctx.asset.meta.composition))
    if (!take) {
      const latest = kindDesign ? await store(ctx).latestVersion() : null
      const commit = () => confirmPixelStageInLock(ctx, seenHash, note, Boolean(latest?.kindPixelization))
      return ctx.id === TILESET_FINISH_STAGE && testMapRevision !== undefined
        ? withTestMapRevision(ctx.asset, testMapRevision, commit)
        : commit()
    }
    if (!kindDesign) {
      throw new Error('이 단계에는 받을 픽셀화 결과가 없습니다.')
    }
    if (await redrawRunning(ctx.asset)) throw new Error('이미지 개선이나 픽셀화가 진행 중입니다.')
    const draft = await readDraft(ctx)
    if (!draft?.origin?.candidateId || draft.origin.candidateId !== take.candidateId) {
      throw new Error('확정할 시안의 픽셀화 결과를 골라 주세요.')
    }
    const result = await kindPixelizationTake(ctx.asset, take)
    const latest = await store(ctx).latestVersion()
    const commit = () => confirmPixelStageInLock(ctx, seenHash, note, latest?.kindPixelization?.runId !== result.runId, result)
    const item = result.targetSize.kind === 'item' && result.targetSize.item
    const request = item && await readKindRequest(ctx.asset)
    if (!item || !request || request.settings.kind !== 'item' || hashJson(item) === hashJson(request.settings.item)) return commit()
    const path = join(ctx.asset.dir, 'kind-request.json')
    const defaults = itemDefaults(request.defaults, item)
    await writeJsonAtomic(path, { ...request, defaults, settings: { kind: 'item', item } })
    try {
      await commit()
    } catch (error) {
      await writeJsonAtomic(path, request)
      throw error
    }
  })
  return viewStage(ctx)
}

/** The caller holds the asset graph lock. `again` allows confirming the same design again when the drawing handed to the next stage changes. */
export async function confirmPixelStageInLock(ctx: StageContext, seenHash: string, note?: ConfirmNote | null, again = false, kindPixelization?: KindPixelizationPin) {
  const draft = await readDraft(ctx)
  if (!draft || draft.origin?.pending || documentHash(draft.document) !== seenHash) {
    throw new Error('확정하려던 사이 작업본이 바뀌었습니다. 바뀐 작업본을 보고 다시 확정해 주세요.')
  }
  if (await confirmsWithPose(ctx.asset, ctx.id, draft.origin)) throw new Error(POSE_TASK_CONFIRM_WHY)
  const view = await viewStage(ctx)
  if (view.confirmWhy && !(again && view.confirmWhy === ALREADY_CONFIRMED)) throw new Error(view.confirmWhy)
  const checked = confirmNote(view, note)
  // M19: the keys the view above actually left out (judged under the graph lock).
  const off = (view.checksOff ?? []).map(({ key }) => key)
  const version = await store(ctx).commitVersion('human', undefined, seenHash, (current) => {
    if (hashJson(current) !== hashJson(draft)) throw new Error('작업본의 시작 판이나 편집 기록이 바뀌었습니다.')
  }, view.design?.candidates.at(-1)?.number, checked, undefined, off, kindPixelization)
  if (ctx.id === ITEM_FINISH_STAGE) await alignPoseGrips(ctx.asset, version)
  // M10f: each drawn direction of a character with a 모형 gets its 08 부위 stage (kept once made: its versions stay).
  if (ctx.id === DIRECTIONS_STAGE && ctx.asset.meta.mannequin && ctx.asset.meta.partRig && draft.document.directions) {
    const drawn = Object.keys(draft.document.directions.drawn) as Direction[]
    ctx.asset.meta.directionParts = [...new Set([...(ctx.asset.meta.directionParts ?? []), ...drawn])]
    await saveAssetMeta(ctx.asset)
  }
  if (ctx.id !== MANNEQUIN_STAGE) return
  // W132: a 모형 confirmed alone is a fitted one; 관절 and 부위 made later start from this version.
  const { origin } = draft
  if (origin?.pose) await store(ctx).withLock(() => store(ctx).alignOriginInLock(draft, {
    ...origin, startedFrom: versionRef(ctx.asset, version), pose: { ...origin.pose!, initialModel: null }
  }))
  await saveConfirmedModelSettings(ctx.asset, draft.document)
}

/** Only the editable pose draft follows a newly confirmed grip. Keep the four changes and their input pin in one undo step. */
async function alignPoseGrips(asset: AssetHandle, icon: PixelVersion): Promise<void> {
  const { finish } = icon.document
  if (finish?.kind !== 'item' || !finish.grip) return
  const stage = new StageStore<PixelDocument>(asset, ITEM_POSES_STAGE)
  if (!await stage.hasDraft()) return
  const draft = await stage.readDraft()
  const { document, origin } = draft
  const input = origin?.inputs.find(ref => ref.stageId === ITEM_FINISH_STAGE)
  if (!origin || origin.pending || !input || document.finish?.kind !== 'poses') return
  const old = (await readPinned(asset, input)).document
  if (old.finish?.kind !== 'item' || !old.finish.grip || hashJson(old.finish.grip) === hashJson(finish.grip)) return
  if (documentHash({ ...old, finish }) !== icon.documentHash) return
  const tip = itemTip(decodePng(await framePng(asset, icon.document)), finish.grip)
  const length = Math.hypot(tip.x - finish.grip.x, tip.y - finish.grip.y)
  const poses = { ...document.finish.poses }
  for (const pose of WEAPON_POSES) {
    const cell = poses[pose]
    const image = decodePng(await framePng(asset, document, cell.frameId))
    poses[pose] = { ...cell, grip: shiftedGrip(image, cell, WEAPON_POSE_ANGLES[pose], length) }
  }
  const ref = versionRef(asset, icon)
  const next = { ...origin, inputs: [ref], startedFrom: ref }
  if (hashJson(poses) === hashJson(document.finish.poses)) {
    return stage.withLock(() => stage.alignOriginInLock(draft, next))
  }
  await stage.saveEdit({ author: 'human', reason: '마무리 값 옮김', baseHash: documentHash(document),
    changes: [finishEdit(document, { kind: 'poses', poses })], origin: next })
}

export async function saveConfirmedModelSettings(asset: AssetHandle, document: PixelDocument): Promise<void> {
  // M10f: the height angle of a confirmed 모형 that draws directions becomes the game's default for the next one.
  const gameId = asset.meta.profile?.gameId
  const model = asset.meta.directionSet && gameId ? mannequinLayer(document) : null
  if (model && gameId) await saveCharacterElevation(asset.lib, gameId, model.layer.mannequin.view.elevation)
  // M11f: a custom character names the plan of its confirmed 모형 (「새 판 받기」 and the character's own copy move the
  // draft only, so undoing them before confirming leaves the character where it was). M12d (리뷰 중간 1): so does a
  // 두발 or 네발 whose 모형 is on a plan of its own (「확정하고 캐릭터에 쓰기」 moves the draft only too).
  const ownFit = mannequinLayer(document)?.layer.mannequin
  const confirmed = ownFit && (asset.meta.bodyPlan || !isBuiltInBodyPlan(ownFit.template)) ? ownFit : null
  if (confirmed && (confirmed.template !== asset.meta.bodyPlan?.id || confirmed.templateVersion !== asset.meta.bodyPlan.version)) {
    asset.meta.bodyPlan = { id: confirmed.template, version: confirmed.templateVersion }
    await saveAssetMeta(asset)
  }
}

export async function withOldTouch(ctx: StageContext, document: PixelDocument, old?: PixelDocument): Promise<PixelDocument> {
  if (ctx.id !== TOUCH || !old) return document
  // W95 (w95-box-wall.md 3절): a box wall's 손질 starts clean on the new synthesis; the old edits are the old material's colours.
  const tile = (await readTileRequest(ctx.asset))?.settings
  if (tile?.kind === 'door' || (tile?.kind === 'wall' && isBoxWall(tile.wall))) return document
  const image = await ctx.asset.blobs.put(encodePng(await body(ctx.asset, old)), 'png')
  return { ...document, layers: [reference(`old-${randomUUID()}`, '이전 손질본', image), ...document.layers] }
}

export async function chooseUpstream(target: StageTarget, inputStageId: string, choice: UpstreamChoice, pick?: PictureSetPick, seenTouch?: string): Promise<StageView> {
  const owned = await ownMethodStage(target)
  if (owned) {
    const { asset, def } = owned
    await graphLock(asset, () => chooseMethodUpstream(asset, def, inputStageId, choice))
    return viewMethodStage(asset, def)
  }
  const ctx = await stageContext(target)
  await graphLock(ctx.asset, async () => {
    await refuseHeld(ctx.asset.dir, 'edit')
    const draft = await readDraft(ctx)
    const version = await store(ctx).latestVersion()
    if (seenTouch !== undefined && (ctx.id !== TOUCH || hashJson(draft) !== seenTouch)) {
      throw new Error('손질 그림이 바뀌었습니다. 타일셋까지 다시 만들기를 눌러 다시 확인해 주세요.')
    }
    if (choice !== 'keep' && choice !== 'restart') throw new Error('앞 판을 쓰는 방법을 골라 주세요')
    const origin: DraftOrigin = draft?.origin ?? { inputs: version?.inputs ?? (ctx.id === DESIGN ? await initialDesignInputs(ctx) : []), startedFrom: null }
    if (ctx.id === DESIGN) {
      const initial = await initialDesignInputs(ctx)
      const used = initial.map((pin) => origin.inputs.find((input) => inputKey(input) === inputKey(pin)) ?? pin)
      const change = (await upstreamChanges(ctx, { inputs: used })).find(({ key }) => key === inputStageId)
      if (!change || !isAssetInputRef(change.latest)) throw new Error('고를 수 있는 새 입력 판이 없습니다')
      const latest = change.latest
      const previous = (await designChoices(ctx)).filter((decision) => inputKey(decision.latest) !== inputStageId)
      if (choice === 'restart' && latest.slot === 'design') {
        const { output } = await readAssetOutput(ctx.asset.lib.root, latest)
        const selection = pick ?? (isAssetInputRef(change.used) ? change.used.pick : undefined)
        if (output.shape !== 'picture-set' || !selection) throw new Error('디자인 입력의 방향과 컷을 다시 골라 주세요')
        latest.pick = pickPictureSet(output.set, selection)
        const inputs = used.map((input) => inputKey(input) === inputStageId ? latest :
          previous.find((item) => item.choice === 'restart' && inputKey(item.latest) === inputKey(input))?.latest ?? input)
        await seedDesign(ctx, latest, inputs)
      }
      if (choice === 'restart' && (latest.slot === 'upper' || latest.slot === 'lower')) {
        // M54: a new material version joins again; the old joined 시안 stays in the row.
        const inputs = used.map((input) => inputKey(input) === inputStageId ? latest :
          previous.find((item) => item.choice === 'restart' && inputKey(item.latest) === inputKey(input))?.latest ?? input)
        await seedComposed(ctx, inputs)
      }
      if (choice === 'restart' && (latest.slot === BOX_WALL_MATERIAL_SLOT || latest.slot === DOOR_WALL_SLOT)) {
        // W95 5-4: the new material version is seeded again; the old 시안 stays in the row. W96: a 문틀 벌's new wall set
        // version too: the leaf is seeded again with the new wall pinned beside it, so 02 composes on the new wall.
        const inputs = used.map((input) => inputKey(input) === inputStageId ? latest :
          previous.find((item) => item.choice === 'restart' && inputKey(item.latest) === inputKey(input))?.latest ?? input)
        if (!await seedWallMaterial(ctx, inputs) && latest.slot === DOOR_WALL_SLOT) {
          const selected = draft?.origin?.candidateId ?? version?.candidateId
          const leaf = selected && (await readCandidates(ctx.asset)).find(({ id }) => id === selected)
          if (leaf) {
            const bytes = await ctx.asset.blobs.get({ hash: leaf.blob, ext: 'png' })
            await appendCandidates(ctx, [{ bytes, tool: leaf.tool, fromCandidate: leaf.id, note: leaf.note, inputs, styleSnapshotId: leaf.styleSnapshotId }])
            const candidate = (await readCandidates(ctx.asset)).at(-1)!
            await pickInLock(ctx, candidate)
          }
        }
      }
      await writeJsonAtomic(designChoicesPath(ctx), [...previous, { choice, latest }])
      return
    }
    const selected = await selectedRestartInput(ctx, draft?.origin, await newestInputs(ctx))
    const compared = choice === 'restart' || selected ? { ...origin, kept: [] } : origin
    const change = (await upstreamChanges(ctx, compared)).find(({ key }) => key === inputStageId)
    if (!change) throw new Error('고를 수 있는 새 앞 판이 없습니다')
    if (ctx.id === PROP_STATES_STAGE) {
      const states = draft?.document ?? version?.document
      if (!states) throw new Error('이어서 쓸 상태 그림이 없습니다')
      const document = await statesOnNewProp(ctx.asset, states, change.used, change.latest, choice)
      await store(ctx).replaceDraft(document, 'human', { inputs: [change.latest], startedFrom: change.latest }, draft)
      return
    }
    if (choice === 'keep') {
      // W60l: keeping the 모형 of 관절 keeps the 손질 it was fitted to too (touchCoveredByModel no longer asks it).
      const touch = ctx.id === JOINTS && inputStageId === MANNEQUIN_STAGE && await touchCoveredByModel(ctx, origin.inputs, await newestInputs(ctx))
        ? (await newestInputs(ctx)).find(({ stageId }) => stageId === TOUCH) : undefined
      const kept = [...(origin.kept ?? []).filter(({ stageId }) => stageId !== inputStageId && (!touch || stageId !== TOUCH)), change.latest, ...touch ? [touch] : []]
      if (draft) await store(ctx).updateOrigin(draft.origin, { ...origin, kept })
      else if (version) await store(ctx).createDraft(version.document, 'human', {
        ...origin, kept, startedFrom: versionRef(ctx.asset, version), candidateId: version.candidateId, runId: version.runId
      })
      if (selected) await rm(nextInputPath(ctx), { force: true })
      return
    }
    if (ctx.id === PIXEL || ctx.id === CLEAN || ctx.id === JOINTS || ctx.id === PARTS || ctx.id === DIRECTIONS_STAGE || isDirectionParts(ctx.id)) {
      await writeJsonAtomic(nextInputPath(ctx), { originHash: hashJson(draft?.origin ?? null), input: change.latest })
      return
    }
    const inputs = origin.inputs.map((input) => input.stageId === inputStageId ? change.latest : input)
    const old = draft?.document ?? version?.document
    let doc = await withOldTouch(ctx, await inputDraft(ctx, inputs), old)
    // 모형: the fitted model goes on with the new 04; 04에 맞추기 refits it when the picture moved.
    const oldModel = old && mannequinLayer(old)
    const newModel = mannequinLayer(doc)
    if (oldModel && newModel) doc = { ...doc, layers: doc.layers.map((layer, i) => i === newModel.index ? { ...newModel.layer, mannequin: structuredClone(oldModel.layer.mannequin) } : layer) }
    // 흠 14: the finishing values (기준점, 반복, 잡는 점, 영역) go on with the new input when they still fit it.
    // W61c: on a prop whose 손질 canvas changed since, they move with the picture first.
    const panel = ctx.def.kindPanel
    const shift = old?.finish?.kind === 'prop' && ctx.id === PROP_FINISH_STAGE ? propCanvasShift(await readKindRequest(ctx.asset), origin.inputs, inputs) : null
    const carried = shift && old?.finish?.kind === 'prop' ? shiftedPropFinish(old.finish, shift, doc) : old?.finish
    if (panel && !doc.finish && carried && finishProblem(doc, carried, panel) === null) doc = { ...doc, finish: structuredClone(carried) }
    // M37 3-3: a new 04 base keeps the layers made on the old one.
    if (ctx.id === PROP_LAYERS_STAGE && old?.layered) doc = { ...doc, layered: structuredClone(old.layered) }
    await store(ctx).replaceDraft(doc, 'human', { inputs, startedFrom: change.latest }, draft)
  })
  return viewStage(ctx)
}

/**
 * W66 U14 「정리 없이 넘기기」: the newest confirmed 픽셀 판 becomes the 정리 판 as it is, so 손질 starts from the
 * picture the person saw at 픽셀. The old 정리 draft stays in attempts; a run result waiting is refused (버리기 first).
 */
export async function skipClean(target: StageTarget): Promise<StageView> {
  if (target.stageId !== CLEAN) throw new Error('정리 단계에서만 정리 없이 넘길 수 있습니다')
  const ctx = await stageContext(target)
  const seen = await graphLock(ctx.asset, async () => {
    await refuseHeld(ctx.asset.dir, 'edit')
    const pixel = await new StageStore<PixelDocument>(ctx.asset, PIXEL).latestVersion()
    if (!pixel) throw new Error('픽셀을 먼저 확정해 주세요')
    const draft = await readDraft(ctx)
    if (draft?.origin?.pending) throw new Error('정리 실행 결과를 받아들이거나 버린 뒤 넘겨 주세요')
    const ref = versionRef(ctx.asset, pixel)
    // W66 리뷰 4: the 정리 판 is judged by the 픽셀 script's checks of the same picture, so 손질 keeps its blocking
    // checks (투명 여백 …) and 다시 검사 even when no 정리 run was taken in.
    const checked = await readStageArtifacts(new StageStore<PixelDocument>(ctx.asset, PIXEL), pixel.documentHash)
    if (!checked) throw new Error('픽셀 판의 검사 결과가 없어 넘길 수 없습니다. 정리를 실행해 주세요')
    await saveStageArtifacts(ctx, pixel.document, checked)
    // W66 리뷰 5: a 정리 판 already made from this 픽셀 판 stays; skipping again only puts it back as the draft.
    const last = await store(ctx).latestVersion()
    const already = last?.documentHash === pixel.documentHash && hashJson(last.inputs) === hashJson([ref])
    const origin: DraftOrigin = { inputs: [ref], startedFrom: ref }
    if (draft && documentHash(draft.document) === pixel.documentHash && hashJson(draft.origin?.inputs ?? []) === hashJson(origin.inputs) && !draft.origin?.runId) {
      return { hash: pixel.documentHash, already }
    }
    const next = draft ? await store(ctx).replaceDraft(pixel.document, 'human', origin, draft) : await store(ctx).createDraft(pixel.document, 'human', origin)
    return { hash: documentHash(next.document), already }
  })
  return seen.already ? viewStage(ctx) : confirmStage(target, seen.hash)
}

export async function stopHoldingItem(target: StageTarget, draftHash: string): Promise<StageView> {
  const ctx = await stageContext(target)
  if (ctx.id !== ITEM_FINISH_STAGE) throw new Error('아이템 마무리에서 손 설정을 바꿔 주세요.')
  await graphLock(ctx.asset, async () => {
    const draft = await readDraft(ctx)
    if (!draft || documentHash(draft.document) !== draftHash) throw new Error('작업본이 바뀌었습니다. 다시 열어 주세요.')
    const { finish } = draft.document
    if ((finish?.kind === 'item' && finish.grip) || await store(ctx).latestVersion()) {
      throw new Error('잡는 점을 정하거나 첫 판을 확정하기 전에만 끌 수 있습니다.')
    }
    const request = await readKindRequest(ctx.asset)
    if (request?.settings.kind !== 'item') throw new Error('아이템 설정을 찾지 못했습니다.')
    const item = { ...request.settings.item, held: false, madeFor: null }
    await writeJsonAtomic(join(ctx.asset.dir, 'kind-request.json'), {
      ...request, defaults: itemDefaults(request.defaults, item), settings: { kind: 'item', item }
    })
  })
  return openStage(target)
}

/**
 * M6a (2-3): the finishing values moved on the stage screen, as one undoable value edit on `['finish']`. `draftHash`
 * is the draft the person moved them on; a draft changed since is refused under the stage lock.
 */
export async function setFinish(target: StageTarget, finish: KindFinish, draftHash: string): Promise<StageView> {
  const ctx = await stageContext(target)
  if (!ctx.def.kindPanel) throw new Error('이 단계에는 마무리 값이 없습니다')
  const draft = await readDraft(ctx)
  if (!draft) throw new Error('마무리 값을 넣을 작업본이 없습니다. 먼저 단계를 실행해 주세요')
  if (documentHash(draft.document) !== draftHash) throw new Error('화면을 연 뒤 작업본이 바뀌었습니다. 다시 열어 주세요')
  if (isTileKindStage(ctx.id) && (finish.kind !== 'tileset' || draft.document.finish?.kind !== 'tileset' ||
    hashJson({ ...finish, weights: null }) !== hashJson({ ...draft.document.finish, weights: null }))) {
    throw new Error('여기서는 타일의 변형 비율만 저장할 수 있습니다.')
  }
  const problem = finishProblem(draft.document, finish, ctx.def.kindPanel)
  if (problem) throw new Error(problem)
  await store(ctx).saveEdit({ author: 'human', reason: '마무리 값 옮김', baseHash: draftHash, changes: [finishEdit(draft.document, finish)] })
  return viewStage(ctx)
}

/**
 * M37 (m37-layers.md 3-5): every change on the layer editor, as one undoable value edit on `['layered']`. `seenHash` is
 * the draft the person changed; a draft changed since is refused under the stage lock. `reason` is the edit's line
 * (「물보라 속도 1 → 1.5배」). `palette`: the draft's palette after this edit, when the layer pictures brought new colours
 * (레이어 그림 직접 그리기).
 */
export async function setLayered(target: StageTarget, seenHash: string, next: LayeredDoc, reason: string, palette?: string[], guard?: () => Promise<void>): Promise<StageView> {
  const ctx = await stageContext(target)
  if (ctx.id !== PROP_LAYERS_STAGE) throw new Error('레이어 편집 단계에서만 레이어를 고칠 수 있습니다.')
  const draft = await readDraft(ctx)
  if (!draft?.document.layered) throw new Error('레이어를 고칠 작업본이 없습니다. 단계를 다시 열어 주세요.')
  if (documentHash(draft.document) !== seenHash) throw new Error('화면을 연 뒤 작업본이 바뀌었습니다. 다시 열어 주세요.')
  const request = await readKindRequest(ctx.asset)
  const parsed = parseLayered(next)
  if (hashJson(parsed.canvas) !== hashJson(draft.document.layered.canvas)) throw new Error('레이어 문서의 캔버스 크기는 바꿀 수 없습니다.')
  const problems = request?.settings.kind === 'effect'
    ? layeredProblems(parsed, { kind: 'effect' })
    : layeredProblems(parsed, { exitFrame: request?.settings.kind === 'prop' && request.settings.prop.exitFrame })
  if (problems.length) throw new Error(problems[0])
  for (const blob of layerBlobs(parsed)) {
    if (!(await ctx.asset.blobs.has(blob))) throw new Error('레이어 그림 파일을 찾지 못했습니다. 그림을 다시 넣어 주세요.')
  }
  const changes: EditChange[] = [{ type: 'value', path: ['layered'], before: json(draft.document.layered), after: json(parsed) }]
  if (palette) changes.push({ type: 'value', path: ['palette'], before: [...draft.document.palette], after: [...palette] })
  await store(ctx).saveEdit({ author: 'human', reason: reason.trim() || '레이어 고침', baseHash: seenHash, changes, guard })
  return viewStage(ctx)
}

const json = (doc: LayeredDoc): JsonValue => doc as unknown as JsonValue // LayeredDoc is plain JSON data.

/**
 * M6a (2-3): 「되돌리기」 on the stage screen. Takes back the draft's newest edit when it changed only the finishing
 * values (the person's or an accepted run's), so a 05 stage, which has no editor, can go back to the values before.
 */
export async function undoFinish(target: StageTarget, draftHash: string): Promise<StageView> {
  const ctx = await stageContext(target)
  if (!ctx.def.kindPanel) throw new Error('이 단계에는 마무리 값이 없습니다')
  const draft = await readDraft(ctx)
  if (!draft) throw new Error('되돌릴 작업본이 없습니다')
  if (documentHash(draft.document) !== draftHash) throw new Error('화면을 연 뒤 작업본이 바뀌었습니다. 다시 열어 주세요')
  const steps = await finishUndoSteps(ctx, draft)
  if (!steps) throw new Error('가장 최근 편집이 마무리 값 편집이 아니라 여기서 되돌리지 않았습니다')
  let baseHash = draftHash
  for (const bundle of steps) {
    const undone = await store(ctx).undoEdit({ id: bundle.id, author: bundle.author, baseHash })
    if (!undone) throw new Error('되돌릴 편집을 찾지 못했습니다. 다시 열어 주세요')
    baseHash = documentHash(undone.document)
  }
  return viewStage(ctx)
}


/** M19: stage ids the asset's checks may show on (its graph, and motions for a character). */
async function checkStageIds(asset: AssetHandle): Promise<string[]> {
  const ids = (await stageGraph(asset)).stages.map(({ id }) => id)
  return asset.meta.kind === 'character' ? [...ids, 'motion:*'] : ids
}

/** M19: the asset's check settings for the settings list. */
export async function assetCheckSettings(target: Pick<StageTarget, 'root' | 'assetId'>): Promise<CheckSettingsView> {
  const asset = await stageAsset(target)
  const listed = checkSettingsView(await readCheckSettings(asset), await checkStageIds(asset), await readLibraryCheckDefaults(asset.lib.root), undefined, asset.meta.kind)
  // W75: a body made of parts finds 「부위 구분」 here under the name its checks show.
  const body = asset.meta.kind === 'character' ? stageBody(asset.meta) : null
  // W75 size: a body measured by its length (물개) is checked by its length, so 「캐릭터 키」 is 「몸길이」 here too.
  const byLength = asset.meta.kind === 'character' && (await readCharacterSpec(asset).catch(() => null))?.defaults.bodySize?.measure === 'length'
  const named = (row: { key: string; label: string }): string => byLength && row.key === 'height' ? '몸길이' : limbWords(row.label, body)
  const view = { ...listed, groups: listed.groups.map((group) => ({ ...group, rows: group.rows.map((row) => ({ ...row, label: named(row) })) })),
    locked: listed.locked.map((row) => ({ ...row, label: named(row) })) }
  if (!view.off.includes('padding') || !asset.meta.finish?.outline) return view
  // M19d: the send outline draws inside the canvas only, so a picture touching the edge loses it on that side.
  return { ...view, groups: view.groups.map((group) => ({ ...group, rows: group.rows.map((row) => row.key === 'padding' ? { ...row, note: PADDING_OUTLINE_NOTE } : row) })) }
}

const PADDING_OUTLINE_NOTE = '캔버스 끝에 붙은 쪽은 보낼 때 외곽선이 빠집니다'

/** M19: replaces the asset's keys turned off. Under the graph lock, so a confirm judges and records one setting. */
export async function setAssetCheckSettings(target: Pick<StageTarget, 'root' | 'assetId'>, off: string[]): Promise<CheckSettingsView> {
  const first = await stageAsset(target)
  await graphLock(first, async () => {
    const asset = await stageAsset(target)
    await refuseHeld(asset.dir, 'edit')
    await writeCheckSettings(asset, off)
  })
  return assetCheckSettings(target)
}
