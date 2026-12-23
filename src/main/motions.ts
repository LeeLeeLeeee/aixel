import { confirmMotionGroup, motionGroup, reviewMotionGroup } from '../core/stages/motionGroup'
import { poseSession } from '../core/stages/motionPose'
import type { PoseAction } from '../shared/motionPose'
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { createModelMotion, diffMotion, rebaseAnyMotion, takeModelVersion } from '../core/stages/modelMotion'
import { attachShortShapes } from '../core/stages/shortShapes'
import { chooseHandConflicts, confirmMotion, createMotion, discardMotionDraft, fixPolishPalette, keepMotionSource, keepPolishCut, listMotions, motionContext, openMotion, readMotion, saveMotionPlan, switchMotionPicture } from '../core/stages/motions'
import { keyEditDraft, setGoal, setHeldArm, tryCut } from '../core/stages/motionPick'
import { widenPlan } from '../core/stages/planCanvas'
import { createPlannedDirection, createPlannedMotion, readPlanRules, savePlannedCuts } from '../core/stages/plannedMotion'
import { readRedoDrafts, saveRedoDraft } from '../core/stages/redoDrafts'
import type { AiPlanCut } from '../shared/motionPlan'
import { readLibraryVersion } from '../core/mannequinLibrary'
import { findRigLayer } from '../core/methods/pixel/rigChanges'
import { readPinned } from '../core/stages/state'
import { assetBodyTemplate, motionBodyNames } from '../shared/bodyWords'
import { knownPartLabel } from '../shared/partNames'
import type { CharacterGoal } from '../shared/characterTasks'
import type { HeldArm } from '../shared/heldArm'
import type { MotionDoc } from '../shared/mannequinMotion'
import { importMotion, motionImportPreview, motionImportSources } from '../core/stages/motionImport'
import { MOTIONS_IPC, type AixelMotionsApi, type ModelMotionChoice, type ModelMotionRequest, type MotionPlan, type MotionRequest, type PickReplan, type PickRequest, type PlanMotionRequest, type StoredRedoDraft } from '../shared/motions'
import type { Direction } from '../shared/rig'
import type { RunWorker } from '../shared/runs'
import type { StageTarget } from '../shared/stages'
import { motionActions } from './motionActions'
import { buildPastMotionReview, notifyMotionActions, pickGoing, pickMotion, resumePickMotion, stopPickMotion, withRuns } from './motionPick'
import { rebuildableOldMotions, rebuildOldMotions, rebuildState, stopRebuild } from './motionRebuild'
import { runService } from './runner/service'
import { getSettings } from './stages'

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
    const rebuild = rebuildState(target)
    // W60m: the press that builds old-기준 motions again is said beside them (going, or where it stopped).
    const old = list.oldBase ? await rebuildableOldMotions(target) : []
    const oldBase = list.oldBase || rebuild ? {
      names: old.map(({ label }) => label), toBuild: old.filter(({ rebuilt }) => !rebuilt).map(({ label }) => label), ...(rebuild && { rebuild })
    } : undefined
    const withState = { ...list, ...(oldBase && { oldBase }) }
    if (!withState.pick?.jobs.length) return withState
    await runService().assetRuns(target.root, target.assetId)
    return { ...withState, pick: { ...withState.pick, jobs: withState.pick.jobs.map((job) => withRuns(target, job)) } }
  })
  ipcMain.handle(MOTIONS_IPC.rebuildOld, async (_event, target: Omit<StageTarget, 'stageId'>, worker: RunWorker) =>
    rebuildOldMotions(target, worker, await python()))
  ipcMain.handle(MOTIONS_IPC.stopRebuild, (_event, target: Omit<StageTarget, 'stageId'>) => stopRebuild(target))
  ipcMain.handle(MOTIONS_IPC.chooseHand, (_event, target: StageTarget, keep: string[]) => chooseHandConflicts(target, keep))
  ipcMain.handle(MOTIONS_IPC.pick, async (_event, target: Omit<StageTarget, 'stageId'>, request: PickRequest, worker: RunWorker) =>
    pickMotion(target, request, worker, await python()))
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
  ipcMain.handle(MOTIONS_IPC.switchPicture, (_event, target: StageTarget, seenDraftHash: string | null) => switchMotionPicture(target, seenDraftHash))
  ipcMain.handle(MOTIONS_IPC.stopPick, (_event, target: Omit<StageTarget, 'stageId'>, name: string) =>
    stopPickMotion(target, name))
  // W99 k4 ②안: the motion is made at once and waits on its plan; a run that cannot start is said, the motion stays.
  ipcMain.handle(MOTIONS_IPC.planMotion, async (_event, target: Omit<StageTarget, 'stageId'>, request: PlanMotionRequest, worker: RunWorker) => withMotionActions((async () => {
    const stageId = await createPlannedMotion(target, { name: request.name, description: request.description ?? '', loop: request.loop, reference: request.reference })
    const started = await runService().start({ target: { ...target, stageId }, task: { kind: 'motionPlan' }, worker, seenDraftHash: null })
    return { stageId, error: started.ok ? null : started.error }
  })()))
  ipcMain.handle(MOTIONS_IPC.requestPlan, async (_event, target: StageTarget, worker: RunWorker) => {
    const started = await runService().start({ target, task: { kind: 'motionPlan' }, worker, seenDraftHash: null })
    return { error: started.ok ? null : started.error }
  })
  ipcMain.handle(MOTIONS_IPC.planDirection, (_event, target: StageTarget, dir: Direction, name?: string) =>
    withMotionActions(createPlannedDirection(target, dir, name)))
  ipcMain.handle(MOTIONS_IPC.editPlan, async (_event, target: StageTarget, cuts: AiPlanCut[]) => {
    await savePlannedCuts(target, cuts, readPlanRules((await python()).resourceRoot), 'draft')
    return openMotion(target)
  })
  ipcMain.handle(MOTIONS_IPC.widenPlan, async (_event, target: StageTarget, wide: number) => {
    await widenPlan(target, wide)
    return openMotion(target)
  })
  ipcMain.handle(MOTIONS_IPC.tryCut, async (_event, target: Omit<StageTarget, 'stageId'>, doc: MotionDoc, cut: number, dir: Direction | null, skipCutCleanup?: boolean) =>
    tryCut(target, { doc, cut, dir, skipCutCleanup }, await python()))
  ipcMain.handle(MOTIONS_IPC.keyEdit, (_event, target: Omit<StageTarget, 'stageId'>, doc: MotionDoc, defaultId?: string) => keyEditDraft(target, doc, defaultId))
  ipcMain.handle(MOTIONS_IPC.setGoal, (_event, target: Omit<StageTarget, 'stageId'>, goal: CharacterGoal) => setGoal(target, goal))
  ipcMain.handle(MOTIONS_IPC.heldArm, (_event, target: Omit<StageTarget, 'stageId'>, arm: HeldArm) => setHeldArm(target, arm))
  ipcMain.handle(MOTIONS_IPC.open, (_event, target: StageTarget) => openMotion(target))
  ipcMain.handle(MOTIONS_IPC.rigPlanBones, async (_event, ...[target, sourceVersion]: Parameters<AixelMotionsApi['rigPlanBones']>) => {
    const { asset, stage } = await motionContext(target)
    const settings = await readMotion(stage)
    if (settings.source.version !== sourceVersion) throw new Error('기준 그림이 바뀌었습니다')
    const layer = findRigLayer((await readPinned(asset, settings.source)).document)
    if (!layer?.skeleton) return []
    const names = motionBodyNames(assetBodyTemplate(asset.meta))
    return layer.skeleton.bones.map(({ id, parent }, index) => {
      const jointPart = layer.parts.find((part) => (part.joint ?? part.id) === id)
      const part = jointPart ?? layer.parts.find(({ bones }) => bones?.includes(id))
      const boneName = names?.[id] ?? knownPartLabel(id)
      const label = jointPart ? (names?.[id] ?? jointPart.name)
        : boneName ?? [part?.name, `뼈 ${index + 1}`].filter(Boolean).join(' · ')
      return {
        id, parent, label,
        part: part ? {
          id: part.id,
          shapes: layer.shapes.filter(({ partId }) => partId === part.id).map(({ id, name }) => ({ id, name }))
        } : null
      }
    })
  })
  ipcMain.handle(MOTIONS_IPC.removedModelCuts, async (_event, ...[target, version, latest]: Parameters<AixelMotionsApi['removedModelCuts']>) => {
    const { asset, stage } = await motionContext(target)
    const { model } = await readMotion(stage)
    if (!model || model.version !== version) throw new Error('기준으로 삼은 내 동작 판이 바뀌었습니다')
    const [before, after] = await Promise.all([
      readLibraryVersion(asset.lib, 'motion', model.motionId, version),
      readLibraryVersion(asset.lib, 'motion', model.motionId, latest)
    ])
    if (before.kind !== 'motion' || after.kind !== 'motion') throw new Error('내 동작의 판을 읽지 못했습니다')
    return diffMotion(before, after).removed.length
  })
  ipcMain.handle(MOTIONS_IPC.create, (_event, target: Omit<StageTarget, 'stageId'>, request: MotionRequest) => createMotion(target, request))
  ipcMain.handle(MOTIONS_IPC.plan, (_event, target: StageTarget, plan: MotionPlan) => withMotionActions(saveMotionPlan(target, plan)))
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
  ipcMain.handle(MOTIONS_IPC.pose, async (_event, target: Omit<StageTarget, 'stageId'>, action: PoseAction) =>
    poseSession(target, action, await python()))
  ipcMain.handle(MOTIONS_IPC.fromModel, async (_event, target: Omit<StageTarget, 'stageId'>, request: ModelMotionRequest) =>
    withMotionActions(createModelMotion(target, request, await python())))
  ipcMain.handle(MOTIONS_IPC.takeModel, async (_event, target: StageTarget, choices: ModelMotionChoice[], skipCutCleanup?: boolean) => {
    const answer = await withMotionActions(takeModelVersion(target, choices, await python(), skipCutCleanup))
    return { ...answer, view: await openMotion(target) }
  })
  ipcMain.handle(MOTIONS_IPC.attachShort, async (_event, target: StageTarget, skipCutCleanup?: boolean) => {
    // review-runrace 1: a rig build outside the run queue holds a claim so 「초안 버리기」 waits for it.
    const settings = await python()
    await runService().withStageClaim(target, () => attachShortShapes(target, settings, skipCutCleanup))
    return openMotion(target)
  })
  // 「그래도 짓기」 is a person's choice on the app screen: only this handler calls it (no AI tool, no CLI command).
  ipcMain.handle(MOTIONS_IPC.buildPastReview, async (event, target: StageTarget, runId: string, seenDraftHash: string | null, skipCutCleanup?: boolean) =>
    withMotionActions(buildPastMotionReview(target, { runId, seenDraftHash, skipCutCleanup }, await python(), (phase) => {
      if (!event.sender.isDestroyed()) event.sender.send(MOTIONS_IPC.buildPastReviewProgress, target, runId, phase)
    })))
}
