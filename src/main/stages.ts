import { listRigConfigurations, switchRigConfiguration } from '../core/stages/rigConfigurations'
import { runService } from './runner/service'
import { isBoxWall } from '../shared/tileKinds'
import { CodedError } from '../core/errorCauses'
import { libraryExitSets } from '../core/kinds/exitSets'
import { captureError, handleErrorIpc } from './errorJournal'
import { readPendingTiles, savePendingTiles } from '../core/stages/pendingTiles'
import { editTileWorkspace, readTileWorkspace } from '../core/stages/tileWorkspace'
import { readTestMap, saveTestMap, testMapUnderlays } from '../core/kinds/tileTestMap'
import { readEdgeShape, removeEdgeShape, saveEdgeShape } from '../core/kinds/tileEdgeShape'
import { acceptEdgeResult, askEdge, checkEdgeResult, dropEdgeResult, fixEdgeResult, readEdgeAsk, readEdgeReceived, restoreEdgeResult, saveEdgePrep, takeAppShape } from '../core/stages/edgePieces'
import type { EdgeFix } from '../shared/tileEdgeAsk'
import type { TileEdgeFile } from '../shared/tileEdgeShape'
import type { TestMapFile } from '../shared/tileTestMap'
import { importBaseDeco, readBaseMap, saveBaseMap } from '../core/kinds/tileBaseMap'
import type { BaseMapFile } from '../shared/tileBaseMap'
import type { PendingTileEdits, TileWorkspaceEdit } from '../shared/tileWorkspace'
import { confirmDesignTask, previewDesign, previewKindDesign } from '../core/stages/designPreview'
import { actDesignRedraw, readDesignRedraw, readDesignReference } from '../core/stages/designRedraw'
import { actPixelTask, confirmPixelTask, requestTaskCleanupAdvice } from '../core/stages/taskCleanup'
import { hasSavedBlocks } from '../core/stages/blocks'
import { codexCleanupJudge } from './runner/runner'
import { confirmPoseTask, poseStages, preparePose, previewPoseKeep } from '../core/stages/poseTaskWork'
import { readCharacterTasks, restoreVersionAsDraft } from '../core/stages/characterTasks'
import { addDesignRender, addErasedCandidate, listStagesReadOnly, openStageReadOnly, unpickCandidate } from '../core/stages/state'
import { CHARACTER_TASK_IPC, POSE_CUT_CANCELLED, type CharacterTaskTarget, type CharacterTasksResult, type CharacterTasksView, type RestoreTaskRequest, type ConfirmTaskRequest, type ConfirmTaskResult, type DesignPreviewRequest, type CleanupAdviceRequest, type PixelConfirmNext, type PixelTaskAction, type PosePrepareRequest } from '../shared/characterTasks'
import { rebuildTileset, TILESET_REBUILD_STAGES } from '../core/stages/rebuildTileset'
import { resizePropCanvas } from '../core/stages/propResize'
import type { PropCanvasSide, PropCanvasSize } from '../shared/propCanvas'
import { listCharacterTodos } from '../core/stages/characterTodos'
import { changeTileVariant, previewTileTransform, transformTile } from '../core/stages/tileEdits'
import type { TileTransform } from '../shared/tileKinds'
import type { ConfirmNote, PictureSetPick } from '../shared/assetInputs'
import { watch, type FSWatcher } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, type WebContents } from 'electron'
import { exists, readJson, writeJsonAtomic } from '../core/fsx'
import { openAsset } from '../core/asset'
import { documentHash, StageStore } from '../core/stage'
import { LookOnlyBlobs } from '../core/blobs'
import { assetOutput, readAssetInputs, readAssetOutput, wallMaterialPattern } from '../core/stages/assetInputs'
import { pngUrl } from '../core/stages/pictures'
import { importPictureSet } from '../core/methods/pictureSet/import'
import { libraryPaths, listAssetIds, listProfiles, openLibrary } from '../core/library'
import { previewTilePalette, probePixelGrid } from '../core/stages/runs'
import { readLibraryCheckDefaults, writeLibraryCheckDefaults } from '../core/checkSettings'
import { passRigLook } from '../core/stages/rigLook'
import { setRigWeapon, type RigWeaponRequest } from '../core/stages/rigWeapon'
import {
  addDirections, addMannequin, addPartRig, assetCheckSettings, setAssetCheckSettings, chooseUpstream, confirmStage, createCharacter, defaultsFor,
  openStage, pickCandidate, setAssetFinish, setFinish, setLayered, setOutline, skipClean, undoFinish, type PrepareStageOptions
} from '../core/stages'
import { modelProblem, RUN_TOOLS, type AnyRunView, type PixelLogicalSize, type RunAcceptRequest, type RunActResult, type RunResult, type RunStartRequest, type RunView } from '../shared/runs'
import type { DirectionSetName } from '../shared/rig'
import { RIG_CONFIGURATIONS_IPC, STAGE_SETUP_IPC, type AixelStageSetupApi, type StageSettings, type StageSettingsView } from '../shared/stageSetup'
import { findTool, listAccounts, toolEnv, withAccount } from './runner/executable'
import { resizeLayerPicture } from '../core/layerPictureSize'
import { applyLayerPicture, drawLayerPictures, layerPictureReference, pictureLayer } from '../core/ai/layerPictures'
import { currentLayerPictureRun, layerPictureRunIdPattern, newLayerPictureRunId, readLayerPictureRuns, saveLayerPictureRun, verifyLayerPictureSelection } from '../core/ai/layerPictureRuns'
import { effectMethodFor } from '../core/effectAssets'
import { hashJson } from '../core/hash'
import { characterMannequinReference, CLEAN, DESIGN, PIXEL, TOUCH, stageAsset } from '../core/stages/character'
import { libraryDesignPreview, listLibraryDesigns } from '../core/stages/libraryDesigns'
import { remakeWithCurrentProfile } from '../core/stages/remakeCharacter'
import { framePng } from '../core/kinds/run'
import type { PixelDocument } from '../core/methods/pixel/document'
import type { LayerPictureHistory, LayerPicturePaint, LayerPictureRequest, LayerPictureResize, LayerPictureResult, LayerPictureSelection } from '../shared/layered/pictureRequests'
import { createKindAsset, pictureStageOf, readTileRequest } from '../core/stages/kinds'
import { EFFECT_FRAMES_STAGE, PROP_FINISH_STAGE, PROP_LAYERS_STAGE, type KindAssetRequest, type KindFinish } from '../shared/kinds'
import type { LayeredDoc } from '../shared/layered/types'
import { putTileMotionPattern, setTileMotion, setTilesetMotion, takeMaterialPattern, tileMotionPictureJob } from '../core/stages/tileMotion'
import { setPropState } from '../core/stages/propStates'
import { readTilesetQuarterSides, setTilesetQuarterSides } from '../core/stages/tilesetQuarterSides'
import type { TileMotion } from '../shared/tileKinds'
import { ADD_DIRECTIONS_IPC, ADD_MANNEQUIN_IPC, ADD_PART_RIG_IPC, PASS_RIG_LOOK_IPC, RIG_WEAPON_IPC, STAGE_IPC, DESIGN_REDRAW_IPC, type DesignRedrawAction, type KindDesignPreviewRequest, type KindDesignTake, type PassRigLookRequest, type AixelStagesApi, type StageResult, type StageTarget, type StageView, type TilesetRebuildPaletteChoice, type UpstreamChoice } from '../shared/stages'
import { prepareEffectWorkspace, setCutDurations, setEffectCutMark, shrinkEffectCuts, turnEffectCut } from '../core/effectFrames'
import type { EffectCutMarks } from '../shared/effectStage'
import { rigChainBehind, runRigChain } from '../core/stages/rigChain'
import { RESTART_RUN_STAGES, RIG_CHAIN_IPC, type RigChainRequest, type RigChainRunResult, type RigChainStage } from '../shared/rigChain'
import { MANNEQUIN_STAGE } from '../shared/mannequin'
import { wordJosa } from '../shared/korean'
import { checkPython, findPython, pythonInstallCommand } from '../core/pythonSetup'

/** W60l: the script stages whose 「다시 시작」 runs right away. */

type AssetTarget = Omit<StageTarget, 'stageId'>

interface StageRuns {
  start(request: RunStartRequest): Promise<RunActResult>
  active(target: StageTarget): RunView | null
  settled(runId: string): Promise<AnyRunView | null>
  result(runId: string): Promise<RunResult | null>
  accept(request: RunAcceptRequest): Promise<RunActResult>
}

