import { app, ipcMain } from 'electron'
import { createModelMotion, rebaseAnyMotion, takeModelVersion } from '../core/stages/modelMotion'
import { attachShortShapes } from '../core/stages/shortShapes'
import { chooseHandConflicts, confirmMotion, createMotion, keepMotionSource, listMotions, openMotion, saveMotionPlan, switchMotionPicture } from '../core/stages/motions'
import { keyEditDraft, setHeldArm, tryCut } from '../core/stages/motionPick'
import type { HeldArm } from '../shared/heldArm'
import type { MotionDoc } from '../shared/mannequinMotion'
import { MOTIONS_IPC, type ModelMotionChoice, type ModelMotionRequest, type MotionPlan, type MotionRequest, type PickRequest } from '../shared/motions'
import type { Direction } from '../shared/rig'
import type { RunWorker } from '../shared/runs'
import type { StageTarget } from '../shared/stages'
import { buildPastMotionReview, pickMotion, resumePickMotion, stopPickMotion, withRuns } from './motionPick'
import { rebuildableOldMotions, rebuildOldMotions, rebuildState, stopRebuild } from './motionRebuild'
import { getSettings } from './stages'

const python = async () => ({ resourceRoot: app.getAppPath(), pythonPath: (await getSettings()).pythonPath })

export function registerMotionsIpc(): void {
  ipcMain.handle(MOTIONS_IPC.list, async (_event, target: Omit<StageTarget, 'stageId'>) => {
    const list = await listMotions(target)
    const rebuild = rebuildState(target)
    // W60m: the press that builds old-기준 motions again is said beside them (going, or where it stopped).
    const old = list.oldBase ? await rebuildableOldMotions(target) : []
    const oldBase = list.oldBase || rebuild ? {
      names: old.map(({ label }) => label), toBuild: old.filter(({ rebuilt }) => !rebuilt).map(({ label }) => label), ...(rebuild && { rebuild })
    } : undefined
    const withState = { ...list, ...(oldBase && { oldBase }) }
    return withState.pick ? { ...withState, pick: { ...withState.pick, jobs: withState.pick.jobs.map((job) => withRuns(target, job)) } } : withState
  })
  ipcMain.handle(MOTIONS_IPC.rebuildOld, async (_event, target: Omit<StageTarget, 'stageId'>, worker: RunWorker) =>
    rebuildOldMotions(target, worker, await python()))
  ipcMain.handle(MOTIONS_IPC.stopRebuild, (_event, target: Omit<StageTarget, 'stageId'>) => stopRebuild(target))
  ipcMain.handle(MOTIONS_IPC.chooseHand, (_event, target: StageTarget, keep: string[]) => chooseHandConflicts(target, keep))
  ipcMain.handle(MOTIONS_IPC.pick, async (_event, target: Omit<StageTarget, 'stageId'>, request: PickRequest, worker: RunWorker) =>
    pickMotion(target, request, worker, await python()))
  ipcMain.handle(MOTIONS_IPC.resumePick, async (_event, target: Omit<StageTarget, 'stageId'>, name: string, worker: RunWorker) =>
    resumePickMotion(target, name, worker, await python()))
  ipcMain.handle(MOTIONS_IPC.switchPicture, (_event, target: StageTarget, seenDraftHash: string | null) => switchMotionPicture(target, seenDraftHash))
  ipcMain.handle(MOTIONS_IPC.stopPick, (_event, target: Omit<StageTarget, 'stageId'>, name: string) =>
    stopPickMotion(target, name))
  ipcMain.handle(MOTIONS_IPC.tryCut, async (_event, target: Omit<StageTarget, 'stageId'>, doc: MotionDoc, cut: number, dir: Direction | null, skipCutCleanup?: boolean) =>
    tryCut(target, { doc, cut, dir, skipCutCleanup }, await python()))
  ipcMain.handle(MOTIONS_IPC.keyEdit, (_event, target: Omit<StageTarget, 'stageId'>, doc: MotionDoc, defaultId?: string) => keyEditDraft(target, doc, defaultId))
  ipcMain.handle(MOTIONS_IPC.heldArm, (_event, target: Omit<StageTarget, 'stageId'>, arm: HeldArm) => setHeldArm(target, arm))
  ipcMain.handle(MOTIONS_IPC.open, (_event, target: StageTarget) => openMotion(target))
  ipcMain.handle(MOTIONS_IPC.create, (_event, target: Omit<StageTarget, 'stageId'>, request: MotionRequest) => createMotion(target, request))
  ipcMain.handle(MOTIONS_IPC.plan, (_event, target: StageTarget, plan: MotionPlan) => saveMotionPlan(target, plan))
  ipcMain.handle(MOTIONS_IPC.rebase, async (_event, target: StageTarget) => rebaseAnyMotion(target, await python()))
  ipcMain.handle(MOTIONS_IPC.keep, (_event, target: StageTarget) => keepMotionSource(target))
  ipcMain.handle(MOTIONS_IPC.confirm, (_event, target: StageTarget, hash: string, leavePictureIssues?: boolean, reason?: unknown) => confirmMotion(target, hash, leavePictureIssues === true, typeof reason === 'string' ? reason : ''))
  ipcMain.handle(MOTIONS_IPC.fromModel, async (_event, target: Omit<StageTarget, 'stageId'>, request: ModelMotionRequest) =>
    createModelMotion(target, request, await python()))
  ipcMain.handle(MOTIONS_IPC.takeModel, async (_event, target: StageTarget, choices: ModelMotionChoice[], skipCutCleanup?: boolean) => {
    const answer = await takeModelVersion(target, choices, await python(), skipCutCleanup)
    return { ...answer, view: await openMotion(target) }
  })
  ipcMain.handle(MOTIONS_IPC.attachShort, async (_event, target: StageTarget, skipCutCleanup?: boolean) => {
    await attachShortShapes(target, await python(), skipCutCleanup)
    return openMotion(target)
  })
  // 「그래도 짓기」 is a person's choice on the app screen: only this handler calls it (no AI tool, no CLI command).
  ipcMain.handle(MOTIONS_IPC.buildPastReview, async (event, target: StageTarget, runId: string, seenDraftHash: string | null, skipCutCleanup?: boolean) =>
    buildPastMotionReview(target, { runId, seenDraftHash, skipCutCleanup }, await python(), (phase) => {
      if (!event.sender.isDestroyed()) event.sender.send(MOTIONS_IPC.buildPastReviewProgress, target, runId, phase)
    }))
}
