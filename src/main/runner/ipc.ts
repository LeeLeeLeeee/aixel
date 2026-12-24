import { errorsChanged, captureError, handleErrorIpc, recordError } from '../errorJournal'
import { BrowserWindow, ipcMain, type WebContents } from 'electron'
import { blocks } from '../../core/stages/blocks'
import { openBlockEdits } from '../../core/blockEdits'
import { stageAsset } from '../../core/stages/character'
import type { BlockTarget, BlockWrite, BlockRequests } from '../../shared/blocks'
import { openStage } from '../../core/stages'
import { RUN_IPC, type AnyRunView, type RunAcceptRequest, type RunAcceptResult, type RunStartRequest, type RunCleanupPreviewRequest, type RunTileRepairRequest, type RunTarget } from '../../shared/runs'
import { getStageRunOptions } from '../stageSettings'
import { configureStageRuns, notifyStageChanged, withOrder } from '../stages'
import { configureRunBridge, runService, stagesBridge } from './service'
import { BODY_SKETCH_IPC, type BodySketchRerunRequest, type BodySketchStartRequest } from '../../shared/bodySketchRuns'
import { bodySketchService } from './bodySketch'
import { startBodyPlanFromSketch } from '../../core/bodyPlanLibrary'
import { VALUE_CANDIDATES_IPC, type ValueRequestRerunRequest, type ValueRequestStartRequest } from '../../shared/valueCandidates'
import { valueCandidatesService } from './valueCandidates'

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

type BlockQueue = Awaited<ReturnType<typeof openBlockEdits>>
const windows = new WeakMap<WebContents, Map<string, Promise<BlockQueue>>>()

function blockQueue(sender: WebContents, target: BlockTarget) {
  let queues = windows.get(sender)
  if (!queues) {
    const held = new Map<string, Promise<BlockQueue>>()
    const close = () => {
      windows.delete(sender)
      sender.off('destroyed', close)
      sender.off('render-process-gone', close)
      sender.off('did-start-navigation', close)
      for (const queue of held.values()) void queue.then(q => q.close()).catch(captureError)
    }
    sender.once('destroyed', close)
    sender.once('render-process-gone', close)
    sender.once('did-start-navigation', close)
    windows.set(sender, held)
    queues = held
  }
  const key = JSON.stringify([target.root, target.assetId])
  const found = queues.get(key)
  if (found) return found
  const queue = stageAsset(target).then(asset => openBlockEdits(asset.dir))
  queues.set(key, queue)
  void queue.catch(() => queues.delete(key))
  return queue
}