let runs: StageRuns | null = null
export function configureStageRuns(service: StageRuns): void {
  runs = service
}

const settingsPath = (): string => join(app.getPath('userData'), 'stage-settings.json')
const defaultSettings: StageSettings = {
  // The stored value 'python3' has represented automatic discovery since before the rule file.
  pythonPath: 'python3', pythonAutomatic: true, agyDraw: true, defaultTool: 'codex',
  runDefaults: { claude: { account: null, model: null }, codex: { account: null, model: null }, agy: { model: null } }
}
let pythonProbe: { path: string; result: ReturnType<typeof checkPython> } | undefined
let startupPython: Promise<{ path?: string; problem?: string }> | undefined

function readRunDefaults(value: Partial<StageSettings>['runDefaults']): StageSettings['runDefaults'] {
  const read = (tool: 'claude' | 'codex') => {
    const account = value?.[tool]?.account
    const model = value?.[tool]?.model
    return {
      account: typeof account === 'string' ? account.trim() || null : null,
      model: typeof model === 'string' ? model.trim() || null : null
    }
  }
  const agyModel = value?.agy?.model
  return { claude: read('claude'), codex: read('codex'), agy: { model: typeof agyModel === 'string' ? agyModel.trim() || null : null } }
}

function settingsView(settings: StageSettings): StageSettingsView {
  return {
    ...settings,
    accounts: {
      claude: listAccounts('claude', undefined, settings.runDefaults.claude.account),
      codex: listAccounts('codex', undefined, settings.runDefaults.codex.account)
    }
  }
}

async function readSettings(): Promise<StageSettings> {
  const file = settingsPath()
  if (!(await exists(file))) return { ...defaultSettings }
  const saved = await readJson(file) as Partial<StageSettings>
  const pythonPath = typeof saved.pythonPath === 'string' ? saved.pythonPath : defaultSettings.pythonPath
  return {
    pythonPath, pythonAutomatic: pythonPath === defaultSettings.pythonPath && saved.pythonAutomatic !== false,
    // M12e: on unless turned off. The earlier `agyDesign` (01 only, off unless turned on) is not read.
    agyDraw: saved.agyDraw !== false,
    defaultTool: saved.defaultTool && RUN_TOOLS.includes(saved.defaultTool) ? saved.defaultTool : defaultSettings.defaultTool,
    runDefaults: readRunDefaults(saved.runDefaults)
  }
}

async function activePythonPath({ pythonPath: path, pythonAutomatic }: StageSettings, requireDiscovery = false): Promise<string> {
  if (!pythonAutomatic) return path
  const discovery = await discoverPython()
  if (requireDiscovery && discovery?.problem) throw new Error(discovery.problem)
  return discovery?.path ?? path
}

export async function getSettings(requireDiscovery = true): Promise<StageSettings> {
  const settings = await readSettings()
  return { ...settings, pythonPath: await activePythonPath(settings, requireDiscovery) }
}

function probePython(path: string): ReturnType<typeof checkPython> {
  pythonProbe = { path, result: checkPython(path) }
  return pythonProbe.result
}

function discoverPython(): NonNullable<typeof startupPython> {
  return startupPython ??= findPython(undefined, app.getAppPath()).then((found) => {
    pythonProbe ??= { path: found.path, result: Promise.resolve(found.status) }
    if (!found.status.ok) console.warn(found.status.error)
    return { path: found.path }
  }).catch((error: unknown) => {
    console.warn('Python 설정을 읽을 수 없습니다', error)
    return { problem: messageOf(error) }
  })
}

export async function getStageRunOptions(request?: RunStartRequest): Promise<PrepareStageOptions> {
  return { ...await getSettings(), resourceRoot: app.getAppPath(), inputVersion: request?.inputVersion }
}

export async function getExportOptions(): Promise<{ resourceRoot: string; pythonPath?: string }> {
  const { pythonPath, pythonAutomatic } = await readSettings()
  return { resourceRoot: app.getAppPath(), pythonPath: pythonAutomatic ? undefined : pythonPath }
}

function withRun(root: string, stage: StageView): StageView {
  const run = runs?.active({ root, assetId: stage.assetId, stageId: stage.def.id })
  if (!run) return stage
  return {
    ...stage,
    state: stage.state === 'upstream-changed' ? stage.state : run.state === 'done' ? 'review' : 'working',
    activeRunId: run.runId,
    ...(run.task.kind === 'body' ? { confirmWhyWithoutBodyRun: stage.confirmWhy } : {}),
    confirmWhy: run.state === 'done' ? '실행 결과를 받아들이거나 버린 뒤 확정해 주세요.' : '이 단계의 실행이 끝난 뒤 확정해 주세요.'
  }
}

const libraryRoots = new WeakMap<WebContents, string | null>()
const observingWindows = new WeakSet<WebContents>()
const watchers = new Map<string, { watcher: FSWatcher; senders: Set<WebContents>; schedule: () => void; root: string; todos: () => void; tileset?: boolean }>()
const assetKey = ({ root, assetId }: AssetTarget): string => libraryPaths.asset(resolve(root), assetId)

function listScreenStages(target: AssetTarget) {
  return listStagesReadOnly(target, true)
}

function releaseAssets(sender: WebContents, keepRoot?: string | null): void {
  for (const [key, entry] of watchers) {
    if (entry.root === keepRoot || !entry.senders.delete(sender) || entry.senders.size) continue
    entry.watcher.close()
    watchers.delete(key)
  }
}

