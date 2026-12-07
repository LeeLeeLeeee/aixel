import { ipcMain } from 'electron'
import { confirmMotion, createMotion, keepMotionSource, listMotions, openMotion, rebaseMotion, saveMotionPlan } from '../core/stages/motions'
import { MOTIONS_IPC, type MotionPlan, type MotionRequest } from '../shared/motions'
import type { StageTarget } from '../shared/stages'

export function registerMotionsIpc(): void {
  ipcMain.handle(MOTIONS_IPC.list, (_event, target: Omit<StageTarget, 'stageId'>) => listMotions(target))
  ipcMain.handle(MOTIONS_IPC.open, (_event, target: StageTarget) => openMotion(target))
  ipcMain.handle(MOTIONS_IPC.create, (_event, target: Omit<StageTarget, 'stageId'>, request: MotionRequest) => createMotion(target, request))
  ipcMain.handle(MOTIONS_IPC.plan, (_event, target: StageTarget, plan: MotionPlan) => saveMotionPlan(target, plan))
  ipcMain.handle(MOTIONS_IPC.rebase, (_event, target: StageTarget) => rebaseMotion(target))
  ipcMain.handle(MOTIONS_IPC.keep, (_event, target: StageTarget) => keepMotionSource(target))
  ipcMain.handle(MOTIONS_IPC.confirm, (_event, target: StageTarget, hash: string) => confirmMotion(target, hash))
}
