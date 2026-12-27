import { confirmMotionGroup, motionGroup, reviewMotionGroup } from '../core/stages/motionGroup'
import { writeExportBundle } from '../core/exportBundle'
import { stageAsset } from '../core/stages/character'
import { graphLock } from '../core/stages/state'
import { lookOf, poseContext, poseSession } from '../core/stages/motionPose'
import { sketchAction } from '../core/stages/motionSketch'
import type { PoseAction } from '../shared/motionPose'
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { rebaseAnyMotion } from '../core/stages/modelMotion'
import { chooseHandConflicts, confirmMotion, discardMotionDraft, fixPolishPalette, keepMotionSource, keepPolishCut, listMotions, motionContext, openMotion, readMotion } from '../core/stages/motions'
import { setGoal, setHeldArm } from '../core/stages/motionPick'
import { cutLayersAction } from '../core/stages/cutLayers'
import { widenPlan } from '../core/stages/planCanvas'
import { readPlanRules, savePlannedCuts } from '../core/stages/plannedMotion'
import { saveStrides } from '../core/stages/strides'
import { readRedoDrafts, saveRedoDraft } from '../core/stages/redoDrafts'
import type { AiPlanCut, CanvasRoom } from '../shared/motionPlan'
import type { CharacterGoal } from '../shared/characterTasks'
import type { HeldArm } from '../shared/heldArm'
import { importMotion, motionImportPreview, motionImportSources } from '../core/stages/motionImport'
import { MOTIONS_IPC, type AixelMotionsApi, type PickReplan, type StoredRedoDraft } from '../shared/motions'
import type { RunWorker } from '../shared/runs'
import type { StageTarget } from '../shared/stages'
import { motionActions } from './motionActions'
import { buildPastMotionReview, notifyMotionActions, pickGoing, resumePickMotion, stopPickMotion, withRuns } from './motionPick'
import { runService } from './runner/service'
import { getSettings } from './stageSettings'
import { notifyCharacterTodosChanged } from './stages'

const python = async () => ({ resourceRoot: app.getAppPath(), pythonPath: (await getSettings()).pythonPath })

async function withMotionActions<T>(changed: Promise<T>): Promise<T> {
  try {
    return await changed
  } finally {
    notifyMotionActions()
  }
}

