import { effectCutMark, effectCutMarks } from '../core/kinds/effectBetween'
import { readFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { openAsset, type AssetHandle } from '../core/asset'
import { applyValueChange, isValueChange, type EditChange, type Author } from '../core/edits'
import { guideChanges } from '../core/methods/pixel/guideEdits'
import { exists, readJson } from '../core/fsx'
import { openLibrary, withLibraryScope } from '../core/library'
import type { MethodContext } from '../core/method'
import type { CellsChange } from '../core/methods/pixel/cells'
import { addLayer, addPaletteColor, addReferenceLayer, deleteReferenceLayer, editPaletteColor, moveLayer, referenceDeleteWhy, renameLayer, setLayerVisible } from '../core/methods/pixel/docChanges'
import { isLegacyGroundShadow, type Cel, type Layer, type PixelDocument, type RigPartLayer } from '../core/methods/pixel/document'
import { placeDither } from '../core/methods/pixel/ditherMarks'
import { skeletonFromModel } from '../core/methods/pixel/mannequinRig'
import { directionPartsInputs } from '../core/stages/directionParts'
import { mannequinLayer } from '../core/methods/pixel/mannequin'
import { setRamp } from '../core/methods/pixel/docChanges'
import { cellsToLayer, deleteLayer, deleteLayerWhy, duplicateLayer, isDrawnLayer, mergeLayers, mergeWhy, setLayerLocked } from '../core/methods/pixel/layerChanges'
import { LAYERS_STAGE, nextTouchWords } from '../shared/characterLayers'
import { stageContext } from '../core/stages/character'
import { confirmLayers, layersView } from '../core/stages/layerConfirm'
import { insertPart, readPart, savePart } from '../core/partDrawer'
import { editCuts } from '../core/methods/pixel/cutEdits'
import { groupDown, groupDownWhy, leaveGroup, leaveGroupWhy, moveGroup, moveLayerPastGroup, renameGroup, setGroup, ungroup } from '../core/methods/pixel/groupChanges'
import { findShape } from '../core/methods/pixel/tools'
import { recutPartFence, assertAppliedRigGuides, rigGuideHash, setupGuideState, cutNumbers, cutsUsingShape, deleteShape, duplicateShape, findRigLayer, moveCells, paintShape, plannedPlacements, rebuildCuts, reorderParts, resetFrameOrder, rigLayerAt, setJoints, setPartOrder, setPartJoinedPoint, setPartPoint, shapeDeleteBlocker } from '../core/methods/pixel/rigChanges'
import { rigSlotIds } from '../core/methods/pixel/rigFolderIo'
import { rigDrawOrder } from '../core/methods/pixel/render'
import { solveSkeleton } from '../core/methods/pixel/rigSolve'
import { armHands, weaponBoneOf } from '../core/methods/pixel/weaponBone'
import { rigStageKind, type RigBuilder } from '../core/ai/rigTools'
import { motionReferenceImage, readMotion, settingsPath, type MotionSettings } from '../core/stages/motions'
import { plannedGroundY } from '../core/stages/plannedMotion'
import { celHash, cutStatus, DRAWN_FILE, DRAWN_LAYER_ID, drawnLayer, ensureDrawnFile, isDrawn, modelPictures, poseHash, readDrawn, type DrawnCut, type DrawnRecord } from '../core/stages/drawnCuts'
import { heldStill } from '../core/stages/motionRuns'
import { refuseHeld } from '../core/migrationHold'
import { hashJson } from '../core/hash'
import type { JsonValue } from '../shared/json'
import { finishedKindPicture, pixelDocument, pngUrl, preview } from '../core/stages/pictures'
import { ITEM_ANIMATION_CUTS_WHY, ITEM_ANIMATION_SOURCE_WHY, itemAnimationInput, matchesItemAnimationInput } from '../core/kinds/itemAnimation'
import { onSamePicture, openPropAnimation, PROP_ANIMATION_CUTS_WHY, PROP_ANIMATION_MOVED, PROP_ANIMATION_STALE, propAnimationTooWide } from '../core/kinds/propAnimation'
import { graphLock, readPinned, versionRef } from '../core/stages/state'
import { bodyBaseDirection, JOINTS } from '../core/stages/character'
import { readRecordedInput, traceInputs } from '../core/stages/characterTasks'
import { stageGraph } from '../core/stages/kinds'
import { activePoseInputs, resolvePoseRigInputs } from '../core/stages/taskInputs'
import { addRigWeaponChanges } from '../core/stages/rigWeapon'
import { assetBodyPlan, bodyPlan, bodyPlanFor } from '../shared/bodyPlan'
import { bodyPartNames, stageBody } from '../shared/bodyWords'
import { MANNEQUIN_STAGE, type MannequinFit } from '../shared/mannequin'
import { guideChoices, type GuideContext, type PartGuideEdit } from '../shared/partGuides'
import { partsStageDirection, RIG_STAGE_LABELS, type RigPose } from '../shared/rig'
import { jointLabel, partLabel } from '../core/methods/pixel/rigNames'
import { addFrame, addTag, appendReturnCuts, changedCuts, cutIndex, cutShapesChanged, deleteFrame, deleteTag, duplicateFrame, editTag, moveFrame, restoreCut, setFrameDuration, setFrameDurations, tagsOf, translateFrame } from '../core/methods/pixel/frameChanges'
import { resize } from '../core/methods/paint/runPixels'
import { celOverdraw } from '../core/methods/pixel/celOverdraw'
import { drawOrder, gridFromRgba, layerGrid } from '../core/methods/pixel/grid'
import { readPolish } from '../core/stages/motionPolishState'
import { PREVIEW_KINDS, renderFrame } from '../core/methods/pixel/render'
import { decodePng, encodePng } from '../core/png'
import { josa } from '../shared/korean'
import { EFFECT_FRAMES_STAGE, isItemAnimationStage, itemAnimationStage, ITEM_FINISH_STAGE, ITEM_POSES_STAGE, KIND_STAGE_LABELS, PROP_ANIMATION_MAX_SHEET, PROP_ANIMATION_STAGE, PROP_FINISH_STAGE, PROP_STATES_STAGE } from '../shared/kinds'
import { CellsChangedError, CommitRefusedError, EditRefusedError, StaleStageDraftError } from '../core/draftErrors'
import { documentHash, StageStore, type DraftOrigin, type InputRef, type PoseDraftInputs, type VersionFile } from '../core/stage'
import type { EditorAction, EditorDrawn, EditorFrame, EditorGuideAction, EditorHistoryRow, EditorInputRecord, EditorLayer, EditorRig, EditorRigPart, EditorTag, EditorTurnImage, EditorVersion, EditorView } from '../shared/editor'
import type { RunView } from '../shared/runs'
import { LAYER_PAINT_LAYER, LAYER_PAINT_MIN_MS, LAYER_PAINT_MIN_MS_WHY, MASK_PALETTE_WHY, TILE_MOTION_PAINT, parseLayerPaintStage } from '../shared/layered/paint'
import { watchFolder } from './watchFolder'

const DEFAULT_STAGE = '04-touch'
const STAGE_LABELS: Record<string, string> = { '04-touch': '손질', ...RIG_STAGE_LABELS }
const MOTION_STAGE = /^motion-/
const canRestoreVersion = (stageId: string): boolean => ['motion', 'joints', 'parts'].includes(rigStageKind(stageId))

function stageLabel(stageId: string): string {
  if (isItemAnimationStage(stageId)) return '배치 애니메이션'
  if (stageId === PROP_ANIMATION_STAGE) return '성공 연출'
  return STAGE_LABELS[stageId] ?? KIND_STAGE_LABELS[stageId] ?? (MOTION_STAGE.test(stageId) ? '동작' : stageId)
}

/** The edit to save and what the editor should select once saved. */
interface Built {
  changes: EditChange[]
  reason?: string
  select?: string
  /** EditBundle.builds: the edit builds cuts (이 자세로 다시 짓기, 남은 컷 모두 다시 짓기). */
  builds?: true
  addedLayerId?: string
  /** `saveEdit` `joins`. */
  joins?: string
  /** Stage files saved with the edit (W71: a drawn motion's `drawn.json`), as `saveEdit` takes them. */
  linked?: { name: string; after: JsonValue }[]
}
/** W70b 리뷰 1: an edit built this cut when it changed the cut (its cels, placements or time) or added it. */
const builtCut = (frameId: string) => (before: PixelDocument, after: PixelDocument): boolean => {
  const cuts = changedCuts(before, after)
  return cuts.changed.includes(frameId) || cuts.added.includes(frameId)
}

/** W70b 리뷰 3: why 이 컷 되돌리기 is off when only the cut's shapes differ (a shape is not restored with a cut). */
function shapesWhy(doc: PixelDocument, source: PixelDocument, frameId: string): string | null {
  const shapes = cutShapesChanged(doc, source, frameId)
  if (shapes.length === 0) return null
  // 리뷰2 8: by part names only; a shape's own name (base, p090_0) is internal.
  const names = [...new Set(shapes.map((s) => s.part))].join(', ')
  return shapes.some((s) => s.shared)
    ? `이 컷이 다른 컷과 함께 쓰는 ${names} 모양이 바뀌었습니다. 모양은 컷 되돌리기로 돌아가지 않으니 ⌘Z나 편집 기록으로 되돌립니다`
    : `이 컷의 ${names} 모양이 바뀌었습니다. 모양은 컷 되돌리기로 돌아가지 않으니 ⌘Z나 편집 기록으로 되돌립니다`
}

const KIND_LABELS: Record<Layer['kind'], string> = { pixel: '그림', fx: '이펙트', reference: '밑바탕', 'rig-part': '부위' }
const HISTORY_ROWS = 200
const STALE = '그사이 작업본이 바뀌었습니다'

/** Edits refused because someone else changed the same cells first, or a confirm whose draft changed meanwhile. */
export class ConflictError extends Error {}

function whoLabel(author: Author): string {
  if (author === 'human') return '사람'
  if (author.startsWith('run:')) return `실행 ${author.slice(4, 12)}`
  return `도구 · ${author.slice(5)}`
}

async function layerDisplayName(assetDir: string, layer: Layer): Promise<string> {
  if (layer.kind !== 'reference' || layer.source !== 'user') return layer.name
  const runId = /^밑바탕 · .+ · 실행 ([0-9]{14}-[a-f0-9]{8})$/.exec(layer.name)?.[1]
  if (!runId) return layer.name
  const record = await readJson(join(assetDir, 'runs', runId, 'run.json')).catch(() => null) as { view?: Pick<RunView, 'number'> } | null
  const number = record?.view?.number
  return typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? `AI 결과 · 실행 ${number}` : 'AI 결과'
}

const APP_LAYER_WHY = '앱이 이 동작을 만들 때 쓰는 레이어라 못 지움'
const visibleLayers = (doc: PixelDocument): string[] => doc.layers.filter((layer) => isDrawnLayer(layer) && layer.visible).map(({ id }) => id)

const groupLayers = (doc: PixelDocument, groupId: string): string[] => doc.layers.filter((layer) => layer.groupId === groupId).map(({ id }) => id)

function lockedWhy(layer: Layer, rigOn: boolean): string | null {
  if (layer.kind === 'reference') return '따라 칠할 때 쓰는 밑바탕 레이어입니다'
  if (layer.kind === 'rig-part' && !rigOn) return '부위로 움직이는 캐릭터가 아니라 부위 레이어를 고치지 않습니다'
  if (layer.locked) return '레이어 잠김 · 잠금 풀기 먼저'
  return null
}

/** 받침 of the word's last syllable, or null when it is not Hangul (an id like `torso.base`). */
function lastBatchim(word: string): number | null {
  const code = word.charCodeAt(word.length - 1) - 0xac00
  return code >= 0 && code < 11172 ? code % 28 : null
}
/** 을/를 after a word. */
const eul = (word: string): string => `${word}${lastBatchim(word) ? '을' : '를'}`
/** 으로/로 after a word (ㄹ받침도 로). */
const euro = (word: string): string => {
  const b = lastBatchim(word)
  return `${word}${b && b !== 8 ? '으로' : '로'}`
}

/** The degrees 「±15° 돌려 보기」 turns the chosen part's joint by, on top of the cut's pose. */
export const TURN_DEGREES = [-15, 0, 15]
const TURN_OFF = '돌려 보기(Python)가 이 창에 아직 연결되지 않았습니다'

/**
 * M5: draws the whole figure with `bone` turned by each of `degrees` on top of `rot` (python/rig.py `turn` mode).
 * Answers one canvas-sized 1x PNG per degree, in order. Writes nothing to the library.
 * `pose` is the shown cut's whole pose in rig motion (null in 06: the setup pose); the bone turns from there.
 */
export type RigTurner = (req: { document: PixelDocument; layerId: string; bone: string; degrees: number[]; pose: RigPose | null }) => Promise<Uint8Array[]>

/** 07: `기준 e · n(컷 2) · w는 e를 뒤집음` from `document.directions` (direction pictures are pixel cuts), or null. */
function directionsText(doc: PixelDocument): string | null {
  const dirs = doc.directions
  if (!dirs) return null
  const drawn = Object.entries(dirs.drawn).map(([d, cut]) => `${d}(컷 ${cut ? cutIndex(doc, cut) + 1 : '?'})`)
  const flipped = Object.entries(dirs.flip).map(([d, to]) => `${d}는 ${to}를 뒤집음`)
  return [`기준 ${dirs.base}`, ...drawn, ...flipped].join(' · ')
}

/** The rig motion plan (공중, 전환, 손) is kept by cut order, so a cut added or moved here would take another cut's plan. */
const RIG_STRUCTURE_WHY = '컷 수와 순서를 바꾸려면 「새 동작 만들기」에서 원본을 골라 동작 메뉴의 「동작 편집기에서 열기」를 누르세요.'
/** W99 k4: an AI-planned motion's cuts are the plan's cuts (by id), so they are added, deleted and moved in the plan. */
const PLAN_STRUCTURE_WHY = '계획한 동작의 컷 수와 순서는 작업 화면 컷 줄의 「컷 추가」 「컷 삭제」 ◀ ▶로 바꿉니다.'
/** M6a: 06 자세 holds one cut per pose (m6a-kinds.md 2-1). */
const STATE_CUTS_WHY = '상태마다 한 컷이라 여기서 컷을 더하거나 지우거나 옮길 수 없습니다. 상태 단계에서 상태를 더하거나 지워 주세요'
const STATE_TAGS_WHY = '상태 그림에는 동작을 만들지 않습니다'
const POSE_CUTS_WHY = '자세는 네 자세마다 한 컷이라 컷을 더하거나 지우거나 옮길 수 없습니다'
const EFFECT_FIRST_CUT_WHY = '첫 컷은 픽셀 단계에서 확정한 그림이라 다시 그리지 않습니다. 두 번째 이후 컷만 골라 주세요'
const POSE_TAGS_WHY = '자세는 네 자세를 컷으로 보내고 동작을 쓰지 않아 동작을 만들 수 없습니다'
const EFFECT_TAGS_WHY = '이펙트는 동작을 쓰지 않아 동작을 만들 수 없습니다. 반복은 마무리에서 정합니다'

const HIDDEN_WORDS = { open: '아직 채우지 않음', rule: '규칙으로 채움', drawn: '그림 AI가 그림', hand: '손으로 칠함' } as const

/** W71 4-1: a drawn motion's rig layer, as the editor names it. */
const POSE_LAYER_NAME = '자세 그림'
/** W71 4-1: the eye of the 자세 그림 layer stays shut on a drawn motion; the picture is looked at, never sent. */
export const POSE_LAYER_ON_WHY = '자세 그림은 참고용이라 결과에 넣지 않습니다. 「겹쳐 보기」나 「밀어 보기」로 볼 수 있습니다.'

/** The document `changes` (value changes, as a cut restore makes) lead to. */
function afterChanges(doc: PixelDocument, changes: EditChange[]): PixelDocument {
  return changes.reduce((out, change) => {
    if (!isValueChange(change)) throw new Error('컷 되돌리기에 값이 아닌 바뀜이 들어 있습니다')
    return applyValueChange(out, change, 'forward')
  }, doc)
}

/** W71 4-3: 「이 컷 되돌리기」 on a drawn motion: the edit and the cut's new `drawn.json` entry, or why it cannot. */
type DrawnRestore = { changes: EditChange[]; entry: DrawnCut; reason: string } | { why: string }
const whyOf = (restore: DrawnRestore): string | null => 'why' in restore ? restore.why : null
type Draft = Awaited<ReturnType<StageStore<PixelDocument>['readDraft']>>
type Latest = Awaited<ReturnType<StageStore<PixelDocument>['latestVersion']>>

async function partsSource(asset: AssetHandle, inputs: InputRef[]) {
  const pinned = (ref?: InputRef) => ref && readPinned(asset, ref).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  const joints = await pinned(inputs.find(({ stageId }) => stageId === '05-joints'))
  const model = await pinned([...(joints?.inputs ?? []), ...inputs].find(({ stageId }) => stageId === MANNEQUIN_STAGE))
  const touch = [...inputs, ...(joints?.inputs ?? []), ...(model?.inputs ?? [])].find(({ stageId }) => stageId === DEFAULT_STAGE)
  return { touch, model, joints }
}

async function confirmedPartsOrigin(stage: StageStore<PixelDocument>, latest: VersionFile<PixelDocument>): Promise<DraftOrigin> {
  const origin: DraftOrigin = { inputs: latest.inputs, startedFrom: versionRef(stage.asset, latest) }
  const source = await partsSource(stage.asset, latest.inputs)
  const touch = source.touch ?? findRigLayer(latest.document)?.guides?.touch
  if (!touch || !source.model) return origin

  // The part-cut metadata is stored beside the confirmed document by the pose task.
  const raw = await readJson(join(stage.dir, 'versions', `v${latest.version}.json`)) as Record<string, unknown>
  const pose: PoseDraftInputs = {
    touch,
    drafts: [source.model, source.joints].flatMap((version) => version ? [{ stageId: version.stageId, hash: version.documentHash }] : []),
    ...(latest.partCut !== undefined && { cut: latest.partCut }),
    ...(typeof raw.guideRule === 'number' && { guideRule: raw.guideRule }),
    ...((typeof raw.appliedGuideHash === 'string' || raw.appliedGuideHash === null) && { appliedGuideHash: raw.appliedGuideHash }),
    ...(typeof raw.baseline === 'string' && { baseline: raw.baseline })
  }
  // Color variants copy confirmed versions only. Keep the joint pin and its model.
  return { ...origin, inputs: stage.asset.meta.variantOf ? latest.inputs : [touch], pose }
}

/** A draft's newest edit step (its count and id): changes with every step, a linked-only one included. */
const historyTop = (draft: { history: { done: string[] } }): string => `${draft.history.done.length}:${draft.history.done.at(-1) ?? ''}`

/**
 * One open editor: an asset's 04 손질 draft. People's edits are applied on top of whatever the draft is now, so
 * an AI edit elsewhere on the picture does not block them; only edits to the same cells are refused (their
 * `before` no longer matches).
 */
export class EditorSession {
  private watcher: { close(): void } | null = null
  private timer: NodeJS.Timeout | null = null
  private lastHash = ''
  private lastOwnEdit: { beforeHash: string; afterHash: string } | null = null
  /**
   * W99 k4 리뷰 6: the draft's newest edit step as last seen. A step that changes only linked files (an AI-planned
   * motion's words) leaves the picture as it was; the editor still reads the record again, so undo takes that step.
   */
  private lastTop = ''
  private motionVersions: { key: string; rows: Promise<EditorVersion[]> } | null = null
  private cutPreviews: { hash: string; byLayer: Map<string, Record<string, string>> } | null = null
  /** This session's own save while it runs: the watcher waits for it, so a save slow to return is not an outside change. */
  private saving: Promise<unknown> | null = null
  /** The cut the window shows; falls back to the first when it is gone (deleted, undone). */
  private selected: string | null = null
  /** M5: runs the rig motion's Python build for 「이 자세로 다시 짓기」. Set by the app when it can. */
  rigBuilder: RigBuilder | null = null
  /** M5: draws 「±15° 돌려 보기」 (06 부위, rig motion). Set by the app when it can. */
  rigTurner: RigTurner | null = null

  private constructor(
    readonly root: string,
    readonly asset: AssetHandle,
    readonly stage: StageStore<PixelDocument>
  ) {}

  static async open(root: string, assetId: string, stageId = DEFAULT_STAGE): Promise<EditorSession> {
    const lib = await openLibrary(root)
    const asset = await openAsset(lib, assetId)
    if (asset.meta.method !== 'pixel') throw new Error(`픽셀 편집기는 픽셀 에셋만 엽니다(이 에셋: ${asset.meta.method})`)
    const stage = new StageStore<PixelDocument>(asset, stageId)
    if (isItemAnimationStage(stageId)) {
      if (asset.meta.kind !== 'item') throw new Error('픽셀 아이템의 마무리에서 배치 애니메이션을 엽니다.')
      await graphLock(asset, async () => {
        const current = await openAsset(lib, assetId)
        const source = await new StageStore<PixelDocument>(asset, ITEM_FINISH_STAGE).latestVersion()
        if (!source || itemAnimationStage(source.version, current.meta.finish) !== stageId) throw new Error(ITEM_ANIMATION_SOURCE_WHY)
        if (await stage.hasDraft()) return
        const pin = itemAnimationInput(asset, source)
        const latest = await stage.latestVersion()
        if (latest && !matchesItemAnimationInput(latest.inputs, pin)) throw new Error(ITEM_ANIMATION_SOURCE_WHY)
        if (latest) {
          await stage.createDraft(latest.document, 'human', { inputs: [pin], startedFrom: pin })
          return
        }
        const image = await finishedKindPicture(current, source.document)
        const blob = await asset.blobs.put(encodePng(image), 'png')
        const doc = pixelDocument(image.width, image.height, source.document.palette, blob)
        await stage.createDraft({ ...doc, itemAnimationLoop: true }, 'human', { inputs: [pin], startedFrom: pin })
      })
    } else if (stageId === PROP_ANIMATION_STAGE) {
      await graphLock(asset, async () => {
        const source = await new StageStore<PixelDocument>(asset, PROP_FINISH_STAGE).latestVersion()
        if (!source) throw new Error('마무리를 먼저 확정해 주세요.')
        await openPropAnimation(await openAsset(lib, assetId), stage, source)
      })
    } else if (!(await stage.hasDraft())) {
      const latest = await stage.latestVersion()
      if (!latest) throw new Error('작업본도 확정한 판도 없는 빈 에셋이라 열 그림이 없습니다')
      const origin = stageId === '06-parts' ? await confirmedPartsOrigin(stage, latest) : (rigStageKind(stageId) === 'joints' || partsStageDirection(stageId)) ? { inputs: latest.inputs, startedFrom: versionRef(asset, latest) } : undefined
      await stage.createDraft(latest.document, 'human', origin)
    }
    const session = new EditorSession(lib.root, asset, stage)
    const doc = await session.document()
    const underlay = doc.layers.findLast((layer) =>
      layer.kind === 'reference' && layer.visible && doc.frames.some(({ id }) => id === layer.frameId))
    if (underlay?.kind === 'reference') session.selected = underlay.frameId ?? null
    return session
  }

  private get ctx(): MethodContext {
    return { blobs: this.asset.blobs }
  }

  async document(): Promise<PixelDocument> {
    return (await this.stage.readDraft()).document
  }

  /** 「±15° 돌려 보기」: the shown cut with `partId`'s joint turned by each of TURN_DEGREES, as PNG data URLs. */
  async turnPreview(partId: string): Promise<EditorTurnImage[]> {
    if (!this.rigTurner) throw new Error(TURN_OFF)
    const doc = await this.document()
    const layer = findRigLayer(doc)
    if (!layer) throw new Error('부위 리그가 없습니다')
    const part = layer.parts.find((p) => p.id === partId)
    if (!part) throw new Error(`없는 부위입니다: ${partId}`)
    const bone = part.joint ?? layer.skeleton?.bones.find((b) => b.partId === partId)?.id
    if (!bone) throw new Error(`${part.name}에는 도는 관절이 없습니다`)
    const pose = rigStageKind(this.stage.stageId) === 'motion' ? (layer.poses?.[this.shownFrame(doc)] ?? null) : null
    const pngs = await this.rigTurner({ document: doc, layerId: layer.id, bone, degrees: TURN_DEGREES, pose })
    if (pngs.length !== TURN_DEGREES.length) throw new Error('돌려 본 그림 수가 각도 수와 다릅니다')
    return TURN_DEGREES.map((deg, i) => ({
      deg,
      label: deg === 0 ? (pose ? '0° · 이 컷 자세' : '0° · 지금') : `${part.name} ${deg > 0 ? '+' : '−'}${Math.abs(deg)}°`,
      src: `data:image/png;base64,${Buffer.from(pngs[i]).toString('base64')}`
    }))
  }

  /** Keeps these layers in the library's part drawer. The picture itself does not change. */
  async savePart(layerIds: string[], name: string): Promise<void> {
    await savePart(await openLibrary(this.root), await this.document(), this.ctx, layerIds, name)
  }

  /** Looks in the other cuts for the shape chosen in one. Changes nothing. */
  async findShape(layerId: string, frameId: string, cells: number[], frameIds: string[]): Promise<{ docHash: string; cuts: { frameId: string; cells: number[]; sure: boolean }[] }> {
    const doc = await this.document()
    const layer = doc.layers.find(({ id }) => id === layerId)
    if (!layer || !isDrawnLayer(layer)) throw new Error('그림이나 이펙트 레이어를 먼저 골라 주세요')
    const grid = await layerGrid(doc, this.ctx, layer, frameId)
    const others = await Promise.all(frameIds.map((id) => layerGrid(doc, this.ctx, layer, id)))
    return { docHash: documentHash(doc), cuts: findShape(grid, cells, others).map((found, i) => ({ frameId: frameIds[i], ...found })) }
  }

  private shownFrame(doc: PixelDocument): string {
    return doc.frames.some((f) => f.id === this.selected) && this.selected ? this.selected : doc.frames[0].id
  }

  private async timelinePreviews(doc: PixelDocument, hash: string): Promise<Map<string, Record<string, string>>> {
    if (this.cutPreviews?.hash === hash) return this.cutPreviews.byLayer
    const byLayer = new Map<string, Record<string, string>>()
    const scale = Math.min(42 / doc.width, 30 / doc.height)
    const fit = scale >= 1 ? Math.floor(scale) : scale
    const width = Math.max(1, Math.round(doc.width * fit))
    const height = Math.max(1, Math.round(doc.height * fit))
    for (const layer of doc.layers) {
      if (isLegacyGroundShadow(layer)) continue
      const previews: Record<string, string> = Object.create(null)
      const alone = { ...doc, layers: [{ ...layer, visible: true }] }
      const shared = layer.kind === 'reference' && layer.frameId === undefined
      let sharedPreview: string | null = null
      for (const { id } of doc.frames) {
        const hasPicture = layer.kind === 'reference' ? shared || layer.frameId === id
          : layer.kind === 'rig-part' ? layer.frames[id]?.length : layer.cels[id]
        if (!hasPicture) continue
        if (shared && sharedPreview) {
          previews[id] = sharedPreview
          continue
        }
        const image = await renderFrame(alone, this.ctx, id, [layer.kind])
        const preview = pngUrl(encodePng(resize(image, width, height, true)))
        if (shared) sharedPreview = preview
        previews[id] = preview
      }
      byLayer.set(layer.id, previews)
    }
    this.cutPreviews = { hash, byLayer }
    return byLayer
  }

  async view(workspace = false): Promise<EditorView> {
    const draft = await this.stage.readDraft()
    const doc = draft.document
    const frameId = this.shownFrame(doc)
    const rig = await this.rigView(doc, frameId, draft.origin)
    const drawnSettings = await this.drawnSettings()
    const drawn = drawnSettings ? await this.drawnView(doc, frameId, drawnSettings) : null
    const hash = documentHash(doc)
    // A motion of one picture layer shows its cuts' pictures instead.
    const split = doc.layers.filter(isDrawnLayer).length > 1
    const timelineDetails = workspace && !parseLayerPaintStage(this.stage.stageId) &&
      (MOTION_STAGE.test(this.stage.stageId) ? split && (!rig || !!drawn) : !rig && !drawn)
    const previews = timelineDetails ? await this.timelinePreviews(doc, hash) : null
    const appLayers = await this.appLayers(doc)
    const layers: EditorLayer[] = []
    for (const layer of doc.layers) {
      if (isLegacyGroundShadow(layer)) continue
      const grid = await layerGrid(doc, this.ctx, layer, frameId)
      const scope = layer.kind === 'reference' ? layer.frameId : undefined
      const referenceCells = timelineDetails && scope !== undefined && scope !== frameId && doc.frames.some(({ id }) => id === scope)
        ? (await layerGrid(doc, this.ctx, layer, scope)).cells : undefined
      layers.push({
        id: layer.id, name: drawn?.poseLayerId === layer.id ? POSE_LAYER_NAME : await layerDisplayName(this.asset.dir, layer), kind: layer.kind, kindLabel: KIND_LABELS[layer.kind], visible: layer.visible,
        lockedWhy: lockedWhy(layer, rig !== null), locked: layer.locked === true,
        ...(layer.groupId !== undefined && { groupId: layer.groupId }), groupDownWhy: groupDownWhy(doc, layer.id), leaveGroupWhy: leaveGroupWhy(doc, layer.id),
        deleteWhy: appLayers.has(layer.id) ? APP_LAYER_WHY : deleteLayerWhy(doc, layer.id), mergeDownWhy: this.mergeDownWhy(doc, layer.id, frameId, appLayers), referenceDeleteWhy: referenceDeleteWhy(layer), cells: grid.cells,
        ...(scope !== undefined && { referenceFrameId: scope }),
        ...(referenceCells && { referenceCells }),
        ...(previews && { cutPreviews: previews.get(layer.id) }),
        dither: layer.kind === 'pixel' || layer.kind === 'fx' ? celDither(layer.cels[frameId], doc.width, doc.height) : undefined
      })
    }
    const history: EditorHistoryRow[] = []
    for (const id of draft.history.done.slice(-HISTORY_ROWS).reverse()) {
      const bundle = await this.stage.readEdit(id)
      const cells = bundle.changes.reduce((sum, change) => {
        if (change.type !== 'cells') return sum
        const { cells, dither } = change as CellsChange
        return sum + (dither ? cells.filter(({ before, after }) => before !== after).length : cells.length)
      }, 0)
      history.push({ id, who: whoLabel(bundle.author), reason: bundle.reason, amount: cells > 0 ? `${cells}칸` : '-', at: bundle.at })
    }
    const latest = await this.stage.latestVersion()
    const same = latest !== null && latest.documentHash === hash
    this.lastHash = hash
    this.lastTop = historyTop(draft)
    const footRow = await this.footRow(doc, draft.origin?.inputs ?? [])
    const itemAnimation = isItemAnimationStage(this.stage.stageId)
    const propAnimation = this.stage.stageId === PROP_ANIMATION_STAGE ? await this.propAnimation(doc, latest) : null
    const timeline = itemAnimation || !!propAnimation || doc.frames.length > 1 || MOTION_STAGE.test(this.stage.stageId) || parseLayerPaintStage(this.stage.stageId)?.part === 'cuts'
    const frames: EditorFrame[] = []
    const preserveAlpha = timeline && MOTION_STAGE.test(this.stage.stageId) && !!(await readMotion(this.stage).catch(() => null))?.imported?.smooth
    const planOrders = rig ? await this.planOrders() : []
    for (const [cut, frame] of doc.frames.entries()) {
      const cells = gridFromRgba(await renderFrame(doc, this.ctx, frame.id, PREVIEW_KINDS, preserveAlpha)).cells
      const rigLayer = rig ? findRigLayer(doc) : null
      const ids = rigLayer?.parts.map((p) => p.id) ?? []
      const placed = rigLayer?.frames[frame.id] ?? []
      const present = ids.filter((id) => placed.some((p) => p.partId === id))
      const ordered = rigDrawOrder(ids, placed)
      // A motion cut built with its plan's own depth order is unchanged while it still follows that order.
      const planOrder = planOrders[cut] ?? {}
      const expected = Object.keys(planOrder).length > 0 ? rigDrawOrder(ids, plannedPlacements(rigLayer ? rigSlotIds(rigLayer) : ids, placed, planOrder)).map((p) => p.partId) : present
      const rigOrderChanged = ordered.some((p, i) => p.partId !== expected[i])
      frames.push({ id: frame.id, durationMs: frame.durationMs, tags: tagsOf(doc, frame.id), cells, rigOrderChanged })
    }
    const tags: EditorTag[] = doc.tags.map((t) => ({ name: t.name, from: t.from, to: t.to, fromIndex: cutIndex(doc, t.from), toIndex: cutIndex(doc, t.to), repeat: t.repeat }))
    const versionHasCut = latest?.document.frames.some((f) => f.id === frameId) ?? false
    const order = drawOrder(doc, frameId)
    const overdraw = celOverdraw(doc, frameId, order)
    return {
      root: this.root,
      assetId: this.asset.meta.assetId,
      assetName: this.asset.meta.name,
      stageLabel: parseLayerPaintStage(this.stage.stageId)
        ? `${parseLayerPaintStage(this.stage.stageId)?.layerId === TILE_MOTION_PAINT ? '움직임' : '레이어 편집'} · ${doc.layers.find(({ id }) => id === LAYER_PAINT_LAYER)?.name ?? ''}` : stageLabel(this.stage.stageId),
      width: doc.width,
      height: doc.height,
      palette: doc.palette,
      frameId,
      frameNote: null,
      frames,
      tags,
      timeline,
      ...(itemAnimation && { itemAnimationLoop: doc.itemAnimationLoop ?? true }),
      ...(propAnimation && { itemAnimationLoop: false, propAnimation: { takeOut: propAnimation.takeOut } }),
      ...(footRow !== undefined && { footRow }),
      restoreWhy: drawn ? whyOf(await this.drawnRestore(draft, frameId, latest))
        : this.restoreWhy(doc, frameId, latest?.document ?? null, latest?.version ?? 0, latest ? null : await this.builtDoc(draft, frameId)),
      cutsWhy: this.stage.stageId === ITEM_POSES_STAGE ? POSE_CUTS_WHY : this.stage.stageId === PROP_STATES_STAGE ? STATE_CUTS_WHY : rig?.structureWhy ?? (await this.planned() ? PLAN_STRUCTURE_WHY : null),
      firstCutWhy: this.stage.stageId === EFFECT_FRAMES_STAGE ? EFFECT_FIRST_CUT_WHY : null,
      tagsWhy: itemAnimation ? '배치 애니메이션은 전체 컷을 재생합니다.' : propAnimation ? '성공 연출은 전체 컷을 한 번 재생합니다.' : this.stage.stageId === ITEM_POSES_STAGE ? POSE_TAGS_WHY : this.stage.stageId === PROP_STATES_STAGE ? STATE_TAGS_WHY : this.stage.stageId === EFFECT_FRAMES_STAGE ? EFFECT_TAGS_WHY : null,
      directionsText: directionsText(doc),
      layers,
      mergeVisibleWhy: this.mergeIdsWhy(doc, visibleLayers(doc), appLayers),
      groups: (doc.groups ?? []).flatMap(({ id, name }) => {
        const inside = groupLayers(doc, id)
        return inside.length ? [{ id, name, mergeWhy: this.mergeIdsWhy(doc, inside, appLayers) }] : []
      }),
      drawOrder: order,
      ...(overdraw.size && { overdraw: Object.fromEntries(overdraw) }),
      docHash: hash,
      ...(workspace && MOTION_STAGE.test(this.stage.stageId) && { motionVersions: await this.readMotionVersions() }),
      ...(workspace && canRestoreVersion(this.stage.stageId) && { versionRestore: {
        draftHash: hashJson(draft), pending: draft.origin?.pending === true
      } }),
      history,
      canUndo: draft.history.done.length > 0,
      canRedo: draft.history.undone.length > 0,
      stateText: propAnimation?.stale ? PROP_ANIMATION_STALE : latest === null ? '작업본에 저장됨 · 확정 전' : same ? `${latest.version}판 확정 · 작업본과 같음` : `작업본에 저장됨 · ${latest.version}판 뒤로 고친 것 있음`,
      commitWhy: itemAnimation && doc.frames.length < 2 ? ITEM_ANIMATION_CUTS_WHY : propAnimation?.why ? propAnimation.why : same && !propAnimation?.stale ? `작업본이 확정한 ${latest?.version}판과 같아 확정할 것이 없습니다` : null,
      compare: latest && versionHasCut
        ? { label: `확정한 ${latest.version}판`, cells: gridFromRgba(await renderFrame(latest.document, this.ctx, frameId, PREVIEW_KINDS, preserveAlpha)).cells }
        : null,
      rig,
      ...(drawn && { drawn })
    }
  }

  async inputRecords(version: number | null): Promise<EditorInputRecord[]> {
    if (!canRestoreVersion(this.stage.stageId)) throw new Error('이 단계에서는 판 기록을 펼칠 수 없습니다.')
    if (version !== null && (!Number.isSafeInteger(version) || version < 1)) throw new Error('올바른 판 번호를 골라 주세요.')
    const origin = version === null ? (await this.stage.readDraft()).origin : await this.stage.readVersion(version)
    const refs = [...(origin?.inputs ?? [])]
    if (origin && 'startedFrom' in origin && origin.startedFrom) refs.unshift(origin.startedFrom)
    const rows: EditorInputRecord[] = []
    const seen = new Set<string>()
    const graphs = new Map<string, Promise<Awaited<ReturnType<typeof stageGraph>> | null>>()
    for (const ref of refs) {
      const { assetId, stageId, version, hash } = ref
      const key = JSON.stringify([assetId, stageId, version, hash])
      if (seen.has(key)) continue
      seen.add(key)
      const pinned = await readRecordedInput(this.asset, ref).catch(() => null)
      if (!pinned) {
        rows.push({ ref, stageLabel: stageLabel(stageId), assetName: null, record: null })
        continue
      }
      const { stage, used } = pinned
      refs.push(...used.inputs)
      const graph = graphs.get(assetId) ?? stageGraph(stage.asset).catch(() => null)
      graphs.set(assetId, graph)
      const label = (await graph)?.stages.find(({ id }) => id === stageId)?.label ?? stageLabel(stageId)
      const picture = stage.method.id === 'pixel'
        ? preview(stage.asset, used.document as PixelDocument)
        : stage.method.renderPreview(used.document, { blobs: stage.asset.blobs, stage: { asset: stage.asset, id: stageId } }).then(pngUrl)
      rows.push({
        ref, stageLabel: label, assetName: assetId === this.asset.meta.assetId ? null : stage.asset.meta.name,
        record: { preview: await picture.catch(() => null), runId: used.runId ?? null, committedAt: used.committedAt }
      })
    }
    return rows
  }

  private async readMotionVersions(): Promise<EditorVersion[]> {
    const versions = await this.stage.listVersions()
    const key = versions.join(',')
    if (!this.motionVersions || this.motionVersions.key !== key) {
      const rows = Promise.all(versions.map(async (number) => {
        const version = await this.stage.readVersion(number)
        return {
          version: number, inputs: version.inputs, runId: version.runId ?? null,
          committedAt: version.committedAt, documentHash: version.documentHash, preview: await preview(this.asset, version.document)
        }
      }))
      this.motionVersions = { key, rows }
      void rows.catch(() => {
        if (this.motionVersions?.rows === rows) this.motionVersions = null
      })
    }
    return this.motionVersions.rows
  }

  /** W99 k4: whether this is an AI-planned motion (its cuts are the plan's cuts). */
  private async planned(): Promise<boolean> {
    if (!MOTION_STAGE.test(this.stage.stageId) || !(await exists(settingsPath(this.stage)))) return false
    return !!(await readMotion(this.stage)).aiPlan
  }

  /** W166: the row a planned motion's feet are checked on; undefined for every other picture. */
  private async footRow(doc: PixelDocument, inputs: readonly InputRef[]): Promise<number | undefined> {
    return await this.planned() ? plannedGroundY(this.asset, await readMotion(this.stage), { inputs, document: doc }) : undefined
  }

  /** The layer made last, and the edit that made it. */
  private madeLayer: { layerId: string; editId: string } | null = null

  /** Layers the app finds again by id: a drawn motion's 「그린 컷」, and the parts a polished motion is polished by. */
  private async appLayers(doc: PixelDocument): Promise<Set<string>> {
    const polished = MOTION_STAGE.test(this.stage.stageId) ? await readPolish(this.stage) : null
    const ids = new Set(polished?.plan.raw.layers.map(({ id }) => id))
    if (await this.drawnSettings()) ids.add(DRAWN_LAYER_ID)
    return new Set(doc.layers.flatMap(({ id }) => ids.has(id) ? [id] : []))
  }

  /** Two layers the app needs apart cannot be joined; one of them keeps its id through it. */
  private mergeIdsWhy(doc: PixelDocument, ids: string[], appLayers: ReadonlySet<string>): string | null {
    return mergeWhy(doc, ids) ?? (ids.filter((id) => appLayers.has(id)).length > 1 ? '부위별로 다듬는 레이어라 못 합침' : null)
  }

  private layerBelow(doc: PixelDocument, layerId: string, frameId: string): string | null {
    const order = drawOrder(doc, frameId)
    return order[order.indexOf(layerId) - 1] ?? null
  }

  private mergeDownWhy(doc: PixelDocument, layerId: string, frameId: string, appLayers: ReadonlySet<string>): string | null {
    const below = this.layerBelow(doc, layerId, frameId)
    return below ? this.mergeIdsWhy(doc, [layerId, below], appLayers) : '아래 레이어 없음'
  }

  private async merge(doc: PixelDocument, ids: string[]): Promise<Awaited<ReturnType<typeof mergeLayers>>> {
    const appLayers = await this.appLayers(doc)
    const why = this.mergeIdsWhy(doc, ids, appLayers)
    if (why) throw new Error(why)
    return mergeLayers(doc, this.ctx, ids, ids.find((id) => appLayers.has(id)))
  }

  /** W71: the motion's settings when it is a drawn motion (새로 그리기 동작); null for every other picture and old motions. */
  private async drawnSettings(): Promise<MotionSettings | null> {
    if (!MOTION_STAGE.test(this.stage.stageId) || !(await exists(settingsPath(this.stage)))) return null
    const settings = await readMotion(this.stage)
    return isDrawn(settings) ? settings : null
  }

  /** W71 4-1, 4-2: the 자세 그림 and 「그린 컷」 layers, each cut's state and marks (bundle A's `cutStatus`), the 모형. */
  private async drawnView(doc: PixelDocument, frameId: string, settings: MotionSettings): Promise<EditorDrawn | null> {
    const rig = findRigLayer(doc)
    const layer = drawnLayer(doc)
    if (!rig || !layer) return null
    const record = await readDrawn(this.stage)
    const cuts = Object.fromEntries(doc.frames.map(({ id }) => [id, cutStatus(doc, record, id)]))
    return { poseLayerId: rig.id, drawLayerId: layer.id, cuts, ...await this.modelOf(settings, doc, frameId) }
  }

  /** The 모형 pictures of the plan's cuts, kept while the motion's 모형, 기준 and direction stay the same. */
  private models: { key: string; cuts: Uint8Array[] | null } | null = null
  /** W71 4-1 「모형 보기」: the shown cut's 모형 picture (bundle A's `modelPictures`, as the drawing run sends it). */
  private async modelOf(settings: MotionSettings, doc: PixelDocument, frameId: string): Promise<Pick<EditorDrawn, 'model' | 'modelWhy'>> {
    if (!settings.model) return { model: null, modelWhy: '모형에서 만든 동작이 아니라 모형 그림이 없습니다' }
    const key = hashJson({ model: settings.model, source: settings.source, dir: settings.dir ?? null } as unknown as JsonValue)
    if (this.models?.key !== key) this.models = { key, cuts: await modelPictures(this.asset, settings, heldStill(settings)).catch(() => null) }
    const i = settings.model.cutIds.indexOf(frameId)
    const png = i >= 0 ? this.models.cuts?.[i] : undefined
    if (!png) return { model: null, modelWhy: '이 컷의 모형 그림을 만들지 못했습니다' }
    const image = decodePng(png)
    if (image.width !== doc.width || image.height !== doc.height) return { model: null, modelWhy: '모형 그림 크기가 캔버스와 달라 겹쳐 보지 못합니다' }
    // 2-1: a cut whose pose a person changed is drawn from its pose picture; its 모형 still shows the plan's pose.
    const planned = settings.plan.rig?.poses[i]
    const now = findRigLayer(doc)?.poses?.[frameId]
    const same = !!planned && !!now && hashJson(planned as unknown as JsonValue) === hashJson(now as unknown as JsonValue)
    return { model: { cells: gridFromRgba(image).cells, note: same ? null : '이 컷은 자세를 고쳐 모형과 다릅니다. 자세 그림을 따릅니다' }, modelWhy: null }
  }

  /**
   * W71 4-3 「이 컷 되돌리기」 on a drawn motion: to the confirmed 판 when it has the cut's drawn picture, else to the cut
   * as last drawn (its `drawn.json` entry: the run's picture or the 기준 one), found back in the edit record. Picture and
   * pose go back together; the entry is written for the picture, so 「자세가 바뀜」 shows after only when the pose could not
   * come back (a part shape other cuts share).
   */
  private async drawnRestore(draft: Draft, frameId: string, latest: Latest): Promise<DrawnRestore> {
    const doc = draft.document
    const n = cutIndex(doc, frameId) + 1
    const cutObj = `컷 ${n}${josa(n, '을', '를')}`
    const to = (source: PixelDocument, entry: DrawnCut | null, same: string, reason: string): DrawnRestore => {
      const changes = restoreCut(doc, source, frameId)
      if (!changes.length) return { why: shapesWhy(doc, source, frameId) ?? same }
      const after = afterChanges(doc, changes)
      const cel = celHash(after, frameId)
      if (!cel) return { why: '되돌릴 그림이 없습니다' }
      // 리뷰 3: the entry keeps the pose the picture was drawn from. When a part shape other cuts share stays changed,
      // the cut's pose does not come all the way back, and 「자세가 바뀜」 stays so the cut is still sent to be drawn again.
      const pose = poseHash(source, frameId)
      const back = poseHash(after, frameId) === pose
      const said = back ? reason : `${reason} · 다른 컷과 함께 쓰는 부위 모양은 그대로라 「자세가 바뀜」이 남음`
      return { changes, reason: said, entry: entry ? { ...entry, pose, cel } : { by: 'version', pose, cel } }
    }
    // 4-3: a 판 confirmed before 「새로 그리기로 바꾸기」 has no 「그린 컷」: going back to it would empty the cut.
    if (latest && drawnLayer(latest.document)?.cels[frameId]) {
      return to(latest.document, null, `이 컷의 그림과 자세가 확정한 ${latest.version}판과 같습니다`, `${cutObj} 확정한 ${latest.version}판대로 되돌림`)
    }
    const entry = (await readDrawn(this.stage)).cuts[frameId]
    if (!entry) return { why: latest ? `확정한 ${latest.version}판에 이 컷의 그린 그림이 없고, 받은 그림도 아직 없어 되돌릴 곳이 없습니다` : '이 컷은 아직 그린 그림이 없어 되돌릴 곳이 없습니다' }
    const source = await this.lastDrawn(draft, frameId, entry)
    if (!source) return { why: '마지막으로 받은 그림을 편집 기록에서 찾지 못해 되돌릴 곳이 없습니다' }
    return to(source, entry, '이 컷의 그림과 자세가 마지막으로 받은 그림 그대로입니다', `${cutObj} 마지막으로 받은 그림대로 되돌림`)
  }

  /** The newest state of the draft whose cut has the picture and pose its `drawn.json` entry was written for. */
  private drawnFound: { key: string; doc: PixelDocument | null } | null = null
  private async lastDrawn(draft: Draft, frameId: string, entry: DrawnCut): Promise<PixelDocument | null> {
    const key = `${draft.history.done.length}:${draft.history.done.at(-1) ?? ''}:${draft.createdAt}:${frameId}:${entry.pose}:${entry.cel}`
    if (this.drawnFound?.key === key) return this.drawnFound.doc
    const matches = (doc: PixelDocument): boolean =>
      doc.frames.some(({ id }) => id === frameId) && celHash(doc, frameId) === entry.cel && poseHash(doc, frameId) === entry.pose
    let found: PixelDocument | null = matches(draft.document) ? draft.document : null
    if (!found) {
      for await (const doc of this.stage.earlierDocuments(draft)) {
        if (!matches(doc)) continue
        found = doc
        break
      }
    }
    this.drawnFound = { key, doc: found }
    return found
  }

  /** The asset's meta `partRig`: whether it moves by parts (M5-tools keeps it in meta.json). */
  private partRig(): string | null {
    return this.asset.meta.partRig ?? null
  }

  private async jointModel(origin?: DraftOrigin): Promise<MannequinFit | null> {
    const stageId = this.stage.stageId
    const pose = activePoseInputs(stageId, origin)
    if (pose) return (await resolvePoseRigInputs(this.asset, stageId, pose)).model
    const ref = origin?.inputs.find(({ stageId }) => stageId === MANNEQUIN_STAGE)
    if (!ref) return null
    return mannequinLayer((await readPinned(this.asset, ref)).document)?.layer.mannequin ?? null
  }

  private async guideContext(doc: PixelDocument, layer: RigPartLayer, origin?: DraftOrigin): Promise<GuideContext | undefined> {
    if (layer.guides) {
      const { touch, width, height, bodyPlan, direction } = layer.guides
      return { touch, width, height, bodyPlan, direction }
    }
    const touch = origin?.pose?.touch ?? origin?.inputs.find(({ stageId }) => stageId === DEFAULT_STAGE)
      ?? (origin && (await partsSource(this.asset, origin.inputs)).touch)
    if (!touch) return
    const direction = await bodyBaseDirection(this.asset, (await readPinned(this.asset, touch)).document)
    return { touch, width: doc.width, height: doc.height, bodyPlan: assetBodyPlan(this.asset.meta), direction }
  }

  private async rigGuideView(doc: PixelDocument, layer: RigPartLayer, joints: EditorRig['joints'], origin?: DraftOrigin): Promise<Partial<EditorRig>> {
    if (this.stage.stageId !== '06-parts') return { guidesEditable: false }
    const context = await this.guideContext(doc, layer, origin)
    const plan = context?.bodyPlan
    const appliedGuideHash = setupGuideState(this.stage.stageId, origin?.pose).appliedGuideHash
    const editedGuideHash = rigGuideHash(layer)
    const choices = await withLibraryScope(this.root, async () => plan
      ? guideChoices(layer, bodyPlan(plan.template, plan.templateVersion))
      : guideChoices(layer))
    const guideSlots = rigSlotIds(layer)
    const slotBones = new Map(layer.skeleton?.slots?.map(({ id, bones }) => [id, bones]))
    for (const part of layer.parts) slotBones.set(part.id, part.bones ?? [part.joint ?? part.id])
    const guideJoints = Object.fromEntries(guideSlots.map((id) => {
      const bones = slotBones.get(id) ?? []
      // Match the cut check: the slot's pivots, child pivots and IK ends in the setup pose.
      const points = joints.filter(({ kind, name, from }) => kind !== 'tip' &&
        ((kind === 'pivot' && bones.includes(name)) || (from !== null && bones.includes(from))))
      const unique = new Map(points.map(({ x, y }) => [`${x},${y}`, { x, y }]))
      return [id, [...unique.values()]]
    }))
    return {
      guidesEditable: true, guides: layer.guides, guideChoices: choices, guideContext: context,
      guideSlots, guideJoints, appliedGuideHash, editedGuideHash, guidesChanged: appliedGuideHash !== editedGuideHash
    }
  }

  private async rigView(doc: PixelDocument, frameId: string, origin?: DraftOrigin): Promise<EditorRig | null> {
    const partRig = this.partRig()
    const layer = findRigLayer(doc)
    if (!partRig || !layer) return null
    const size = doc.width * doc.height
    const shapes = new Map(layer.shapes.map((s) => [s.id, s]))
    const placements = rigDrawOrder(layer.parts.map((p) => p.id), layer.frames[frameId] ?? [])
    const owners: (string | null)[] = new Array<string | null>(size).fill(null)
    const cellsOf = new Map<string, (string | null)[]>()
    const sizes = new Map<string, { width: number; height: number }>()
    for (const p of placements) {
      const shape = shapes.get(p.shapeId)
      if (!shape) continue
      const image = decodePng(await this.asset.blobs.get(shape.image))
      sizes.set(p.shapeId, { width: image.width, height: image.height })
      const cells: (string | null)[] = new Array<string | null>(size).fill(null)
      for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) {
          const cx = p.x + x
          const cy = p.y + y
          if (cx < 0 || cy < 0 || cx >= doc.width || cy >= doc.height) continue
          const i = (y * image.width + x) * 4
          if (image.data[i + 3] === 0) continue
          const hex = `#${[image.data[i], image.data[i + 1], image.data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`
          cells[cy * doc.width + cx] = hex
          owners[cy * doc.width + cx] = p.partId
        }
      }
      cellsOf.set(p.partId, cells)
    }
    const parts = this.rigParts(doc, layer, frameId, cellsOf, sizes)
    const partNames = bodyPartNames(stageBody(this.asset.meta))
    const kind = rigStageKind(this.stage.stageId)
    const sk = layer.skeleton
    const modelParts = sk && kind === 'joints' ? await withLibraryScope(this.root, async () => {
      const fit = await this.jointModel(origin)
      return fit ? bodyPlanFor(fit).parts : []
    }).catch(() => []) : [] // A stale or unavailable model still leaves the existing joints editable.
    const labels = new Map(modelParts.map(({ id, label }) => [id, label]))
    const hands = sk && kind === 'joints' && !weaponBoneOf(sk) ? armHands(sk) : []
    const joints = sk
      ? [
          ...sk.bones.map((b) => ({ kind: 'pivot' as const, name: b.id, x: b.pivot.x, y: b.pivot.y, from: b.parent })),
          ...Object.entries(sk.ik).map(([name, c]) => ({ kind: 'end' as const, name, x: c.end.x, y: c.end.y, from: c.bones[1] })),
          ...Object.entries(sk.tips).map(([name, p]) => ({ kind: 'tip' as const, name, x: p.x, y: p.y, from: name }))
        ].map((joint) => {
          const wrist = hands.find(({ hand, lower }) =>
            (joint.kind === 'pivot' && hand === joint.name) || (joint.kind === 'end' && lower === joint.from))
          return {
            ...joint,
            label: jointLabel(joint.kind, joint.name, labels.get(joint.kind === 'end' ? joint.from : joint.name)),
            ...(wrist && { weaponArm: wrist.arm })
          }
        })
      : []
    const pose = layer.poses?.[frameId]
    const source = kind === 'motion'
      ? origin?.inputs[0] ?? (await exists(settingsPath(this.stage)) ? (await readMotion(this.stage)).source : undefined)
      : undefined
    const setup = source ? (await readPinned(this.asset, source)).document : null
    const reference = setup ? await motionReferenceImage(this.asset, setup) : null
    return {
      layerId: layer.id,
      stage: kind,
      partRig: partRig,
      ...await this.rigGuideView(doc, layer, joints, origin),
      parts,
      owners,
      joints,
      ramps: (doc.ramps ?? []).map((r) => ({ name: r.name, colors: [...r.colors] })),
      pose: pose ? { rot: { ...pose.rot } } : null,
      ...(reference && { reference: { png: pngUrl(encodePng(reference)), width: reference.width, height: reference.height } }),
      bones: sk ? sk.bones.map((b) => b.id) : [],
      ...(partNames ? { partNames: { ...partNames } } : {}),
      ...(layer.directionSetup ? { directionSetup: { review: layer.directionSetup.review, seamCells: layer.directionSetup.seamCells } } : {}),
      ...(partsStageDirection(this.stage.stageId) && sk ? { repairEndParts: layer.parts.flatMap(({ id, joint }) => {
        if (!joint) return []
        const bone = sk.bones.find((item) => item.id === joint)
        const hasChild = sk.bones.some((item) => item.parent === joint)
        return sk.tips[joint] || (!hasChild && Object.values(sk.ik).some(({ bones }) => bones[1] === joint || bones[1] === bone?.parent)) ? [id] : []
      }) } : {}),
      needsRebuild: layer.needsRebuild && layer.needsRebuild.length > 0 ? `컷 ${cutNumbers(doc, layer.needsRebuild)}` : null,
      rebuildCuts: doc.frames.map((f) => f.id).filter((id) => layer.needsRebuild?.includes(id)),
      structureWhy: kind === 'motion' ? RIG_STRUCTURE_WHY : null,
      turnWhy: kind !== 'parts' && kind !== 'motion' ? '돌려 보기는 부위와 캐릭터 동작에서 봅니다' : !sk ? '관절이 없어 돌려 볼 수 없습니다' : this.rigTurner ? null : TURN_OFF,
      rebuildWhy: kind !== 'motion' ? '자세는 캐릭터 동작 단계에서 짓습니다' : !sk ? '관절이 없어 자세로 지을 수 없습니다' : this.rigBuilder ? null : '리그 짓기(Python)가 이 창에 아직 연결되지 않았습니다'
    }
  }

  private rigParts(doc: PixelDocument, layer: RigPartLayer, frameId: string, cellsOf: Map<string, (string | null)[]>, sizes: Map<string, { width: number; height: number }>): EditorRigPart[] {
    // W75: a plan made of parts names its own parts; the stored name of 물고기 `fin_l` is 「fin l」.
    const planNames = bodyPartNames(stageBody(this.asset.meta))
    const names = new Map(layer.parts.map((p) => [p.id, planNames?.[p.id] ?? p.name]))
    const frameOrder = rigDrawOrder(layer.parts.map((p) => p.id), layer.frames[frameId] ?? []).map((p) => p.partId)
    const pose = layer.poses?.[frameId] ?? { rot: {}, world: {}, move: {}, ik: {}, attach: {}, order: {} }
    const solved = layer.skeleton ? solveSkeleton(layer.skeleton, pose) : new Map()
    const children = (parent: string | null): typeof layer.parts => layer.parts.filter((p) => p.parent === parent)
    const out: EditorRigPart[] = []
    const visit = (parent: string | null, depth: number): void => {
      for (const part of children(parent)) {
        const placed = (layer.frames[frameId] ?? []).find((p) => p.partId === part.id) ?? null
        const shown = placed ? sizes.get(placed.shapeId) : undefined
        const base = layer.shapes.find((s) => s.id === part.baseShape)
        const hidden = base?.hidden
        const shape = placed && layer.shapes.find((s) => s.id === placed.shapeId)
        out.push({
          id: part.id,
          name: names.get(part.id) ?? part.name,
          depth,
          parentName: part.parent ? names.get(part.parent) ?? part.parent : null,
          anchor: { ...part.anchor },
          pivot: { ...part.pivot },
          order: layer.parts.indexOf(part),
          frameOrder: frameOrder.includes(part.id) ? frameOrder.indexOf(part.id) : null,
          turnBones: (layer.skeleton?.bones ?? []).filter((bone) => bone.partId === part.id).map((bone) => ({
            id: bone.id, pivot: solved.get(bone.id)?.pivot ?? bone.pivot, parent: bone.parent,
            disabledWhy: bone.id in pose.world ? '화면 기준 각도가 정해져 있어 돌릴 수 없습니다'
              : Object.entries(layer.skeleton?.ik ?? {}).some(([id, chain]) => id in pose.ik && chain.bones.includes(bone.id)) ? '이 관절은 IK가 움직이고 있습니다' : null
          })),
          placed: placed && shown ? { shapeId: placed.shapeId, x: placed.x, y: placed.y, z: placed.z, swap: placed.swap, ...shown } : null,
          cells: cellsOf.get(part.id) ?? new Array<string | null>(doc.width * doc.height).fill(null),
          dither: placed && shape ? placeDither(shape.dither, placed.x, placed.y, doc.width, doc.height) : undefined,
          shapes: layer.shapes
            .filter((s) => s.partId === part.id)
            .map((s) => {
              const used = cutsUsingShape(doc, layer, s.id)
              return { id: s.id, name: s.name, angle: s.angle ? `${s.angle > 0 ? '+' : ''}${s.angle}°` : null, touched: s.touched === true, usedIn: used.length > 0 ? `컷 ${cutNumbers(doc, used)}` : '', deleteWhy: shapeDeleteBlocker(doc, layer, s.id) }
            }),
          // W70b: how the hidden cells were filled; the count itself comes from the cut shown, as on the line over the picture.
          hiddenText: hidden ? `${HIDDEN_WORDS[hidden.state]}${hidden.emptyCells > 0 ? ` · 아직 빈 칸 ${hidden.emptyCells}` : ''}` : null,
          ramps: part.ramps ?? []
        })
        visit(part.id, depth + 1)
      }
    }
    visit(null, 0)
    return out
  }

  /** W70b 36번: the draft as one cut was last built (StageStore.builtDocument), kept while the edit record stays the same. */
  private built: { key: string; doc: PixelDocument | null } | null = null
  private async builtDoc(draft: Awaited<ReturnType<StageStore<PixelDocument>['readDraft']>>, frameId: string): Promise<PixelDocument | null> {
    const key = `${draft.history.done.length}:${draft.history.done.at(-1) ?? ''}:${draft.createdAt}:${frameId}`
    if (this.built?.key !== key) this.built = { key, doc: await this.stage.builtDocument(draft, builtCut(frameId)) }
    return this.built.doc
  }

  private restoreWhy(doc: PixelDocument, frameId: string, version: PixelDocument | null, n: number, built: PixelDocument | null): string | null {
    // W70b 36번: before any version, a cut goes back as it was last built (the person's edits since undone).
    if (!version) {
      if (!built) return '확정한 판이 없고 지은 그대로를 기록에서 읽지 못해 되돌릴 곳이 없습니다'
      if (!built.frames.some((f) => f.id === frameId)) return '지은 뒤에 생긴 새 컷이라 되돌릴 곳이 없습니다'
      if (restoreCut(doc, built, frameId).length) return null
      return shapesWhy(doc, built, frameId) ?? '이 컷의 칸과 시간이 지은 그대로입니다'
    }
    if (!version.frames.some((f) => f.id === frameId)) return `확정한 ${n}판에 없는 새 컷입니다`
    // Only what each cut has of its own is compared: layer visibility or the palette can still differ. W70b 리뷰 2:
    // on by what the press would change, so a cut moved only by a grown shape is not offered a press that does nothing.
    if (!restoreCut(doc, version, frameId).length) return shapesWhy(doc, version, frameId) ?? `이 컷의 칸과 시간이 확정한 ${n}판과 같습니다`
    return null
  }

  async restoreVersion(number: number, draftHash: string): Promise<void> {
    const { stage, asset } = this
    if (!canRestoreVersion(stage.stageId) || !Number.isSafeInteger(number) || number < 1) throw new Error('복원할 판이 없습니다.')
    await graphLock(asset, async () => {
      await refuseHeld(asset.dir, 'edit')
      const draft = await stage.readDraft()
      if (draft.origin?.pending || hashJson(draft) !== draftHash) {
        throw new ConflictError('보관할 작업본이 바뀌었습니다. 현재 작업본을 확인해 주세요.')
      }
      const version = await stage.readVersion(number)
      if (version.version !== number || version.stageId !== stage.stageId) throw new Error('기록한 판과 단계가 다릅니다.')
      const { problems } = await traceInputs(asset, await stageGraph(asset), version.inputs)
      if (problems.length) throw new Error(problems.join(' · '))
      const origin = stage.stageId === '06-parts' ? await confirmedPartsOrigin(stage, version)
        : { inputs: version.inputs, startedFrom: versionRef(asset, version) }
      await stage.replaceDraft(version.document, 'human', {
        ...origin, candidateId: version.candidateId, runId: version.runId
      }, draft)
    })
    this.selected = null
  }

  /** Applies a person's action as one edit bundle and returns the ID of a newly added layer, if any. */
  async act(action: EditorAction): Promise<string | undefined> {
    if (action.type === 'selectFrame') {
      cutIndex(await this.document(), action.frameId)
      this.selected = action.frameId
      return
    }
    return this.applyHuman((doc, origin) => {
      if (action.type === 'setDuration' && action.expectedHash !== undefined) {
        const hash = documentHash(doc)
        // An absolute time typed while a local save replies can follow that saved edit.
        const followsOwnEdit = action.afterOwnEdit && this.lastOwnEdit?.beforeHash === action.expectedHash
          && this.lastOwnEdit.afterHash === hash
        if (hash !== action.expectedHash && !followsOwnEdit) throw new StaleStageDraftError(STALE)
      }
      return this.changesFor(doc, action, origin)
    })
  }

  async addReference(pngPath: string): Promise<void> {
    const bytes = await readFile(pngPath)
    decodePng(bytes)
    const ref = await this.asset.blobs.put(bytes, 'png')
    const name = basename(pngPath, extname(pngPath)).normalize('NFC')
    await this.applyHuman(async (doc) => ({ changes: addReferenceLayer(doc, ref, name).changes, reason: `밑바탕 깔기 · ${name}` }))
  }

  private async changesFor(doc: PixelDocument, action: Exclude<EditorAction, { type: 'selectFrame' }>, origin?: DraftOrigin): Promise<Built> {
    if ('layerId' in action && doc.layers.some(layer => layer.id === action.layerId && isLegacyGroundShadow(layer))) {
      throw new Error('고칠 수 없는 레이어입니다.')
    }
    const cut = (id: string): string => `컷 ${cutIndex(doc, id) + 1}`
    const structure = ['addFrame', 'duplicateFrame', 'appendReturnCuts', 'deleteFrame', 'moveFrame'].includes(action.type)
    if (structure && this.partRig() && findRigLayer(doc) && rigStageKind(this.stage.stageId) === 'motion') throw new Error(RIG_STRUCTURE_WHY)
    if (structure && this.stage.stageId === ITEM_POSES_STAGE) throw new Error(POSE_CUTS_WHY)
    if (structure && this.stage.stageId === PROP_STATES_STAGE) throw new Error(STATE_CUTS_WHY)
    if (structure && await this.planned()) throw new Error(PLAN_STRUCTURE_WHY)
    const keepCutMarks = (changes: EditChange[]): EditChange[] => {
      if (!changes.length || this.stage.stageId !== EFFECT_FRAMES_STAGE || doc.effectCuts) return changes
      return [...changes, { type: 'value', path: ['effectCuts'], before: null, after: effectCutMarks(doc) }]
    }
    const cutObj = (id: string): string => `${cut(id)}${josa(cutIndex(doc, id) + 1, '을', '를')}`
    const refuseLockedCuts = (ids: string[]): void => {
      const locked = this.stage.stageId === EFFECT_FRAMES_STAGE ? ids.find((id) => effectCutMark(doc, id).locked) : undefined
      if (locked) throw new EditRefusedError(`${cut(locked)} · 잠긴 컷은 먼저 잠금을 풀어 주세요.`)
    }
    const paint = parseLayerPaintStage(this.stage.stageId)
    if (paint?.part === 'mask' && (action.type === 'addColor' || action.type === 'editColor')) throw new Error(MASK_PALETTE_WHY)
    if (paint && action.type === 'setDuration' && action.ms < LAYER_PAINT_MIN_MS) throw new Error(LAYER_PAINT_MIN_MS_WHY)
    switch (action.type) {
      case 'cells': {
        const rig = this.stage.stageId === '06-parts' ? findRigLayer(doc) : null
        if (rig) assertAppliedRigGuides(rig, setupGuideState(this.stage.stageId, origin?.pose))
        const frameId = action.frameId ?? this.shownFrame(doc)
        if (action.effectWorkspaceHash !== undefined) {
          if (documentHash(doc) !== action.effectWorkspaceHash) throw new StaleStageDraftError(STALE)
          if (this.stage.stageId !== EFFECT_FRAMES_STAGE || effectCutMark(doc, frameId).locked) throw new Error('잠긴 컷은 먼저 잠금을 풀어 주세요.')
        }
        if (action.dither) {
          const layer = doc.layers.find(({ id }) => id === action.layerId)
          if (!layer || !layer.visible) throw new Error('보이는 레이어를 먼저 고르세요')
          const locked = lockedWhy(layer, this.partRig() !== null && !!findRigLayer(doc))
          if (locked) throw new Error(locked)
        }
        const change: CellsChange = { type: 'cells', layerId: action.layerId, frameId, cells: action.cells, dither: action.dither }
        const reason = action.reason ?? (doc.frames.length > 1 ? `${cut(frameId)} · 손으로 고침` : undefined)
        return { changes: action.cells.length === 0 ? [] : [change], reason }
      }
      case 'addFrame': {
        const made = addFrame(doc, { at: cutIndex(doc, action.after) + 1 })
        return { changes: keepCutMarks(made.changes), reason: `${cut(action.after)} 뒤에 빈 컷 추가`, select: made.frameId }
      }
      case 'duplicateFrame': {
        const made = duplicateFrame(doc, action.frameId)
        return { changes: keepCutMarks(made.changes), reason: `${cut(action.frameId)} 복제`, select: made.frameId }
      }
      case 'appendReturnCuts':
        return { changes: appendReturnCuts(doc, action.name), reason: `「${action.name}」 돌아오는 컷 붙이기` }
      case 'deleteFrame': {
        const at = cutIndex(doc, action.frameId)
        const next = doc.frames[at + 1] ?? doc.frames[at - 1]
        return { changes: keepCutMarks(deleteFrame(doc, action.frameId)), reason: `${cut(action.frameId)} 지움`, select: next?.id }
      }
      case 'moveFrame':
        return { changes: keepCutMarks(moveFrame(doc, action.frameId, action.toIndex)), reason: `${cutObj(action.frameId)} ${action.toIndex + 1}번째로 옮김`, select: action.frameId }
      case 'translateFrame': {
        if (!MOTION_STAGE.test(this.stage.stageId)) throw new Error('동작 컷에서만 그림 전체를 옮길 수 있습니다.')
        if (documentHash(doc) !== action.expectedHash) throw new StaleStageDraftError(STALE)
        const changes = await translateFrame(doc, this.asset, action.frameId, action.dx, action.dy, !await this.drawnSettings())
        return { changes, reason: `${cut(action.frameId)} · 컷 전체 옮김` }
      }
      case 'setDuration': {
        const ids = action.checkedIds
        if (ids && ids.length > 1 && ids.includes(action.frameId)) {
          const times = Object.fromEntries(ids.map(id => [id, action.ms]))
          return { changes: setFrameDurations(doc, times), reason: `고른 ${ids.length}컷 시간을 ${action.ms}ms로 맞춤` }
        }
        const was = doc.frames[cutIndex(doc, action.frameId)].durationMs
        const how = action.ms > was ? '늘림' : '줄임'
        return { changes: setFrameDuration(doc, action.frameId, action.ms), reason: `${cut(action.frameId)} 시간을 ${was}ms에서 ${action.ms}ms로 ${how}` }
      }
      case 'setItemAnimationLoop': {
        if (!isItemAnimationStage(this.stage.stageId) || typeof action.loop !== 'boolean') throw new Error('배치 애니메이션의 반복 설정을 확인해 주세요.')
        if (doc.itemAnimationLoop === action.loop) return { changes: [] }
        return { changes: [{ type: 'value', path: ['itemAnimationLoop'], before: doc.itemAnimationLoop ?? null, after: action.loop }],
          reason: action.loop ? '배치 애니메이션 반복 켬' : '배치 애니메이션 반복 끔' }
      }
      case 'restoreFrame': {
        const latest = await this.stage.latestVersion()
        if (await this.drawnSettings()) {
          const draft = await this.stage.readDraft()
          if (documentHash(draft.document) !== documentHash(doc)) throw new StaleStageDraftError(STALE)
          const done = await this.drawnRestore(draft, action.frameId, latest)
          if ('why' in done) throw new Error(done.why)
          const record: DrawnRecord = await readDrawn(this.stage)
          await ensureDrawnFile(this.stage)
          const entry = { ...done.entry, restoredAt: new Date().toISOString() }
          const after: DrawnRecord = { ...record, cuts: { ...record.cuts, [action.frameId]: entry } }
          return { changes: done.changes, reason: done.reason, linked: [{ name: DRAWN_FILE, after: after as unknown as JsonValue }] }
        }
        if (!latest) {
          const built = await this.stage.builtDocument(await this.stage.readDraft(), builtCut(action.frameId))
          if (!built) throw new Error('확정한 판이 없고 지은 그대로를 기록에서 읽지 못해 되돌릴 곳이 없습니다')
          return { changes: restoreCut(doc, built, action.frameId), reason: `${cutObj(action.frameId)} 지은 그대로 되돌림` }
        }
        return { changes: restoreCut(doc, latest.document, action.frameId), reason: `${cutObj(action.frameId)} 확정한 ${latest.version}판대로 되돌림` }
      }
      case 'addTag':
        return { changes: addTag(doc, action), reason: `동작 「${action.name.trim()}」 만듦 · ${cut(action.from)}–${cutIndex(doc, action.to) + 1}` }
      case 'editTag':
        return { changes: editTag(doc, action.name, action.next), reason: `동작 「${action.next.name.trim()}」 고침 · ${cut(action.next.from)}–${cutIndex(doc, action.next.to) + 1}` }
      case 'deleteTag':
        return { changes: deleteTag(doc, action.name), reason: `동작 「${action.name}」 지움` }
      case 'addColor':
        return { changes: addPaletteColor(doc, action.color), reason: `팔레트에 색 추가 ${action.color}` }
      case 'editColor':
        return { changes: await editPaletteColor(doc, this.ctx, action.from, action.to), reason: `팔레트 색 고침 ${action.from} → ${action.to}` }
      case 'renameLayer':
        return { changes: renameLayer(doc, action.layerId, action.name), reason: `레이어 이름 바꿈: ${action.name.trim()}`,
          ...(action.fresh && this.madeLayer?.layerId === action.layerId && { joins: this.madeLayer.editId }) }
      case 'deleteReference':
        return { changes: deleteReferenceLayer(doc, action.layerId), reason: '밑바탕 지움' }
      case 'setLayerVisible':
        // W71 4-1: refused here, not in the document change, which knows nothing of the motion (old motions turn it on).
        if (action.visible && doc.layers.find(({ id }) => id === action.layerId)?.kind === 'rig-part' && await this.drawnSettings()) throw new Error(POSE_LAYER_ON_WHY)
        return { changes: setLayerVisible(doc, action.layerId, action.visible), reason: action.visible ? '레이어 보이기' : '레이어 숨기기' }
      case 'moveLayer':
        return { changes: moveLayerPastGroup(doc, action.layerId, action.delta) ?? moveLayer(doc, action.layerId, action.delta), reason: action.delta > 0 ? '레이어를 앞으로' : '레이어를 뒤로' }
      case 'addLayer': {
        const { changes, layerId } = addLayer(doc, action.kind, action.name)
        return { changes, addedLayerId: layerId, reason: action.kind === 'fx' ? '이펙트 레이어 추가' : '레이어 추가' }
      }
      case 'setLayerLocked':
        return { changes: setLayerLocked(doc, action.layerId, action.locked), reason: action.locked ? '레이어 잠금' : '레이어 잠금 풀기' }
      case 'duplicateLayer': {
        const { changes, layerId } = duplicateLayer(doc, action.layerId)
        return { changes, addedLayerId: layerId, reason: '레이어 복사' }
      }
      case 'deleteLayer':
        if ((await this.appLayers(doc)).has(action.layerId)) throw new Error(APP_LAYER_WHY)
        return { changes: deleteLayer(doc, action.layerId), reason: '레이어 지움' }
      case 'mergeDown': {
        const below = this.layerBelow(doc, action.layerId, this.shownFrame(doc))
        if (!below) throw new Error('아래 레이어 없음')
        const { changes, layerId } = await this.merge(doc, [action.layerId, below])
        return { changes, addedLayerId: layerId, reason: '아래 레이어와 합침' }
      }
      case 'mergeVisible': {
        const { changes, layerId } = await this.merge(doc, visibleLayers(doc))
        return { changes, addedLayerId: layerId, reason: '보이는 레이어 모두 합침' }
      }
      case 'cellsToLayer': {
        if (action.expectedHash !== undefined && documentHash(doc) !== action.expectedHash) throw new StaleStageDraftError(STALE)
        const { changes, layerId, count } = await cellsToLayer(doc, this.ctx, action.layerId, action.cuts, action.keep)
        const where = action.cuts.length === 1 ? `${cut(action.cuts[0].frameId)} · ` : `${action.cuts.length}컷 · `
        return { changes, addedLayerId: layerId, reason: `${where}${count}칸을 새 레이어로 ${action.keep ? '복사' : '뗌'}` }
      }
      case 'groupDown':
        return { changes: groupDown(doc, action.layerId).changes, reason: '아래 레이어와 묶음' }
      case 'leaveGroup':
        return { changes: leaveGroup(doc, action.layerId), reason: '레이어를 묶음에서 뺌' }
      case 'ungroup':
        return { changes: ungroup(doc, action.groupId), reason: '묶음 풂' }
      case 'renameGroup':
        return { changes: renameGroup(doc, action.groupId, action.name), reason: `묶음 이름 바꿈: ${action.name.trim()}` }
      case 'setGroupVisible':
        return { changes: setGroup(doc, action.groupId, { visible: action.visible }), reason: action.visible ? '묶음 보이기' : '묶음 숨기기' }
      case 'setGroupLocked':
        return { changes: setGroup(doc, action.groupId, { locked: action.locked }), reason: action.locked ? '묶음 잠금' : '묶음 잠금 풀기' }
      case 'moveGroup':
        return { changes: moveGroup(doc, action.groupId, action.delta), reason: action.delta > 0 ? '묶음을 앞으로' : '묶음을 뒤로' }
      case 'mergeGroup': {
        const { changes, layerId } = await this.merge(doc, groupLayers(doc, action.groupId))
        return { changes, addedLayerId: layerId, reason: '묶음을 한 레이어로 합침' }
      }
      case 'insertPart': {
        refuseLockedCuts(action.cuts.map(({ frameId }) => frameId))
        const part = await readPart(await openLibrary(this.root), action.partId)
        const { changes, layerId } = await insertPart(doc, this.ctx, part, action)
        return { changes, addedLayerId: layerId, reason: `부품 「${part.name}」 ${action.cuts.length > 1 ? `${action.cuts.length}컷` : cut(action.cuts[0].frameId)}에 넣음` }
      }
      case 'editCuts': {
        refuseLockedCuts(action.frameIds)
        const { changes, count, cuts } = await editCuts(doc, this.ctx, action.layerIds, action.frameIds, action.edit, action.area)
        if (changes.length === 0) throw new EditRefusedError('고른 컷에 바뀔 픽셀 없음')
        const word = { recolor: '색 바꿈', move: '옮김', clear: '지움' }[action.edit.kind]
        return { changes, reason: `${cuts > 1 ? `${cuts}컷` : cut(action.frameIds[0])} · ${count}픽셀 ${word}` }
      }
      default:
        return this.rigChangesFor(doc, action, origin)
    }
  }

  /** Each cut's depth order from an ordinary motion plan (by cut position), or none outside a planned motion. */
  private async planOrders(): Promise<Record<string, number>[]> {
    if (rigStageKind(this.stage.stageId) !== 'motion' || !(await exists(settingsPath(this.stage)))) return []
    const rig = (await readMotion(this.stage)).plan?.rig
    return rig && !rig.reconstructed ? rig.poses.map((pose) => pose?.order ?? {}) : []
  }

  private rigLayerOf(doc: PixelDocument): RigPartLayer {
    const layer = findRigLayer(doc)
    if (!layer || !this.partRig()) throw new Error('부위로 움직이는 캐릭터가 아니라 부위를 고칠 수 없습니다')
    return layer
  }

  private async rigChangesFor(doc: PixelDocument, action: Extract<EditorAction, { type: `rig${string}` }>, origin?: DraftOrigin): Promise<Built> {
    const layer = this.rigLayerOf(doc)
    const planNames = bodyPartNames(stageBody(this.asset.meta))
    const name = (partId: string): string => planNames?.[partId] ?? layer.parts.find((p) => p.id === partId)?.name ?? partId
    const kind = rigStageKind(this.stage.stageId)
    const guideState = setupGuideState(this.stage.stageId, origin?.pose)
    switch (action.type) {
      case 'rigGuide':
        return this.changeGuide(doc, layer, action, origin)
      case 'rigPoint': {
        const keepDrawn = action.which !== 'pivot' && kind === 'motion' && (await readMotion(this.stage)).plan.rig?.reconstructed === true
        const moved = `(${action.before.x}, ${action.before.y})에서 (${action.after.x}, ${action.after.y})로 옮김`
        if (action.which === 'both') {
          const syncJoint = partsStageDirection(this.stage.stageId) !== null
          return { changes: setPartJoinedPoint(doc, layer.id, action.partId, { ...action, keepDrawn, syncJoint }), reason: `${name(action.partId)} 붙는 점(도는 점 함께) ${moved}` }
        }
        const changes = setPartPoint(doc, layer.id, action.partId, action.which, { ...action, keepDrawn })
        if (action.join) return { changes, reason: `${name(action.partId)} 도는 점을 붙는 점에 합침` }
        return { changes, reason: `${name(action.partId)} ${eul(action.which === 'anchor' ? '붙는 점' : '도는 점')} ${moved}` }
      }
      case 'rigRepairEnd': {
        const direction = partsStageDirection(this.stage.stageId)
        const skeleton = layer.skeleton
        const part = layer.parts.find(({ id }) => id === action.partId)
        if (!direction || !part || !skeleton?.body) throw new Error('방향 부위에서 고른 부위의 끝점을 다시 맞출 수 있습니다')
        const inputs = origin?.inputs.length ? origin.inputs : (await this.stage.latestVersion())?.inputs ?? []
        const { fit, picture } = await directionPartsInputs(this.asset, inputs, direction)
        const model = skeletonFromModel(fit, skeleton.body, picture)
        const bone = model.bones.find(({ id }) => id === part.joint)
        const currentBone = skeleton.bones.find(({ id }) => id === part.joint)
        if (!bone || !currentBone) throw new Error('고른 부위의 모형 관절이 없습니다')
        // Keep the model's local end offset, with the joint where the person put it.
        const atPivot = (point: { x: number; y: number }) => ({
          x: currentBone.pivot.x + point.x - bone.pivot.x,
          y: currentBone.pivot.y + point.y - bone.pivot.y
        })
        const tip = model.tips[bone.id]
        const before = skeleton.tips[bone.id]
        const tips = tip && before ? { [bone.id]: { before, after: atPivot(tip) } } : {}
        const ends = Object.fromEntries(Object.entries(model.ik).flatMap(([id, chain]) => {
          const current = skeleton.ik[id]
          const lower = chain.bones[1]
          const terminal = bone.parent === lower && chain.end.x === bone.pivot.x && chain.end.y === bone.pivot.y
          if (!current || (!terminal && (lower !== bone.id || model.bones.some((child) => child.parent === lower)))) return []
          return [[id, { before: current.end, after: atPivot(chain.end) }]]
        }))
        return { changes: setJoints(doc, layer.id, { tips, ends }), reason: `${name(part.id)} 끝점 다시 맞춤` }
      }
      case 'rigOrder':
        return { changes: setPartOrder(doc, layer.id, action.partId, action), reason: `${eul(name(action.partId))} ${action.after > action.before ? '앞으로' : '뒤로'}` }
      case 'rigReorder': {
        const reconstructed = kind === 'motion' && (await readMotion(this.stage)).plan.rig?.reconstructed === true
        return { changes: reorderParts(doc, layer.id, action.frameId, action.partId, action.to, action.scope, reconstructed, kind === 'motion'), reason: `${action.scope === 'all' ? '모든 컷' : `컷 ${cutIndex(doc, action.frameId) + 1}`} · ${name(action.partId)} 순서 바꿈` }
      }
      case 'rigResetOrder': {
        const reconstructed = kind === 'motion' && (await readMotion(this.stage)).plan.rig?.reconstructed === true
        const planOrder = (await this.planOrders())[cutIndex(doc, action.frameId)] ?? {}
        return { changes: resetFrameOrder(doc, layer.id, action.frameId, reconstructed, planOrder), reason: `컷 ${cutIndex(doc, action.frameId) + 1} · 부위 순서 되돌림` }
      }
      case 'rigPaint': {
        if (action.dither && !layer.visible) throw new Error('보이는 레이어를 먼저 고르세요')
        const shape = layer.shapes.find((s) => s.id === action.shapeId)
        if (action.finish && kind !== 'motion') throw new Error('기준 그림의 외곽선은 손질 단계에서 그려 주세요')
        const changes = await paintShape(doc, this.ctx, layer.id, action.shapeId, action.cells, { mode: kind === 'parts' ? 'setup' : 'motion', setupFrameId: this.shownFrame(doc), growOutline: action.finish, dither: action.dither, guideState })
        const nameAndCount = `${name(shape?.partId ?? '')} 모양 ${action.cells.length}칸`
        return { changes, reason: action.dither ? `섞기 · ${name(shape?.partId ?? '')} 모양` : action.finish ? `외곽선 그리기 · ${nameAndCount}` : `${nameAndCount} ${action.cells.every(({ after }) => after === null) ? '지움' : '칠함'}` }
      }
      case 'rigFence':
        if (kind !== 'parts') throw new Error('부위 작업본에서 울타리를 적용해 주세요.')
        assertAppliedRigGuides(layer, guideState)
        return { changes: await recutPartFence(doc, this.ctx, layer.id, action.partId, action.shapes, action.includeHidden, action.hiddenPartIds),
          reason: name(action.partId) + ' 울타리로 다시 자르기' }
      case 'rigMoveCells':
        return { changes: await moveCells(doc, this.ctx, layer.id, this.shownFrame(doc), action.to, action.cells, guideState), reason: `칸 ${action.cells.length}개를 ${euro(name(action.to))} 옮김` }
      case 'rigDuplicateShape': {
        const made = duplicateShape(doc, layer.id, action.shapeId, action.name)
        return { changes: made.changes, reason: `모양 ${action.shapeId} 복제 → ${made.shapeId}` }
      }
      case 'rigDeleteShape':
        return { changes: deleteShape(doc, layer.id, action.shapeId), reason: `모양 ${action.shapeId} 지움` }
      case 'rigJoint': {
        const edit = { [action.name]: { before: action.before, after: action.after } }
        const mirror = action.mirror
        if (mirror && mirror.name !== action.name) edit[mirror.name] = { before: mirror.before, after: mirror.after }
        const edits = action.kind === 'pivot' ? { pivots: edit } : action.kind === 'end' ? { ends: edit } : { tips: edit }
        return { changes: setJoints(doc, layer.id, edits), reason: `관절 ${eul(partLabel(action.name, planNames))} (${action.after.x}, ${action.after.y})로 옮김` }
      }
      case 'rigAddWeapon': {
        if (this.stage.stageId !== JOINTS) throw new Error('무기 관절은 관절 단계에서 고칠 수 있습니다')
        if (origin?.pending || documentHash(doc) !== action.expectedHash) throw new StaleStageDraftError(STALE)
        const changes = await withLibraryScope(this.root, () =>
          addRigWeaponChanges({ asset: this.asset, id: JOINTS }, doc, layer, origin, action.arm))
        return { changes, reason: '무기 관절 만들기' }
      }
      case 'rigRamp':
        return { changes: await setRamp(doc, this.ctx, action.name, action.before, action.after), reason: `램프 ${action.name} 고침` }
      case 'rigPose': {
        if (!this.rigBuilder) throw new Error('리그 짓기(Python)가 이 창에 아직 연결되지 않았습니다')
        const now = layer.poses?.[action.frameId]
        const pose: RigPose = { ...(now ?? { world: {}, move: {}, ik: {}, attach: {}, order: {} }), rot: { ...action.rot } }
        const { plan, built } = await this.rigBuilder({ assetId: this.asset.meta.assetId, stageId: this.stage.stageId, document: doc, layerId: layer.id, cuts: [action.frameId], poses: { [action.frameId]: pose } })
        return { changes: await rebuildCuts(doc, this.ctx, { layerId: layer.id, cuts: [action.frameId], plan, built }), reason: `컷 ${cutIndex(doc, action.frameId) + 1} 자세를 다시 지음`, builds: true }
      }
      case 'rigRebuildAll': {
        // Rebuild the requested dirty cuts (or all dirty cuts from the editor menu) with their saved poses in one edit.
        if (!this.rigBuilder) throw new Error('리그 짓기(Python)가 이 창에 아직 연결되지 않았습니다')
        if (action.expectedHash !== undefined && documentHash(doc) !== action.expectedHash) throw new StaleStageDraftError(STALE)
        const cuts = doc.frames.map((f) => f.id).filter((id) =>
          layer.needsRebuild?.includes(id) && (!action.frameIds || action.frameIds.includes(id)))
        if (cuts.length === 0) throw new Error('다시 지을 컷이 없습니다')
        const poses = Object.fromEntries(cuts.map((id): [string, RigPose] => [id, layer.poses?.[id] ?? { world: {}, move: {}, ik: {}, attach: {}, order: {}, rot: {} }]))
        const { plan, built } = await this.rigBuilder({ assetId: this.asset.meta.assetId, stageId: this.stage.stageId, document: doc, layerId: layer.id, cuts, poses })
        return { changes: await rebuildCuts(doc, this.ctx, { layerId: layer.id, cuts, plan, built }), reason: `컷 ${cutNumbers(doc, cuts)} 자세를 다시 지음`, builds: true }
      }
    }
  }

  private async changeGuide(doc: PixelDocument, layer: RigPartLayer, { edit, shape }: EditorGuideAction, origin?: DraftOrigin): Promise<Built> {
    if (this.stage.stageId !== '06-parts') throw new Error('울타리는 기본 자세에서만 고칠 수 있습니다')
    if (edit.kind === 'order') {
      const parts = layer.guides?.groups.find(({ id }) => id === edit.id)?.parts
      if (!parts) throw new Error('고른 울타리가 없습니다')
      const slots = rigSlotIds(layer)
      const members = slots.filter((id) => parts.includes(id))
      if (!members.length) return { changes: [] }
      const edge = edit.delta === 1 ? members.at(-1) : members[0]
      const neighbor = slots[slots.findIndex((id) => id === edge) + edit.delta]
      if (!neighbor) return { changes: [] }
      const order = slots.filter((id) => !parts.includes(id))
      order.splice(order.indexOf(neighbor) + (edit.delta === 1 ? 1 : 0), 0, ...members)

      const ids = layer.parts.map(({ id }) => id)
      const shown = order.filter((id) => ids.includes(id))
      let current = doc
      const changes: EditChange[] = []
      for (const id of edit.delta === 1 ? members.toReversed() : members) {
        const before = ids.indexOf(id)
        const after = shown.indexOf(id)
        if (before < 0 || before === after) continue
        const step = setPartOrder(current, layer.id, id, { before, after })
        ids.splice(before, 1)
        ids.splice(after, 0, id)
        current = afterChanges(current, step)
        changes.push(...step)
      }
      const { index, layer: reordered } = rigLayerAt(current, layer.id)
      const skeletonSlots = reordered.skeleton?.slots
      if (skeletonSlots && rigSlotIds(reordered).some((id, rank) => id !== order[rank])) {
        const ranks = new Map(order.map((id, index) => [id, index]))
        const next = skeletonSlots.toSorted((a, b) => ranks.get(a.id)! - ranks.get(b.id)!)
        changes.push({ type: 'value', path: ['layers', index, 'skeleton', 'slots'], before: skeletonSlots as unknown as JsonValue, after: next as unknown as JsonValue })
      }
      return { changes, reason: edit.delta === 1 ? '울타리 부위를 앞으로' : '울타리 부위를 뒤로' }
    }

    const edits: PartGuideEdit[] = []
    if (edit.kind === 'addGroup' || edit.kind === 'setParts') {
      for (const group of layer.guides?.groups ?? []) {
        if (group.id === edit.id) continue
        const parts = group.parts.filter((id) => !edit.parts.includes(id))
        if (parts.length === group.parts.length) continue
        edits.push(parts.length ? { kind: 'setParts', id: group.id, parts } : { kind: 'deleteGroup', id: group.id })
      }
    }
    edits.push(edit.kind === 'addGroup' ? { ...edit, context: await this.guideContext(doc, layer, origin) } : edit)
    if (shape && edit.kind === 'addGroup') edits.push({ kind: 'addShape', id: edit.id, shape })
    let current = doc
    const changes = edits.flatMap((step) => {
      const changes = guideChanges(current, layer.id, step)
      current = afterChanges(current, changes)
      return changes
    })
    const first = changes[0], last = changes.at(-1)
    return { changes: first && last ? [{ ...first, after: last.after }] : [], reason: '울타리 고침' }
  }

  /**
   * People's edits are worked out on the draft as it is now and saved against that draft's hash. If another
   * writer saves in between, they are worked out again on the new draft, once: layer and palette changes then
   * point at the right layers and colours. Cell edits carry the `before` the person saw, so cells someone else
   * changed first fail that check and are refused as a conflict.
   */
  private async applyHuman(build: (doc: PixelDocument, origin?: DraftOrigin) => Promise<Built>): Promise<string | undefined> {
    return this.own(this.applyHumanOnce(build))
  }

  private async applyHumanOnce(build: (doc: PixelDocument, origin?: DraftOrigin) => Promise<Built>): Promise<string | undefined> {
    for (let attempt = 0; ; attempt++) {
      const { document: doc, origin } = await this.stage.readDraft()
      const { changes, reason, select, builds, addedLayerId, joins, linked } = await build(doc, origin)
      if (changes.length === 0) return
      try {
        const bundle = (await this.stage.saveEdit({ author: 'human', reason, baseHash: documentHash(doc), changes, builds, joins, linked }))?.bundle ?? null
        if (!bundle) return
        this.lastHash = bundle.afterHash
        this.lastOwnEdit = { beforeHash: bundle.beforeHash, afterHash: bundle.afterHash }
        if (addedLayerId) this.madeLayer = { layerId: addedLayerId, editId: bundle.id }
        if (select) this.selected = select
        return addedLayerId
      } catch (error) {
        if (error instanceof StaleStageDraftError && attempt === 0) continue
        if (error instanceof CellsChangedError) throw new ConflictError('편집 충돌 · 다른 창이나 AI가 같은 픽셀을 먼저 고침', { cause: error })
        throw error
      }
    }
  }

  async undo(): Promise<string | null> {
    const bundle = await this.own(this.stage.undo().then((done) => {
      if (done) this.lastHash = done.beforeHash
      return done
    }))
    return bundle ? `되돌림: ${whoLabel(bundle.author)} · ${bundle.reason}` : null
  }

  async redo(): Promise<string | null> {
    const bundle = await this.own(this.stage.redo().then((done) => {
      if (done) this.lastHash = done.afterHash
      return done
    }))
    return bundle ? `다시 함: ${whoLabel(bundle.author)} · ${bundle.reason}` : null
  }

  /** 성공 연출: whether its confirmed cuts are from an older picture, and why it cannot be confirmed. One cut takes confirmed cuts out. */
  private async propAnimation(doc: PixelDocument, latest: VersionFile<PixelDocument> | null) {
    const source = await new StageStore<PixelDocument>(this.asset, PROP_FINISH_STAGE).latestVersion()
    const made = !!latest && latest.document.frames.length > 1
    const count = doc.frames.length
    return {
      stale: made && !!source && !await onSamePicture(this.asset, latest.inputs, source),
      takeOut: made && count === 1,
      why: count === 1 && !made ? PROP_ANIMATION_CUTS_WHY : doc.width * count > PROP_ANIMATION_MAX_SHEET ? propAnimationTooWide(doc.width) : null
    }
  }

  /** Only a person confirms; the caller asks first. `seenHash` is the draft shown when they were asked. */
  /** What confirming changes besides this stage, for the question before it. */
  async commitNote(): Promise<string> {
    if (this.stage.stageId !== LAYERS_STAGE) return ''
    const { nextTouch } = await layersView(await stageContext({ root: this.root, assetId: this.asset.meta.assetId, stageId: LAYERS_STAGE }), await this.stage.readDraft())
    return nextTouch === null ? '' : `${nextTouchWords(nextTouch)}\n\n`
  }

  async commit(seenHash: string): Promise<number> {
    try {
      if (isItemAnimationStage(this.stage.stageId)) return await graphLock(this.asset, async () => {
        const current = await openAsset(this.asset.lib, this.asset.meta.assetId)
        const source = await new StageStore<PixelDocument>(this.asset, ITEM_FINISH_STAGE).latestVersion()
        if (!source || itemAnimationStage(source.version, current.meta.finish) !== this.stage.stageId) throw new ConflictError(ITEM_ANIMATION_SOURCE_WHY)
        const pin = itemAnimationInput(this.asset, source)
        const version = await this.stage.commitVersion('human', [pin], seenHash, (draft) => {
          if (!matchesItemAnimationInput(draft.origin?.inputs ?? [], pin)) throw new ConflictError(ITEM_ANIMATION_SOURCE_WHY)
          if (draft.document.frames.length < 2) throw new Error(ITEM_ANIMATION_CUTS_WHY)
        })
        return version.version
      })
      if (this.stage.stageId === PROP_ANIMATION_STAGE) return await graphLock(this.asset, async () => {
        const source = await new StageStore<PixelDocument>(this.asset, PROP_FINISH_STAGE).latestVersion()
        const draft = await this.stage.readDraft()
        if (!source || !await onSamePicture(this.asset, draft.origin?.inputs, source)) throw new ConflictError(PROP_ANIMATION_MOVED)
        const { why } = await this.propAnimation(draft.document, await this.stage.latestVersion())
        if (why) throw new Error(why)
        return (await this.stage.commitVersion('human', [versionRef(this.asset, source)], seenHash)).version
      })
      if (this.stage.stageId === LAYERS_STAGE) {
        await confirmLayers(await stageContext({ root: this.root, assetId: this.asset.meta.assetId, stageId: LAYERS_STAGE }), seenHash)
        const version = await this.stage.latestVersion()
        if (version === null) throw new Error('확정한 판을 읽지 못했습니다')
        return version.version
      }
      return (await this.stage.commitVersion('human', [], seenHash)).version
    } catch (error) {
      if (error instanceof CommitRefusedError) throw new ConflictError(error.message)
      throw error
    }
  }

  /** Calls `onOutside` when draft.json changes and the change did not come from this session's last view. */
  watch(onOutside: () => void): void {
    this.watcher?.close()
    this.watcher = watchFolder(this.stage.dir, '', (name) => {
      if (name !== 'draft.json') return
      if (this.timer) clearTimeout(this.timer)
      this.timer = setTimeout(() => void this.checkOutside(onOutside), 150)
    }, (error) => console.warn('단계 폴더를 감시하지 못했습니다', error))
  }

  /** Runs one of this session's own saves; `save` sets `lastHash` itself, before the watcher looks again. */
  private async own<T>(save: Promise<T>): Promise<T> {
    // The save's own step is taken as seen before the watcher may look (a step of linked files only changes no picture).
    const done = save.finally(async () => { this.lastTop = await this.stage.readDraft().then(historyTop, () => this.lastTop) })
    this.saving = done
    try {
      return await done
    } finally {
      if (this.saving === done) this.saving = null
    }
  }

  private async checkOutside(onOutside: () => void): Promise<void> {
    try {
      while (this.saving) await this.saving.catch(() => undefined)
      const draft = await this.stage.readDraft()
      const top = historyTop(draft)
      if (documentHash(draft.document) === this.lastHash && top === this.lastTop) return
      this.lastTop = top
      onOutside()
    } catch {
      // draft.json is replaced by rename; a read in between can fail. The next event reads it again.
    }
  }

  close(): void {
    this.watcher?.close()
    this.watcher = null
    if (this.timer) clearTimeout(this.timer)
  }
}

function celDither(cel: Cel | undefined, width: number, height: number): number[] | undefined {
  return cel && placeDither(cel.dither, cel.x, cel.y, width, height)
}
