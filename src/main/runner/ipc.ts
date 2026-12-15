import { BrowserWindow, ipcMain } from 'electron'
import { openStage } from '../../core/stages'
import { RUN_IPC, type RunAcceptRequest, type RunAcceptResult, type RunStartRequest, type RunCleanupPreviewRequest, type RunTileRepairRequest } from '../../shared/runs'
import { configureStageRuns, getStageRunOptions, notifyStageChanged } from '../stages'
import { configureRunBridge, runService, stagesBridge } from './service'
import { BODY_SKETCH_IPC, type BodySketchRerunRequest, type BodySketchStartRequest } from '../../shared/bodySketchRuns'
import { bodySketchService } from './bodySketch'
import { startBodyPlanFromSketch } from '../../core/bodyPlanLibrary'
import { VALUE_CANDIDATES_IPC, type ValueRequestRerunRequest, type ValueRequestStartRequest } from '../../shared/valueCandidates'
import { valueCandidatesService } from './valueCandidates'

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The window's run calls (`AixelRunsApi`); every run change is sent to every window. */
export function registerRunIpc(): void {
  configureRunBridge(stagesBridge(getStageRunOptions, notifyStageChanged))
  const runs = runService()
  // The stage screen shows a stage's run, and confirming 02 queues 03 through the same runner.
  configureStageRuns({ start: (request) => runs.start(request), active: (target) => runs.active(target) })
  ipcMain.handle(RUN_IPC.start, (_e, request: RunStartRequest) => runs.start(request))
  ipcMain.handle(RUN_IPC.retry, (_e, runId: string) => runs.retry(runId))
  ipcMain.handle(RUN_IPC.cancel, (_e, runId: string) => runs.cancel(runId))
  ipcMain.handle(RUN_IPC.result, async (_e, runId: string) => {
    try {
      return { ok: true, result: await runs.result(runId) }
    } catch (error) {
      return { ok: false, error: errorText(error) }
    }
  })
  ipcMain.handle(RUN_IPC.tileRepair, (_e, request: RunTileRepairRequest) => runs.repairTile(request))
  ipcMain.handle(RUN_IPC.cleanupPreview, (_e, request: RunCleanupPreviewRequest) => runs.previewCleanup(request))
  ipcMain.handle(RUN_IPC.accept, async (_e, request: RunAcceptRequest): Promise<RunAcceptResult> => {
    const accepted = await runs.accept(request)
    if (!accepted.ok) return accepted
    const stage = await openStage(accepted.run.target).catch(() => null)
    return { ...accepted, stage }
  })
  ipcMain.handle(RUN_IPC.discard, (_e, runId: string) => runs.discard(runId))
  ipcMain.handle(RUN_IPC.queue, (_e, root: string) => runs.queue(root))
  ipcMain.handle(RUN_IPC.assetRuns, (_e, root: string, assetId: string) => runs.assetRuns(root, assetId))
  ipcMain.handle(RUN_IPC.batchRuns, (_e, root: string, runIds: string[]) => runs.batchRuns(root, runIds))
  ipcMain.handle(RUN_IPC.log, (_e, runId: string) => runs.log(runId))
  const sketches = bodySketchService(runs, startBodyPlanFromSketch)
  ipcMain.handle(BODY_SKETCH_IPC.start, (_e, request: BodySketchStartRequest) => sketches.start(request))
  ipcMain.handle(BODY_SKETCH_IPC.rerun, (_e, request: BodySketchRerunRequest) => sketches.rerun(request))
  ipcMain.handle(BODY_SKETCH_IPC.candidates, (_e, root: string, sketchId: string) => sketches.candidates(root, sketchId))
  ipcMain.handle(BODY_SKETCH_IPC.list, (_e, root: string) => sketches.list(root))
  ipcMain.handle(BODY_SKETCH_IPC.draft, (_e, root: string, sketchId: string, candidateId: string) => sketches.draft(root, sketchId, candidateId))
  const values = valueCandidatesService(runs)
  ipcMain.handle(VALUE_CANDIDATES_IPC.start, (_e, request: ValueRequestStartRequest) => values.start(request))
  ipcMain.handle(VALUE_CANDIDATES_IPC.rerun, (_e, request: ValueRequestRerunRequest) => values.rerun(request))
  ipcMain.handle(VALUE_CANDIDATES_IPC.latest, (_e, root: string, assetId: string) => values.latest(root, assetId))
  runs.onChanged((run) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.webContents.isDestroyed()) win.webContents.send(RUN_IPC.changed, run)
    }
  })
}

/** On quit: cancel what is still going so no process outlives the app. */
export function stopRuns(): Promise<void> {
  return runService().stopAll('앱을 닫아 끊음')
}