/** The window's run calls (`AixelRunsApi`); every run change is sent to every window. */
export function registerRunIpc(): void {
  configureRunBridge(stagesBridge(getStageRunOptions, notifyStageChanged))
  const runs = runService()
  const sendRun = (run: AnyRunView): void => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.webContents.isDestroyed()) win.webContents.send(RUN_IPC.changed, run)
    }
  }
  ipcMain.handle('blocks:pending', async (e, target: BlockTarget) => {
    const { id, waiting } = await blockQueue(e.sender, target)
    return { id, waiting }
  })
  handleErrorIpc('blocks:keep', '덩어리 편집 보관', 'ipc-rejected', async (e, target: BlockTarget, line: BlockWrite[]) =>
    (await blockQueue(e.sender, target)).keep(line))
  const saveFailure = '덩어리 저장 실패'
  // A rejected invoke never reached the normal { ok: false } reply handler.
  ipcMain.on('blocks:save-failed', (_event, target: BlockTarget, raw: string) => {
    if (typeof target?.root !== 'string' || typeof target.assetId !== 'string' || typeof raw !== 'string') return
    const { root, assetId } = target
    void recordError(root, {
      operation: 'blocks:save', operationLabel: saveFailure, code: 'ipc-rejected', target: { assetId },
      location: { place: { assetId, stageId: null } }, raw
    })
  })
  for (const method of ['open', 'save', 'request', 'transfer', 'accept', 'discard'] as const) {
    handleErrorIpc('blocks:' + method, method === 'save' ? saveFailure : '덩어리 나누기', 'ipc-rejected', async (_e, target: BlockTarget, req?: BlockRequests[keyof BlockRequests]) => {
      try {
        const value = await blocks(runs, await getStageRunOptions(), target, method, req)
        if (method === 'accept' && !value.candidate) notifyStageChanged(target)
        const resolved = (method === 'accept' || method === 'discard') && !value.candidate && req && 'runId' in req
        const run = resolved && runs.get(req.runId)
        if (run) sendRun(run)
        return { ok: true, value }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    }, (target) => method === 'open' ? null : target)
  }
  // The stage screen shows a stage's run, and confirming 02 queues 03 through the same runner.
  configureStageRuns({
    start: (request) => runs.start(request), active: (target) => runs.active(target),
    settled: (runId) => runs.settled(runId), result: (runId) => runs.result(runId), accept: (request) => runs.accept(request)
  })
  const contextOfRun = (runId: string) => {
    const run = runs.get(runId)
    const target = run?.target
    const choice = run?.worker.type === 'cli' ? run.worker.choice : undefined
    return {
      root: target?.root, assetId: target && ('assetId' in target ? target.assetId : 'valueRequest' in target ? target.valueRequest.assetId : undefined),
      stageId: target && 'stageId' in target ? target.stageId : undefined, tool: choice?.tool, account: choice?.account ?? undefined
    }
  }
  handleErrorIpc(RUN_IPC.start, '실행 시작', 'ipc-rejected', (_e, request: RunStartRequest) => runs.start(request))
  handleErrorIpc(RUN_IPC.retry, '실행 다시 요청', 'ipc-rejected', (_e, runId: string) => runs.retry(runId), contextOfRun)
  ipcMain.handle(RUN_IPC.cancel, (_e, runId: string) => runs.cancel(runId))
  ipcMain.handle(RUN_IPC.result, async (_e, runId: string, cleanupHistory?: boolean) => {
    try {
      return { ok: true, result: await runs.result(runId, cleanupHistory === true) }
    } catch (error) {
      return { ok: false, error: errorText(error) }
    }
  })
  handleErrorIpc(RUN_IPC.tileRepair, '실행 결과 저장', 'ipc-rejected', (_e, request: RunTileRepairRequest) => runs.repairTile(request), ({ runId }) => contextOfRun(runId))
  ipcMain.handle(RUN_IPC.cleanupPreview, (_e, request: RunCleanupPreviewRequest) => runs.previewCleanup(request))
  handleErrorIpc(RUN_IPC.accept, '실행 결과 저장', 'ipc-rejected', async (_e, request: RunAcceptRequest): Promise<RunAcceptResult> => {
    const accepted = await runs.accept(request)
    if (!accepted.ok) return accepted
    const stage = await openStage(accepted.run.target).then((view) => withOrder(view), () => null)
    return { ...accepted, stage }
  }, ({ runId }) => contextOfRun(runId))
  ipcMain.handle(RUN_IPC.discard, (_e, runId: string) => runs.discard(runId))
  ipcMain.handle(RUN_IPC.queue, (_e, root: string) => runs.queue(root))
  ipcMain.handle(RUN_IPC.assetRuns, (_e, root: string, assetId: string) => runs.assetRuns(root, assetId))
  ipcMain.handle(RUN_IPC.redoFitWarnings, (_e, target: RunTarget, draftHash: string) => runs.redoFitWarnings(target, draftHash))
  ipcMain.handle(RUN_IPC.batchRuns, (_e, root: string, runIds: string[]) => runs.batchRuns(root, runIds))
  ipcMain.handle(RUN_IPC.log, (_e, runId: string) => runs.log(runId))
  const sketches = bodySketchService(runs, startBodyPlanFromSketch)
  handleErrorIpc(BODY_SKETCH_IPC.start, '실행 시작', 'ipc-rejected', (_e, request: BodySketchStartRequest) => sketches.start(request))
  handleErrorIpc(BODY_SKETCH_IPC.rerun, '실행 시작', 'ipc-rejected', (_e, request: BodySketchRerunRequest) => sketches.rerun(request))
  ipcMain.handle(BODY_SKETCH_IPC.candidates, (_e, root: string, sketchId: string) => sketches.candidates(root, sketchId))
  ipcMain.handle(BODY_SKETCH_IPC.list, (_e, root: string) => sketches.list(root))
  ipcMain.handle(BODY_SKETCH_IPC.draft, (_e, root: string, sketchId: string, candidateId: string) => sketches.draft(root, sketchId, candidateId))
  const values = valueCandidatesService(runs)
  handleErrorIpc(VALUE_CANDIDATES_IPC.start, '실행 시작', 'ipc-rejected', (_e, request: ValueRequestStartRequest) => values.start(request))
  handleErrorIpc(VALUE_CANDIDATES_IPC.rerun, '실행 시작', 'ipc-rejected', (_e, request: ValueRequestRerunRequest) => values.rerun(request))
  ipcMain.handle(VALUE_CANDIDATES_IPC.latest, (_e, root: string, assetId: string) => values.latest(root, assetId))
  runs.onChanged((run) => {
    if (run.state === 'failed') errorsChanged()
    sendRun(run)
  })
}

/** On quit: cancel what is still going so no process outlives the app. */
export function stopRuns(): Promise<void> | undefined {
  return runService().stopAll('앱을 닫아 끊음')
}