export function registerMotionsIpc(): void {
  ipcMain.handle(MOTIONS_IPC.importSources, (_event, target: Parameters<AixelMotionsApi['importSources']>[0]) => motionImportSources(target))
  ipcMain.handle(MOTIONS_IPC.importPreview, (_event, ...[target, input]: Parameters<AixelMotionsApi['importPreview']>) => motionImportPreview(target, input))
  ipcMain.handle(MOTIONS_IPC.importFrames, (_event, ...[target, request]: Parameters<AixelMotionsApi['importFrames']>) => withMotionActions(importMotion(target, request)))
  ipcMain.handle(MOTIONS_IPC.actions, (_event, root: string) => motionActions(root))
  ipcMain.handle(MOTIONS_IPC.list, async (_event, target: Omit<StageTarget, 'stageId'>) => {
    const list = await listMotions(target, await python())
    if (!list.pick?.jobs.length) return list
    await runService().assetRuns(target.root, target.assetId)
    return { ...list, pick: { ...list.pick, jobs: list.pick.jobs.map((job) => withRuns(target, job)) } }
  })
  ipcMain.handle(MOTIONS_IPC.chooseHand, (_event, target: StageTarget, keep: string[]) => chooseHandConflicts(target, keep))
  ipcMain.handle(MOTIONS_IPC.resumePick, async (event, target: Omit<StageTarget, 'stageId'>, name: string, worker: RunWorker, replan?: PickReplan) =>
    resumePickMotion(target, name, worker, await python(), replan, async (removed) => {
      const detail = removed.map(({ number, label, pose, hit }) =>
        `${number}번 컷${label ? ` (${label})` : ''} · ${[pose && '지정한 자세', hit && '타격 지정'].filter(Boolean).join(' · ')}`).join('\n')
      const options = { type: 'warning' as const, buttons: ['취소', '컷 줄이기'], defaultId: 0, cancelId: 0,
        message: '이 방향에서 컷과 함께 지정한 자세나 타격이 사라집니다. 컷을 줄일까요?', detail }
      const window = BrowserWindow.fromWebContents(event.sender)
      const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options)
      return response === 1
    }))
  ipcMain.handle(MOTIONS_IPC.discardDraft, async (event, target: StageTarget) => {
    const { stage } = await motionContext(target)
    const settings = await readMotion(stage)
    const name = settings.of ?? settings.request.name
    const options = { type: 'warning' as const, buttons: ['취소', '초안 버리기'], defaultId: 0, cancelId: 0,
      message: `「${name}」 초안을 버릴까요?`, detail: '이 동작의 모든 방향과 받기 전 결과를 지웁니다. 이름은 다시 쓸 수 있습니다.' }
    const window = BrowserWindow.fromWebContents(event.sender)
    const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options)
    if (response !== 1) return false
    const runs = runService()
    await discardMotionDraft(target, async (group, stageIds, starting) => {
      const related = (await runs.assetRuns(target.root, target.assetId)).filter(({ target }) => stageIds.includes(target.stageId))
      if (pickGoing(target, group) || await runs.startsGoing(starting) || related.some(({ state }) => state === 'queued' || state === 'running')) {
        throw new Error('동작을 만드는 중입니다. 실행을 마치거나 그만둔 뒤 버려 주세요')
      }
      for (const run of related.filter(({ state, decision }) => state === 'done' && decision === 'waiting')) {
        const result = await runs.discard(run.runId)
        if (!result.ok) throw new Error(result.error)
      }
    })
    notifyMotionActions()
    return true
  })
  ipcMain.handle(MOTIONS_IPC.readRedoDrafts, (_event, target: StageTarget) => readRedoDrafts(target))
  ipcMain.handle(MOTIONS_IPC.saveRedoDraft, (_event, target: StageTarget, key: string, draft: StoredRedoDraft | null, base: number, by: string) =>
    saveRedoDraft(target, key, draft, base, by))
  ipcMain.handle(MOTIONS_IPC.stopPick, (_event, target: Omit<StageTarget, 'stageId'>, name: string) =>
    stopPickMotion(target, name))
  ipcMain.handle(MOTIONS_IPC.cutLayers, async (_event, ...[target, action]: Parameters<AixelMotionsApi['cutLayers']>) =>
    cutLayersAction(target, action, (await python()).resourceRoot))
  ipcMain.handle(MOTIONS_IPC.editPlan, async (_event, target: StageTarget, cuts: AiPlanCut[]) => {
    await savePlannedCuts(target, cuts, readPlanRules((await python()).resourceRoot), 'draft')
    return openMotion(target)
  })
  ipcMain.handle(MOTIONS_IPC.widenPlan, async (_event, target: StageTarget, room: CanvasRoom) => {
    await widenPlan(target, room)
    return openMotion(target)
  })
  ipcMain.handle(MOTIONS_IPC.saveStrides, async (_event, target: StageTarget, hash: string, cuts: Record<string, number> | null) => {
    await saveStrides(target, hash, cuts)
    return openMotion(target)
  })
  ipcMain.handle(MOTIONS_IPC.setGoal, async (_event, target: Omit<StageTarget, 'stageId'>, goal: CharacterGoal) => {
    await setGoal(target, goal)
    notifyCharacterTodosChanged(target)
  })
  ipcMain.handle(MOTIONS_IPC.heldArm, (_event, target: Omit<StageTarget, 'stageId'>, arm: HeldArm) => setHeldArm(target, arm))
  ipcMain.handle(MOTIONS_IPC.open, (_event, target: StageTarget) => openMotion(target))
  ipcMain.handle(MOTIONS_IPC.rebase, async (_event, target: StageTarget) => withMotionActions(rebaseAnyMotion(target, await python())))
  ipcMain.handle(MOTIONS_IPC.group, (_event, target: StageTarget) => motionGroup(target, runService()))
  ipcMain.handle(MOTIONS_IPC.reviewGroup, (_event, target: StageTarget, hash: string, worker: RunWorker) =>
    reviewMotionGroup(target, hash, worker, runService()))
  ipcMain.handle(MOTIONS_IPC.confirmGroup, (_event, target: StageTarget, hash: string, leaveIssues: boolean, reason: string) =>
    withMotionActions(confirmMotionGroup(target, hash, leaveIssues === true, reason, runService())))
  ipcMain.handle(MOTIONS_IPC.fixPalette, (_event, target: StageTarget, hash: string) =>
    withMotionActions(fixPolishPalette(target, hash)))
  ipcMain.handle(MOTIONS_IPC.keepCut, async (_event, target: StageTarget, id: string, hash: string, stamp: string) =>
    withMotionActions(keepPolishCut(target, id, hash, stamp, await python())))
  ipcMain.handle(MOTIONS_IPC.keep, (_event, target: StageTarget) => keepMotionSource(target))
  ipcMain.handle(MOTIONS_IPC.confirm, (_event, target: StageTarget, hash: string, leavePictureIssues?: boolean, reason?: unknown) => confirmMotion(target, hash, leavePictureIssues === true, typeof reason === 'string' ? reason : ''))
  ipcMain.handle(MOTIONS_IPC.pose, async (_event, target: Omit<StageTarget, 'stageId'>, action: PoseAction) => {
    if (action.type !== 'sendModel') return poseSession(target, action, await python())
    const asset = await stageAsset(target)
    return graphLock(asset, async () => {
      const options = { exportGameId: action.gameId, modelPose: { id: action.id, hash: action.hash } }
      const sent = await writeExportBundle(asset.lib, target.assetId, options)
      return { ...await poseContext(asset, action.id), modelSentVersion: sent.exportJson.exportVersion }
    })
  })
  ipcMain.handle(MOTIONS_IPC.sketch, async (_event, ...[target, action]: Parameters<AixelMotionsApi['sketch']>) => {
    const asset = await stageAsset(target)
    return graphLock(asset, async () => sketchAction(asset, (await lookOf(asset)).copies, action))
  })
  // 「그래도 짓기」 is a person's choice on the app screen: only this handler calls it (no AI tool, no CLI command).
  ipcMain.handle(MOTIONS_IPC.buildPastReview, async (event, target: StageTarget, runId: string, seenDraftHash: string | null, skipCutCleanup?: boolean) =>
    withMotionActions(buildPastMotionReview(target, { runId, seenDraftHash, skipCutCleanup }, await python(), (phase) => {
      if (!event.sender.isDestroyed()) event.sender.send(MOTIONS_IPC.buildPastReviewProgress, target, runId, phase)
    })))
}