function observeAsset(sender: WebContents, target: AssetTarget, tileset = false): void {
  // A read can finish after this window has switched libraries.
  const root = libraryRoots.get(sender)
  if (sender.isDestroyed() || (root !== undefined && root !== resolve(target.root))) return
  const key = assetKey(target)
  let entry = watchers.get(key)
  if (!entry) {
    let timer: NodeJS.Timeout | undefined
    let revision = 0
    const senders = new Set<WebContents>()
    const schedule = (): void => {
      const current = ++revision
      clearTimeout(timer)
      timer = setTimeout(() => {
        void listScreenStages(target).then(({ stages }) => {
          if (current !== revision) return
          for (const receiver of senders) {
            if (receiver.isDestroyed()) continue
            for (const stage of stages) receiver.send(STAGE_IPC.changed, withRun(target.root, stage))
          }
        }).catch((error: unknown) => console.warn('단계 상태를 갱신하지 못했습니다', error))
      }, 80)
    }
    let referenceTimer: NodeJS.Timeout | undefined
    const referenceChanged = (): void => {
      clearTimeout(referenceTimer)
      referenceTimer = setTimeout(() => {
        for (const receiver of senders) {
          if (!receiver.isDestroyed()) receiver.send(STAGE_IPC.designReferenceChanged, target)
        }
      }, 80)
    }
    let todoTimer: NodeJS.Timeout | undefined
    const todos = (): void => {
      clearTimeout(todoTimer)
      todoTimer = setTimeout(() => {
        for (const receiver of senders) {
          if (!receiver.isDestroyed()) receiver.send(STAGE_IPC.characterTodosChanged, target)
        }
      }, 80)
    }
    const watcher = watch(key, { recursive: true, persistent: false }, (_event, file) => {
      const path = file?.replaceAll('\\', '/')
      if (!path) return
      const scopedPath = path.replace(/^rig-configurations\/[1-9]\d*\//, '')
      const stageChanged = /^stages\/[^/]+\/(draft\.json|next-input\.json|candidates\.json|\.pixel-cleanup\.json|versions\/v\d+\.json|exported\/v\d+\.json)$/.test(scopedPath)
      // meta.json too: a push read before a setting was saved (보낼 때 외곽선 after a send) must not be the last one.
      // W79 리뷰 3: design-redraw.json too, so a 다시 그리기 that ends while its screen was left reaches the screen opened again.
      if ((stageChanged && scopedPath.startsWith('stages/01-design/')) || scopedPath === 'design-redraw.json') referenceChanged()
      if (stageChanged || path === 'meta.json' || scopedPath === '.design-handoff.json' || scopedPath === '.design-sizes.json' || scopedPath === 'design-redraw.json') schedule()
      if (stageChanged || path === 'meta.json' || /^stages\/[^/]+\/((?:motion|look|look-accepted)\.json|(checks|rig-checks|reviews|pose-reviews)\/[^/]+\.json)$/.test(scopedPath)) todos()
    })
    watcher.on('error', (error) => {
      watcher.close()
      watchers.delete(key)
      console.warn('단계 폴더를 감시하지 못했습니다', error)
    })
    entry = { watcher, senders, schedule, root: resolve(target.root), todos }
    watchers.set(key, entry)
  }
  if (tileset) entry.tileset = true
  entry.senders.add(sender)
  if (observingWindows.has(sender)) return
  observingWindows.add(sender)
  // The library watches multiple rows at once. Release this window's subscriptions together.
  sender.once('destroyed', () => releaseAssets(sender))
}

/** A library motion's new version: open characters' 할 일 read it for 「손으로 놓은 컷」 rows, outside their own folder. */
export function notifyLibraryMotionChanged(root: string): void {
  for (const entry of watchers.values()) if (entry.root === resolve(root)) entry.todos()
}

export function notifyStageChanged(target: AssetTarget): void {
  watchers.get(assetKey(target))?.schedule()
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

async function act(target: StageTarget, operation: () => Promise<StageView>, message: () => string | null = () => null, readBack = openStage): Promise<StageResult> {
  try {
    const stage = await operation()
    // Discard watcher reads of the previous design selection, effect draft or finish values before the renderer uses this reply.
    if (target.stageId === EFFECT_FRAMES_STAGE || target.stageId === DESIGN || stage.kindPanel?.finish) notifyStageChanged(target)
    return { ok: true, stage: withRun(target.root, stage), message: message() }
  } catch (error) {
    captureError(error)
    const stage = await readBack(target).then((view) => withRun(target.root, view), () => null)
    return { ok: false, error: messageOf(error), stage }
  }
}

async function layerPictureDraft(target: StageTarget, seenHash?: string) {
  const asset = await stageAsset(target)
  if (target.stageId !== PROP_LAYERS_STAGE || asset.meta.method !== 'pixel' ||
    (asset.meta.kind !== 'prop' && await effectMethodFor(asset) !== 'layers')) {
    throw new Error('소품이나 이펙트의 레이어 편집 단계에서 그림을 넣어 주세요.')
  }
  const store = new StageStore<PixelDocument & { layered?: LayeredDoc | null }>(asset, target.stageId)
  const draft = await store.readDraft()
  const { document } = draft
  const basis = { assetId: asset.meta.assetId, stageId: target.stageId, documentHash: documentHash(document), revision: hashJson(draft) }
  if (seenHash !== undefined && basis.documentHash !== seenHash) throw new Error('작업본이 바뀌었습니다. 최신 작업본에서 다시 열어 주세요.')
  if (!document.layered) throw new Error('레이어 문서를 먼저 열어 주세요.')
  return { asset, store, document, layered: document.layered, basis }
}

function layerPictureGuard(target: StageTarget, revision: string) {
  return async () => {
    if ((await layerPictureDraft(target)).basis.revision !== revision) {
      throw new Error('작업본 편집 이력이 바뀌었습니다. 최신 작업본에서 다시 열어 주세요.')
    }
  }
}

async function confirm(target: StageTarget, hash: string, note?: ConfirmNote | null, pixelization?: KindDesignTake): Promise<StageResult> {
  let message: string | null = null
  return act(target, async () => {
    const active = runs?.active(target)
    if (active) throw new Error('이 단계의 실행 결과를 처리한 뒤 확정해 주세요.')
    const stage = await confirmStage(target, hash, note, pixelization)
    if (stage.def.kindPanel === 'material') {
      for (const entry of watchers.values()) if (entry.tileset && entry.root === resolve(target.root)) entry.schedule()
    }
    if (!stage.def.autoNext) return stage
    const nextTarget = { ...target, stageId: stage.def.autoNext }
    try {
      if (!runs) throw new Error('실행기를 열면 정리를 실행할 수 있습니다.')
      const next = await openStage(nextTarget)
      const queued = await runs.start({
        target: nextTarget, task: { kind: 'stage' },
        worker: { type: 'app', job: 'script', name: next.def.label },
        seenDraftHash: next.draft?.documentHash ?? null
      })
      message = queued.ok ? '정리를 대기열에 넣었습니다.' : `픽셀은 확정했습니다. 정리를 대기열에 넣지 못했습니다. ${queued.error}`
    } catch (error) {
      message = `픽셀은 확정했습니다. 정리를 대기열에 넣지 못했습니다. ${messageOf(error)}`
    }
    return stage
  }, () => message)
}

/** W66 U14: refused while a 정리 run goes or waits (the screen throws its result away first). */
function skipCleanStage(target: StageTarget): Promise<StageResult> {
  return act(target, async () => {
    if (runs?.active(target)) throw new Error('정리 실행 결과를 버린 뒤 넘겨 주세요.')
    return skipClean(target)
  }, () => '정리 없이 픽셀 판을 그대로 정리 판으로 확정했습니다. 손질 단계에서 칸을 직접 고칩니다.')
}

async function taskResult(target: AssetTarget, operation: () => Promise<CharacterTasksView>): Promise<CharacterTasksResult> {
  try {
    const view = await operation()
    const stages = view.stages.map((stage) => withRun(target.root, stage))
    return { ok: true, view: { ...view, stages, tasks: view.tasks.map((task) => {
      const active = stages.find(({ def, activeRunId }) => task.stageIds.includes(def.id) && activeRunId)
      return active ? { ...task, confirmWhy: active.confirmWhy, confirmHash: null } : task
    }) } }
  } catch (error) {
    captureError(error)
    return { ok: false, error: messageOf(error) }
  }
}

async function layerPictureTool(account: string | null) {
  try {
    const located = await findTool('codex')
    if ('problem' in located) throw new CodedError(located.problem, located.code)
    return { located, env: withAccount('codex', account, await toolEnv(located.path)) }
  } catch (error) {
    captureError(error, { target: { tool: 'codex', account: account ?? undefined } })
    throw error
  }
}

export function registerStageIpc(): void {
  handleErrorIpc(STAGE_IPC.designReference, '고른 시안 불러오기', 'read-failed',
    async (event, target: Pick<StageTarget, 'root' | 'assetId'> & { stageId?: string }) => {
      const picture = await readDesignReference(target)
      observeAsset(event.sender, target)
      return picture
    })
  handleErrorIpc(STAGE_IPC.read, '작업 불러오기', 'read-failed', (event, target: StageTarget) => act(target, async () => {
    const stage = await openStageReadOnly(target)
    observeAsset(event.sender, target)
    return stage
  }, undefined, openStageReadOnly))
  handleErrorIpc(CHARACTER_TASK_IPC.read, '작업 불러오기', 'read-failed', (event, target: AssetTarget) => taskResult(target, async () => {
    const asset = await stageAsset(target)
    if (asset.meta.kind === 'character' && asset.meta.method === 'pixel' &&
        (await readAssetInputs(asset)).some(({ slot }) => slot === 'design')) {
      await openStage({ ...target, stageId: DESIGN })
    }
    const view = await readCharacterTasks(target)
    if (view.stages.length) observeAsset(event.sender, target)
    return view
  }))
  ipcMain.handle(CHARACTER_TASK_IPC.unpickCandidate, (_event, target: StageTarget, candidateId: string) =>
    act(target, () => unpickCandidate(target, candidateId), undefined, openStageReadOnly)
  )
  ipcMain.handle(CHARACTER_TASK_IPC.restoreVersionAsDraft, (_event, target: CharacterTaskTarget, request: RestoreTaskRequest) =>
    taskResult(target, () => restoreVersionAsDraft(target, request))
  )
  // W79: 남길 특징, 다시 그리기 상태와 화풍 판 바꾸기 (디자인 고르기).
  ipcMain.handle(DESIGN_REDRAW_IPC.preview, async (_event, target: StageTarget, request: KindDesignPreviewRequest) => {
    try {
      return { ok: true, view: await previewKindDesign(target, request, await getStageRunOptions()) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(DESIGN_REDRAW_IPC.read, '작업 불러오기', 'read-failed', async (_event, target: StageTarget) => {
    try {
      return { ok: true, view: await readDesignRedraw(target) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(DESIGN_REDRAW_IPC.act, '작업 저장', 'ipc-rejected', async (_event, target: StageTarget, action: DesignRedrawAction) => {
    try {
      return { ok: true, view: await actDesignRedraw(target, action) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(CHARACTER_TASK_IPC.designPreview, async (_event, target: StageTarget, request: DesignPreviewRequest) => {
    try {
      return { ok: true, view: await previewDesign(target, request, await getStageRunOptions()) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  const pixelStages = [PIXEL, CLEAN, TOUCH]
  const pixelIdle = (target: CharacterTaskTarget) => {
    if (pixelStages.some((stageId) => runs?.active({ ...target, stageId }))) {
      throw new Error('실행 결과를 먼저 처리해 주세요.')
    }
  }
  const advising = new Set<string>()
  ipcMain.handle(CHARACTER_TASK_IPC.pixelAction, (_event, target: CharacterTaskTarget, action: PixelTaskAction) =>
    taskResult(target, async () => {
      await actPixelTask(target, action, await getStageRunOptions(), () => pixelIdle(target))
      return readCharacterTasks(target)
    })
  )
  ipcMain.handle(CHARACTER_TASK_IPC.requestCleanupAdvice, (_event, target: CharacterTaskTarget, request: CleanupAdviceRequest) =>
    taskResult(target, async () => {
      const { dir } = await stageAsset(target)
      pixelIdle(target)
      if (advising.has(dir)) throw new Error('이 픽셀 원본의 정리 추천을 받고 있습니다.')
      advising.add(dir)
      try {
        await requestTaskCleanupAdvice(target, request, (cwd) => codexCleanupJudge(request.choice, cwd))
      } finally {
        advising.delete(dir)
      }
      return readCharacterTasks(target)
    })
  )
  const poseIdle = (target: CharacterTaskTarget) => {
    if (poseStages.some((stageId) => runs?.active({ ...target, stageId }))) throw new Error('실행 결과를 먼저 처리해 주세요.')
  }
  const poseCutKey = ({ root, assetId }: CharacterTaskTarget) => JSON.stringify([resolve(root), assetId])
  const cutting = new Map<string, { sender: WebContents; controller: AbortController; finished: boolean }>()
  ipcMain.handle(CHARACTER_TASK_IPC.cancelPoseCut, (event, target: CharacterTaskTarget) => {
    const cut = cutting.get(poseCutKey(target))
    if (!cut || cut.finished || cut.controller.signal.aborted || cut.sender !== event.sender || target.taskId !== 'pose') return false
    cut.controller.abort(new Error(POSE_CUT_CANCELLED))
    return true
  })
  ipcMain.handle(CHARACTER_TASK_IPC.previewPoseKeep, async (_event, target: CharacterTaskTarget, sourceHash: string) => {
    try {
      return { ok: true, view: await previewPoseKeep(target, sourceHash, await getStageRunOptions(), () => {
        if (cutting.has(poseCutKey(target))) throw new Error('자르는 중입니다.')
        poseIdle(target)
      }) }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(CHARACTER_TASK_IPC.preparePose, '자세 계산', 'ipc-rejected', async (event, target: CharacterTaskTarget, request: PosePrepareRequest) => {
    const key = poseCutKey(target)
    if (cutting.has(key)) return { ok: false, error: '자르는 중입니다.' }
    const controller = request.kind === 'calculate' && request.guideHash !== undefined && request.decision?.kind !== 'cancel'
      ? new AbortController() : null
    const cut = controller ? { sender: event.sender, controller, finished: false } : null
    if (cut) cutting.set(key, cut)
    try {
      let message: string | undefined
      const result = await taskResult(target, async () => {
        const options = await getStageRunOptions()
        message = await preparePose(target, request, controller ? { ...options, signal: controller.signal } : options, () => poseIdle(target), captureError)
        if (cut) cut.finished = true
        return readCharacterTasks(target)
      })
      if (result.ok) return { ...result, message }
      if (controller?.signal.aborted) return { ok: false, error: messageOf(controller.signal.reason) }
      return result
    } finally {
      if (controller) cutting.delete(key)
    }
  })
  handleErrorIpc(CHARACTER_TASK_IPC.confirmTask, '확정', 'ipc-rejected', async (_event, target: CharacterTaskTarget, request: ConfirmTaskRequest): Promise<ConfirmTaskResult> => {
    let message: string | undefined
    let handedOff: boolean | undefined
    let pixelNext: PixelConfirmNext | undefined
    const result = await taskResult(target, async () => {
      if (target.taskId === 'pixel') {
        message = (await confirmPixelTask(target, request, () => pixelIdle(target))).message ?? undefined
        const view = await readCharacterTasks(target)
        if (!view.tasks.some(({ id }) => id === 'pose')) return view
        const prepared = view.stages.filter(({ draft, versions }) => draft || versions.length)
        const [, joints, parts] = poseStages
        if (prepared.some(({ def }) => def.id === joints || def.id === parts)) pixelNext = 'pose'
        else if (view.graph.stages.some(({ id }) => id === MANNEQUIN_STAGE) &&
          !prepared.some(({ def }) => def.id === MANNEQUIN_STAGE) && !await hasSavedBlocks(await stageAsset(target))) pixelNext = 'blocks'
        return view
      }
      if (target.taskId === 'pose') {
        message = (await confirmPoseTask(target, request, () => poseIdle(target))).message ?? undefined
        return readCharacterTasks(target)
      }
      if (target.taskId !== 'design') throw new Error('이 일은 기존 단계에서 확정해 주세요.')
      const confirmed = await confirmDesignTask(target, request, await getStageRunOptions(), () => {
        if ([DESIGN, PIXEL].some((stageId) => runs?.active({ ...target, stageId }))) {
          throw new Error('실행 결과를 처리한 뒤 확정해 주세요.')
        }
      })
      message = confirmed.message
      handedOff = confirmed.handedOff
      return readCharacterTasks(target)
    })
    return result.ok ? { ...result, ...(message ? { message } : {}), ...(handedOff === undefined ? {} : { handedOff }),
      ...(pixelNext ? { pixelNext } : {}) } : result
  })
  const layerPictureRequests = new Map<string, { owner: number; abort: AbortController; finished: boolean }>()
  ipcMain.handle(STAGE_IPC.cancelLayerPictures, (event, id: string): boolean => {
    const active = layerPictureRequests.get(id)
    if (!active || active.finished || active.owner !== event.sender.id) return false
    active.abort.abort(new Error('그림 요청을 취소했습니다.'))
    return true
  })
  handleErrorIpc(STAGE_IPC.requestLayerPictures, '그림 요청', 'ipc-rejected', async (event, target: StageTarget, hash: string, request: LayerPictureRequest): Promise<LayerPictureResult> => {
    const id = request.runId ?? newLayerPictureRunId()
    if (!layerPictureRunIdPattern.test(id) || layerPictureRequests.has(id)) return { ok: false, error: '이미 사용 중인 그림 요청 번호입니다.' }
    const abort = new AbortController()
    const active = { owner: event.sender.id, abort, finished: false }
    layerPictureRequests.set(id, active)
    const startedAt = new Date().toISOString()
    try {
      const { asset, document, layered, basis } = await layerPictureDraft(target, hash)
      const { layer } = pictureLayer(layered, request.layerId, request.part)
      const reference = layerPictureReference(layer, request.part, request.cutId)
      if (typeof request.prompt !== 'string' || !request.prompt.trim() || request.prompt.length > 2000) throw new Error('그림 요청을 1자부터 2000자까지 적어 주세요.')
      if (await exists(join(asset.dir, 'layer-picture-runs', `${id}.json`))) throw new Error('이미 사용한 그림 요청 번호입니다.')
      let result: Awaited<ReturnType<typeof drawLayerPictures>> & { status: 'success' | 'failed' | 'canceled' }
      try {
        abort.signal.throwIfAborted()
        const options = await getSettings()
        const { located, env } = await layerPictureTool(options.runDefaults.codex.account)
        const pictures = await drawLayerPictures(app.getPath('temp'), layered, await framePng(asset, document), document.palette, request, {
          resourceRoot: app.getAppPath(), pythonPath: options.pythonPath,
          layerReference: reference ? await asset.blobs.get(reference) : undefined,
          env: { ...env, AIXEL_CODEX_EXECUTABLE: located.path }, signal: abort.signal
        })
        abort.signal.throwIfAborted()
        result = { ...pictures, status: 'success' }
      } catch (error) {
        if (!abort.signal.aborted) captureError(error, { target: { tool: 'codex' } })
        result = { status: abort.signal.aborted ? 'canceled' : 'failed', candidates: [], problems: [messageOf(abort.signal.aborted ? abort.signal.reason : error)] }
      }
      active.finished = true
      const run = await saveLayerPictureRun(asset, basis, request, id, startedAt, result)
      if (!run.candidates.length) return { ok: false, runId: id, error: run.problems.join(' · ') }
      const current = await layerPictureDraft(target).then(({ basis }) => currentLayerPictureRun(run, basis), () => false)
      if (!current) return { ok: false, runId: id, error: '그림을 요청한 뒤 작업본이 바뀌었습니다. 후보는 실행 기록에 남았습니다.' }
      return { ok: true, runId: id, candidates: run.candidates, problems: run.problems }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    } finally {
      layerPictureRequests.delete(id)
    }
  })
  ipcMain.handle(STAGE_IPC.layerPictureHistory, async (_event, target: StageTarget): Promise<LayerPictureHistory> => {
    try {
      const { asset, basis } = await layerPictureDraft(target)
      return { ok: true, runs: await readLayerPictureRuns(asset, basis) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_IPC.putLayerImage, (_event, target: StageTarget, hash: string, layerId: string, png: string | LayerPictureSelection | LayerPicturePaint) =>
    act(target, async () => {
      const { asset, document, layered, basis } = await layerPictureDraft(target, hash)
      const paint = typeof png !== 'string' && 'painted' in png
      const selection = paint ? { ...png, cuts: [png.painted] } : png
      if (typeof png === 'string' || paint) {
        const picture = paint ? png.painted : png
        if (typeof picture !== 'string' || picture.includes('#')) throw new Error('실행 기록의 그림은 후보 선택으로 넣어 주세요.')
      } else {
        await verifyLayerPictureSelection(asset, basis, layerId, png)
      }
      const next = await applyLayerPicture(layered, document.palette, asset.blobs, layerId, selection)
      const reason = paint ? '레이어 직접 칠하기' : typeof png === 'string' ? '레이어 PNG 넣기' : '레이어 그림 후보 선택'
      return setLayered(target, hash, next, reason, undefined, layerPictureGuard(target, basis.revision))
    })
  )
  ipcMain.handle(STAGE_IPC.resizeLayerPicture, (_event, target: StageTarget, hash: string, layerId: string, resize: LayerPictureResize) =>
    act(target, async () => {
      const { asset, layered, basis } = await layerPictureDraft(target, hash)
      const next = await resizeLayerPicture(layered, asset.blobs, layerId, resize)
      if (next === layered) return openStage(target)
      const action = resize.mode === 'canvas' ? '판 크기 바꾸기' : '늘이기·줄이기'
      return setLayered(target, hash, next, `${action} ${resize.width}×${resize.height}`, undefined, layerPictureGuard(target, basis.revision))
    })
  )
  ipcMain.handle(PASS_RIG_LOOK_IPC, (_event, target: StageTarget, request: PassRigLookRequest) =>
    act(target, () => passRigLook(target, request), () => '부위 검토 지적과 넘어가는 까닭을 기록했습니다.')
  )
  ipcMain.handle(RIG_WEAPON_IPC, (_event, target: StageTarget, request: RigWeaponRequest) =>
    act(target, () => setRigWeapon(target, request), () => request.add ? '무기 뼈를 더했습니다. 두 점을 그림에 맞춘 뒤 다시 검사해 주세요.' : '무기 뼈를 뺐습니다. 다시 검사해 주세요.')
  )
  ipcMain.handle(ADD_DIRECTIONS_IPC, async (_event, target: AssetTarget, set: DirectionSetName) => {
    try {
      await addDirections(target, set)
      return { ok: true }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(ADD_MANNEQUIN_IPC, async (_event, target: AssetTarget, body?: { id: string; version: number }) => {
    try {
      await addMannequin(target, body)
      return { ok: true }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(ADD_PART_RIG_IPC, async (_event, target: AssetTarget) => {
    try {
      await addPartRig(target)
      return { ok: true }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(STAGE_IPC.rebuildTileset, '타일셋 다시 만들기', 'ipc-rejected', async (_event, target: AssetTarget, allowed?: string[], palette?: TilesetRebuildPaletteChoice) => {
    try {
      const guard = () => {
        if (TILESET_REBUILD_STAGES.some((stageId) => runs?.active({ ...target, stageId }))) {
          throw new Error('타일셋의 다른 실행을 마친 뒤 다시 만들기를 눌러 주세요.')
        }
      }
      return { ok: true, result: await rebuildTileset(target, await getStageRunOptions(), allowed ?? [], guard, palette) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_IPC.resizePropCanvas, async (_event, target: AssetTarget, size: PropCanvasSize, side: PropCanvasSide, hash: string, allowCut: boolean) => {
    try {
      if ([TOUCH, PROP_FINISH_STAGE].some((stageId) => runs?.active({ ...target, stageId }))) throw new Error('손질과 마무리의 실행을 마친 뒤 그림판 크기를 바꿔 주세요.')
      const result = await resizePropCanvas(target, size, side, hash, allowCut)
      if (result.kind === 'done') notifyStageChanged(target)
      return { ok: true, result }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_IPC.characterTodos, async (event, target: AssetTarget) => {
    const result = await listCharacterTodos(target)
    observeAsset(event.sender, target)
    return result
  })
  ipcMain.handle(STAGE_IPC.outline, async (_event, target: AssetTarget, required: boolean) => {
    try {
      await setOutline(target, required)
      return { ok: true }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_IPC.checkSettings, async (_event, target: AssetTarget) => {
    try {
      return { ok: true, view: await assetCheckSettings(target) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(STAGE_IPC.setCheckSettings, '설정 저장', 'ipc-rejected', async (_event, target: AssetTarget, off: string[]) => {
    try {
      return { ok: true, view: await setAssetCheckSettings(target, off) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_IPC.libraryCheckDefaults, async (_event, root: string) => {
    try {
      return { ok: true, off: await readLibraryCheckDefaults((await openLibrary(root)).root) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(STAGE_IPC.setLibraryCheckDefaults, '설정 저장', 'ipc-rejected', async (_event, root: string, off: string[] | null) => {
    try {
      await writeLibraryCheckDefaults((await openLibrary(root)).root, off)
      return { ok: true }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_IPC.finish, async (_event, target: AssetTarget, settings: unknown) => {
    try {
      await setAssetFinish(target, settings)
      return { ok: true }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_IPC.list, async (event, target: AssetTarget) => {
    try {
      const { graph, stages } = await listScreenStages(target)
      if (stages.length) observeAsset(event.sender, target, stages.some(({ tilesetUpdates }) => tilesetUpdates !== undefined))
      return { ok: true, graph, stages: stages.map((stage) => withRun(target.root, stage)) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(STAGE_IPC.open, '작업 불러오기', 'read-failed', (event, target: StageTarget) => act(target, async () => {
    const stage = await openStage(target)
    observeAsset(event.sender, target)
    return stage
  }))
  ipcMain.handle(STAGE_IPC.addDesignRender, (_event, target: StageTarget, version: Parameters<typeof addDesignRender>[1], pick: PictureSetPick) =>
    act(target, () => addDesignRender(target, version, pick, () => {
      if (runs?.active(target)) throw new Error('시안 요청 결과를 처리한 뒤 렌더를 추가해 주세요.')
    }), () => '3D 렌더를 시안에 추가했습니다.', openStageReadOnly)
  )
  ipcMain.handle(STAGE_IPC.addErasedCandidate, (_event, ...[target, fromId, seenBlob, erased]: Parameters<AixelStagesApi['addErasedCandidate']>) =>
    act(target, () => addErasedCandidate(target, fromId, seenBlob, erased, () => {
      if (runs?.active(target)) throw new Error('시안 요청 결과를 처리한 뒤 저장해 주세요.')
    }), () => '지운 그림을 새 시안으로 더했습니다.', openStageReadOnly)
  )
  ipcMain.handle(STAGE_IPC.pickCandidate, (_event, target: StageTarget, candidateId: string) =>
    act(target, () => pickCandidate(target, candidateId))
  )
  handleErrorIpc(STAGE_IPC.confirm, '확정', 'ipc-rejected', (_event, target: StageTarget, hash: string, note?: ConfirmNote | null, pixelization?: KindDesignTake) => confirm(target, hash, note, pixelization))
  ipcMain.handle(STAGE_IPC.skipClean, (_event, target: StageTarget) => skipCleanStage(target))
  ipcMain.handle(STAGE_IPC.addTileVariant, (_event, target: StageTarget, side: 'upper' | 'lower', hash: string) =>
    act(target, () => changeTileVariant(target, side, hash))
  )
  ipcMain.handle(STAGE_IPC.removeTileVariant, (_event, target: StageTarget, side: 'upper' | 'lower', cut: string, hash: string) =>
    act(target, () => changeTileVariant(target, side, hash, cut))
  )
  ipcMain.handle(STAGE_IPC.probePixelGrid, async (_event, target: StageTarget, version: number | { candidateId: string }, onlyFromScene?: boolean) => {
    try {
      const grid = await probePixelGrid(target, version, await getStageRunOptions(), onlyFromScene === true)
      return grid ? { ok: true, ...grid } : { ok: true, skipped: true }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_IPC.previewTilePalette, async (_event, target: StageTarget, version: number, size?: PixelLogicalSize, additions: string[] = []) => {
    try {
      return await previewTilePalette(target, version, size, additions, await getStageRunOptions())
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_IPC.previewTileTransform, async (_event, target: StageTarget, transform: TileTransform, hash: string) => {
    try {
      return { ok: true, ...await previewTileTransform(target, transform, hash, { resourceRoot: app.getAppPath(), pythonPath: (await getSettings()).pythonPath }) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(STAGE_IPC.readPendingTiles, '보관한 획 불러오기', 'read-failed', async (_event, target: StageTarget) =>
    readPendingTiles(await stageAsset(target)))
  handleErrorIpc(STAGE_IPC.savePendingTiles, '타일 편집 보관', 'ipc-rejected', async (_event, target: StageTarget, previous: PendingTileEdits | null, next: PendingTileEdits | null) =>
    savePendingTiles(await stageAsset(target), previous, next))
  handleErrorIpc(STAGE_IPC.readTileWorkspace, '작업 불러오기', 'read-failed', async (_event, target: StageTarget) =>
    readTileWorkspace(target, { resourceRoot: app.getAppPath(), pythonPath: (await getSettings()).pythonPath }))
  ipcMain.handle(STAGE_IPC.confirmPendingClose, async ({ sender }, names: string[], stored: boolean) => {
    const win = BrowserWindow.fromWebContents(sender)
    if (!win) return false
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', message: `저장하지 못한 편집이 있습니다 (${names.join(', ')})`,
      detail: stored ? '편집 내용을 자산에 보관했습니다. 다시 열면 이어서 작업할 수 있습니다.' : '자산에 보관하지 못한 편집은 닫으면 사라집니다.',
      buttons: ['계속 편집', stored ? '보관 후 닫기' : '버리고 닫기'], defaultId: 0, cancelId: 0
    })
    return response === 1
  })
  handleErrorIpc(STAGE_IPC.readTestMap, '시험 맵 불러오기', 'read-failed', (_event, target: StageTarget) => readTestMap(target.root, target.assetId))
  ipcMain.handle(STAGE_IPC.saveTestMap, async (_event, target: StageTarget, map: TestMapFile, base: TestMapFile) => {
    try {
      return { ok: true, map: await saveTestMap(target.root, target.assetId, map, base) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(STAGE_IPC.listTestMapUnderlays, '바탕 재질 불러오기', 'read-failed', (_event, target: StageTarget) => testMapUnderlays(target.root, target.assetId))
  handleErrorIpc(STAGE_IPC.readEdgeShape, '경계 모양 불러오기', 'read-failed', (_event, target: StageTarget) => readEdgeShape(target.root, target.assetId))
  ipcMain.handle(STAGE_IPC.saveEdgeShape, async (_event, target: StageTarget, file: TileEdgeFile, remove: boolean, base: TileEdgeFile | null) => {
    try {
      if (remove === true) {
        await removeEdgeShape(target.root, target.assetId, file.revision, base)
        return { ok: true, map: { ...file, revision: 0 } }
      }
      return { ok: true, map: await saveEdgeShape(target.root, target.assetId, file, base) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(STAGE_IPC.readEdgeAsk, '16조각 요청 불러오기', 'read-failed', (_event, target: StageTarget) => readEdgeAsk(target))
  // W83 E2: the 16조각 request; each reply says ok or the reason, as the map saves do.
  const edgeReply = async <T extends object>(work: () => Promise<T>) => {
    try {
      return { ok: true, ...(await work()) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  }
  const edgeGuard = (target: StageTarget) => () => {
    if (TILESET_REBUILD_STAGES.some((stageId) => runs?.active({ ...target, stageId }))) throw new Error('타일셋의 다른 실행을 마친 뒤 받아 주세요.')
  }
  ipcMain.handle(STAGE_IPC.saveEdgePrep, (_event, target: StageTarget, band: number, text: string) =>
    edgeReply(async () => ({ view: await saveEdgePrep(target, band, text) })))
  ipcMain.handle(STAGE_IPC.askEdge, (_event, target: StageTarget, band: number, text: string) => edgeReply(() => askEdge(target, band, text)))
  ipcMain.handle(STAGE_IPC.takeEdgeAppShape, (_event, target: StageTarget) => edgeReply(async () => ({ view: await takeAppShape(target) })))
  ipcMain.handle(STAGE_IPC.dropEdgeResult, (_event, target: StageTarget, id: string) => edgeReply(async () => ({ view: await dropEdgeResult(target, id) })))
  ipcMain.handle(STAGE_IPC.checkEdgeResult, (_event, target: StageTarget, id: string) =>
    edgeReply(async () => ({ report: await checkEdgeResult(target, id, await getStageRunOptions()) })))
  ipcMain.handle(STAGE_IPC.fixEdgeResult, (_event, target: StageTarget, id: string, fix: EdgeFix) =>
    edgeReply(async () => ({ view: await fixEdgeResult(target, id, fix, await getStageRunOptions()) })))
  ipcMain.handle(STAGE_IPC.restoreEdgeResult, (_event, target: StageTarget, back: string, made: string[]) =>
    edgeReply(async () => ({ view: await restoreEdgeResult(target, back, made) })))
  // 받기 runs 픽셀 and 정리 through the runner, so each step leaves its 실행 기록 like a run started on its screen.
  const edgeRunStage = async (request: RunStartRequest): Promise<void> => {
    if (!runs) throw new Error('실행기를 아직 준비하지 못했습니다. 잠시 뒤 이어서 해 주세요.')
    const started = await runs.start(request)
    if (!started.ok) throw new Error(started.error)
    const { runId } = started.run
    const ended = await runs.settled(runId)
    if (ended?.state !== 'done') {
      const detail = request.target.stageId === PIXEL ? ended?.failure?.detail : null
      throw new Error(detail || (ended?.failure?.reason ?? ended?.message ?? '실행이 끝나지 않았습니다.'))
    }
    const result = await runs.result(runId)
    if (!result) throw new Error('실행 결과를 읽지 못했습니다.')
    const taken = await runs.accept({ runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] })
    if (!taken.ok) throw new Error(taken.error)
  }
  ipcMain.handle(STAGE_IPC.readEdgeReceived, (_event, target: StageTarget) => edgeReply(async () => ({ pieces: await readEdgeReceived(target) })))
  ipcMain.handle(STAGE_IPC.acceptEdgeResult, (_event, target: StageTarget, id: string) =>
    edgeReply(async () => ({ view: await acceptEdgeResult(target, id, await getStageRunOptions(), edgeGuard(target), edgeRunStage) })))
  handleErrorIpc(STAGE_IPC.readBaseMap, '바탕 시험 맵 불러오기', 'read-failed', (_event, target: StageTarget) => readBaseMap(target.root, target.assetId))
  ipcMain.handle(STAGE_IPC.saveBaseMap, async (_event, target: StageTarget, map: BaseMapFile, base: BaseMapFile) => {
    try {
      return { ok: true, map: await saveBaseMap(target.root, target.assetId, map, base) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_IPC.importBaseDeco, async (_event, target: StageTarget) => {
    const picked = await dialog.showOpenDialog({ title: '장식 그림 가져오기', properties: ['openFile'], filters: [{ name: 'PNG', extensions: ['png'] }] })
    const file = picked.filePaths[0]
    if (!file) return null
    try {
      return { ok: true, ...(await importBaseDeco(target.root, target.assetId, file)), name: basename(file, extname(file)).slice(0, 40) || '장식' }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(STAGE_IPC.editTileWorkspace, '작업 저장', 'ipc-rejected', (_event, target: StageTarget, hash: string, edit: TileWorkspaceEdit) =>
    act(target, () => editTileWorkspace(target, hash, edit))
  )
  ipcMain.handle(STAGE_IPC.transformTile, (_event, target: StageTarget, transform: TileTransform, hash: string) =>
    act(target, () => transformTile(target, transform, hash))
  )
  ipcMain.handle(STAGE_IPC.setFinish, (_event, target: StageTarget, finish: KindFinish, hash: string) =>
    act(target, () => setFinish(target, finish, hash))
  )
  ipcMain.handle(STAGE_IPC.setTileMotion, (_event, target: StageTarget, hash: string, motion: TileMotion, reason: string) =>
    act(target, () => setTileMotion(target, hash, motion, reason))
  )
  ipcMain.handle(STAGE_IPC.takeTileMotionMaterial, (_event, target: StageTarget, hash: string) =>
    act(target, () => takeMaterialPattern(target, hash))
  )
  ipcMain.handle(STAGE_IPC.putTileMotionPattern, (_event, target: StageTarget, hash: string, png: string) =>
    act(target, () => putTileMotionPattern(target, hash, png, 'codex'))
  )
  handleErrorIpc(STAGE_IPC.requestTileMotionPattern, '무늬 요청', 'ipc-rejected', async (_event, target: StageTarget, hash: string, prompt: string): Promise<LayerPictureResult> => {
    try {
      const { layered, base, palette, request } = await tileMotionPictureJob(target, hash, prompt)
      const options = await getSettings()
      const { located, env } = await layerPictureTool(options.runDefaults.codex.account)
      const result = await drawLayerPictures(app.getPath('temp'), layered, base, palette, request, {
        resourceRoot: app.getAppPath(), pythonPath: options.pythonPath, env: { ...env, AIXEL_CODEX_EXECUTABLE: located.path }
      })
      return { ok: true, ...result }
    } catch (error) {
      captureError(error, { target: { tool: 'codex' } })
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(STAGE_IPC.readTilesetQuarterSides, '작업 불러오기', 'read-failed', (_event, target: AssetTarget) =>
    readTilesetQuarterSides(target))
  handleErrorIpc(STAGE_IPC.setTilesetQuarterSides, '설정 저장', 'ipc-rejected', async (_event, target: AssetTarget, value: unknown) => {
    try {
      await setTilesetQuarterSides(target, value)
      return { ok: true }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_IPC.setTilesetMotion, async (_event, target: AssetTarget, on: boolean) => {
    try {
      await setTilesetMotion(target, on)
      return { ok: true }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  }
  )
  ipcMain.handle(STAGE_IPC.setPropState, async (_event, ...[target, state, picture, seenHash]: Parameters<AixelStagesApi['setPropState']>) => {
    try {
      await setPropState(target, state, picture, seenHash)
      return { ok: true }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(STAGE_IPC.setLayered, '작업 저장', 'ipc-rejected', (_event, target: StageTarget, seenHash: string, next: LayeredDoc, reason: string) =>
    act(target, () => setLayered(target, seenHash, next, reason))
  )
  handleErrorIpc(STAGE_IPC.editLayerHistory, '작업 저장', 'ipc-rejected', (_event, ...[target, action]: Parameters<AixelStagesApi['editLayerHistory']>) =>
    act(target, async () => {
      const { asset, store } = await layerPictureDraft(target, action.hash)
      if (asset.meta.kind !== 'effect') throw new Error('레이어 이펙트에서만 편집을 되돌릴 수 있습니다.')
      if (action.type === 'undo') {
        const { author } = await store.readEdit(action.id)
        await store.undoEdit({ id: action.id, author, baseHash: action.hash })
      } else if (action.type === 'redo') {
        await store.redo({ id: action.id, baseHash: action.hash })
      } else throw new Error('알 수 없는 편집 기록 작업입니다.')
      return openStage(target)
    })
  )
  ipcMain.handle(STAGE_IPC.undoFinish, (_event, target: StageTarget, hash: string) =>
    act(target, () => undoFinish(target, hash))
  )
  ipcMain.handle(STAGE_IPC.prepareEffectWorkspace, (_event, target: StageTarget) =>
    act(target, () => prepareEffectWorkspace(target), undefined, openStageReadOnly)
  )
  ipcMain.handle(STAGE_IPC.setEffectCutMark, (_event, target: StageTarget, frameId: string, mark: keyof EffectCutMarks, on: boolean, hash: string) =>
    act(target, () => setEffectCutMark(target, frameId, mark, on, hash))
  )
  ipcMain.handle(STAGE_IPC.turnEffectCut, (_event, target: StageTarget, frameId: string, hash: string) =>
    act(target, () => turnEffectCut(target, frameId, hash))
  )
  ipcMain.handle(STAGE_IPC.shrinkEffectCuts, (_event, target: StageTarget, count: number, hash: string) =>
    act(target, () => shrinkEffectCuts(target, count, hash))
  )
  ipcMain.handle(STAGE_IPC.setCutDurations, (_event, target: StageTarget, durations: Record<string, number>, hash: string) =>
    act(target, () => setCutDurations(target, durations, hash))
  )
  ipcMain.handle(STAGE_IPC.chooseUpstream, (_event, target: StageTarget, id: string, choice: UpstreamChoice, pick?: PictureSetPick) => {
    let message: string | null = null
    return act(target, async () => {
      const stage = await chooseUpstream(target, id, choice, pick)
      // W60l (audit-w60k 중 2): on 관절 and 부위, 「다시 시작」 runs the app's script right away, as confirming 픽셀 queues 정리.
      if (choice !== 'restart' || !RESTART_RUN_STAGES.has(target.stageId) || !stage.restartPending || !runs || runs.active(target)) return stage
      const queued = await runs.start({
        target, task: { kind: 'redo', redo: { kind: 'restart', reason: null } },
        worker: { type: 'app', job: 'script', name: stage.def.label }, seenDraftHash: stage.draft?.documentHash ?? null
      }).catch((error: unknown) => ({ ok: false as const, error: messageOf(error) }))
      message = queued.ok ? `새 앞 판으로 ${stage.def.label}${wordJosa(stage.def.label, '을', '를')} 다시 만듭니다.` : `${stage.def.label}${wordJosa(stage.def.label, '을', '를')} 바로 실행하지 못했습니다. ${queued.error}`
      return openStage(target)
    }, () => message)
  })
  ipcMain.handle(RIG_CHAIN_IPC.behind, async (_event, target: AssetTarget): Promise<RigChainStage[]> =>
    rigChainBehind(target.root, target.assetId).catch(() => []))
  handleErrorIpc(RIG_CHAIN_IPC.run, '뒤 단계 이어서 다시 만들기', 'ipc-rejected', async (_event, request: RigChainRequest): Promise<RigChainRunResult> => {
    try {
      for (const stageId of [MANNEQUIN_STAGE, '05-joints', '06-parts']) {
        if (runs?.active({ root: request.root, assetId: request.assetId, stageId })) throw new Error('모형, 관절, 부위 단계의 실행 결과를 처리한 뒤 이어서 만들어 주세요.')
      }
      return { ok: true, result: await runRigChain(request, await getStageRunOptions()) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    } finally {
      notifyStageChanged(request)
    }
  })
  handleErrorIpc(STAGE_SETUP_IPC.createCharacter, '작업 저장', 'ipc-rejected', async (_event, input: Parameters<typeof createCharacter>[1] & { root: string }) => {
    try {
      const { asset, defaults } = await createCharacter(input.root, input)
      return { ok: true, assetId: asset.meta.assetId, defaults }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(RIG_CONFIGURATIONS_IPC.list, async (_event, target: AssetTarget) => {
    try {
      return { ok: true, view: await listRigConfigurations(target) }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(RIG_CONFIGURATIONS_IPC.switch, async (_event, ...[target, change]: Parameters<AixelStageSetupApi['switchRigConfiguration']>) => {
    try {
      const stageId = await switchRigConfiguration(target, change, claims => runService().startsGoing(claims))
      notifyStageChanged(target)
      return { ok: true, stageId }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_SETUP_IPC.mannequinReference, async (_event, ...[target, enabled]: Parameters<AixelStageSetupApi['mannequinReference']>) => {
    try {
      return { ok: true, enabled: await characterMannequinReference(await stageAsset(target), enabled) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(STAGE_SETUP_IPC.createAsset, '작업 저장', 'ipc-rejected', async (_event, input: KindAssetRequest) => {
    try {
      const { asset, defaults, note } = await createKindAsset(input)
      return { ok: true, assetId: asset.meta.assetId, defaults, note }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_SETUP_IPC.wallMaterialPattern, async (_event, ...[root, ref, wall]: Parameters<AixelStageSetupApi['wallMaterialPattern']>) => {
    try {
      const dense = await wallMaterialPattern(root, ref, wall, { resourceRoot: app.getAppPath(), pythonPath: (await getSettings()).pythonPath })
      return { ok: true, dense }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_SETUP_IPC.listAssetOutputs, async (_event, root: string) => {
    try {
      const lib = await openLibrary(root)
      const exitSets = new Map((await libraryExitSets(lib)).map((row) => [row.assetId, row.exitSet]))
      const outputs = await Promise.all((await listAssetIds(lib)).map(async (assetId) => {
        const asset = await openAsset(lib, assetId).catch(() => null)
        if (!asset) return null
        const stageId = await pictureStageOf(asset)
        const version = await new StageStore(asset, stageId).latestVersion().catch(() => null)
        const output = version
          ? await assetOutput({ ...asset, blobs: new LookOnlyBlobs(asset.blobs.dir) }, stageId, version.document).catch(() => null)
          : null
        const propPalette = output && stageId === PROP_FINISH_STAGE ? (version?.document as PixelDocument | undefined)?.palette : undefined
        const settings = asset.meta.kind === 'material' || asset.meta.kind === 'tileset' || asset.meta.kind === 'wall' ? (await readTileRequest(asset).catch(() => null))?.settings : undefined
        return { assetId, name: asset.meta.name, kind: asset.meta.kind, output, gameId: asset.meta.profile?.gameId ?? null,
          ...(settings?.kind === 'material' && { view: settings.material.view }),
          // W95: a box wall's floor is a top-down material or tileset.
          ...(settings?.kind === 'tileset' && { view: settings.tileset.view }),
          ...(settings?.kind === 'wall' && isBoxWall(settings.wall) && { boxWall: { tileSize: settings.wall.tileSize, view: settings.wall.view } }),
          ...(propPalette?.length ? { propPalette } : {}),
          ...(exitSets.has(assetId) && { exitSet: exitSets.get(assetId) }),
          version: version ? { assetId, stageId, version: version.version, hash: version.documentHash } : null }
      }))
      return { ok: true, outputs: outputs.filter((row) => row !== null) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_SETUP_IPC.listLibraryDesigns, async (_event, root: string) => {
    try {
      return { ok: true, designs: await listLibraryDesigns(root) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_SETUP_IPC.libraryDesignPreview, async (_event, ...[root, pick]: Parameters<AixelStageSetupApi['libraryDesignPreview']>) =>
    libraryDesignPreview(root, pick).catch(() => null))
  handleErrorIpc(STAGE_SETUP_IPC.remakeWithCurrentProfile, '작업 저장', 'ipc-rejected', async (_event, ...[root, assetId]: Parameters<AixelStageSetupApi['remakeWithCurrentProfile']>) => {
    try {
      return { ok: true, ...await remakeWithCurrentProfile(root, assetId) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(STAGE_SETUP_IPC.designPreview, async (_event, ...[root, ref, cut]: Parameters<AixelStageSetupApi['designPreview']>) => {
    if (!Number.isInteger(cut.frame) || cut.frame < 0) return null
    const { source, output } = await readAssetOutput(root, { ...ref, slot: 'design' })
    if (output?.shape !== 'picture-set') return null
    const frame = output.set.directions.find(({ id }) => id === cut.direction)?.frames[cut.frame]
    return frame ? pngUrl(await source.blobs.get(frame.blob)) : null
  })
  ipcMain.handle(STAGE_SETUP_IPC.choosePictureSet, async (_event, folder: boolean) => {
    const selected = await dialog.showOpenDialog({
      properties: [folder ? 'openDirectory' : 'openFile'],
      ...(folder ? {} : { filters: [{ name: 'PNG', extensions: ['png'] }] })
    })
    return selected.filePaths[0] ?? null
  })
  handleErrorIpc(STAGE_SETUP_IPC.importPictureSet, '작업 저장', 'ipc-rejected', async (_event, input: Parameters<AixelStageSetupApi['importPictureSet']>[0]) => {
    try {
      const asset = await importPictureSet(await openLibrary(input.root), input.path, input)
      return { ok: true, assetId: asset.meta.assetId }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  const profileWatchers = new Map<WebContents, () => void>()
  ipcMain.on(STAGE_SETUP_IPC.watchProfiles, ({ sender }, root: string | null) => {
    const activeRoot = root === null ? null : resolve(root)
    libraryRoots.set(sender, activeRoot)
    releaseAssets(sender, activeRoot)
    profileWatchers.get(sender)?.()
    if (root === null) return
    let timer: NodeJS.Timeout | undefined
    try {
      const watcher = watch(resolve(root), { recursive: true, persistent: false }, (_event, file) => {
        const path = file?.replaceAll('\\', '/')
        if (path && path !== 'profiles' && !/^profiles\/[^/]+\.json$/.test(path)) return
        clearTimeout(timer)
        timer = setTimeout(() => {
          if (!sender.isDestroyed()) sender.send(STAGE_SETUP_IPC.profilesChanged, root)
        }, 80)
      })
      const stop = (): void => {
        clearTimeout(timer)
        watcher.close()
        profileWatchers.delete(sender)
        sender.removeListener('destroyed', stop)
      }
      profileWatchers.set(sender, stop)
      sender.once('destroyed', stop)
      watcher.once('error', (error) => {
        stop()
        console.warn('게임 프로필 폴더를 감시하지 못했습니다', error)
      })
    } catch (error) {
      console.warn('게임 프로필 폴더를 감시하지 못했습니다', error)
    }
  })
  ipcMain.handle(STAGE_SETUP_IPC.listProfiles, async (_event, root: string) => {
    try {
      return { ok: true, profiles: (await listProfiles(await openLibrary(root))).map((profile) => ({
        ...defaultsFor(profile), name: profile.name, folderName: profile.folderName, profileVersion: profile.version,
        referenceHeight: profile.referenceHeight, tileSize: profile.tileSize, screenHeight: profile.screenHeight, paletteRef: profile.paletteRef ?? null
      })) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(STAGE_SETUP_IPC.settings, '설정 불러오기', 'read-failed', async () => settingsView(await getSettings(false)))
  handleErrorIpc(STAGE_SETUP_IPC.saveSettings, '설정 저장', 'ipc-rejected', async (_event, settings: StageSettings) => {
    const path = settings.pythonPath.trim()
    const pythonAutomatic = !path || (settings.pythonAutomatic === true && path === await activePythonPath(defaultSettings))
    const saved = {
      pythonPath: pythonAutomatic ? defaultSettings.pythonPath : path, pythonAutomatic,
      agyDraw: settings.agyDraw === true,
      defaultTool: settings.defaultTool && RUN_TOOLS.includes(settings.defaultTool) ? settings.defaultTool : defaultSettings.defaultTool,
      runDefaults: readRunDefaults(settings.runDefaults)
    }
    const why = modelProblem(saved.runDefaults.claude.model) ?? modelProblem(saved.runDefaults.codex.model) ?? modelProblem(saved.runDefaults.agy?.model ?? null)
    if (why) throw new Error(why)
    await writeJsonAtomic(settingsPath(), saved)
    const pythonPath = await activePythonPath(saved)
    if (!pythonAutomatic || !(await discoverPython()).problem) void probePython(pythonPath)
    return settingsView({ ...saved, pythonPath })
  })
  handleErrorIpc(STAGE_SETUP_IPC.python, 'Python 검사', 'python-runtime', async () => {
    const { pythonPath: configuredPath, pythonAutomatic } = await readSettings()
    const discovery = pythonAutomatic ? await discoverPython() : undefined
    if (discovery?.problem) return { ok: false as const, code: 'python-runtime' as const, error: discovery.problem }
    const pythonPath = discovery?.path ?? configuredPath
    // A failed check is tried again, so Pillow and NumPy installed into the same Python are seen without a restart.
    const cached = pythonProbe?.path === pythonPath ? await pythonProbe.result : null
    const status = cached?.ok ? cached : await probePython(pythonPath)
    if (status.ok) return { ...status, automatic: pythonAutomatic }
    captureError(status.error, { code: status.code })
    return { ...status, ...(status.missing && { installCommand: pythonInstallCommand(pythonPath, status.missing) }) }
  })
  void readSettings().then(async ({ pythonPath, pythonAutomatic }) => {
    if (pythonAutomatic) {
      await discoverPython()
      return
    }
    const status = await probePython(pythonPath)
    if (!status.ok) console.warn(status.error)
  }).catch((error: unknown) => {
    console.warn('Python 설정을 읽을 수 없습니다', error)
  })
}
