import { ipcMain } from 'electron'
import type { RunTool } from '../shared/runs'
import { OPTION_LAB_IPC, type LabKindSettings, type LabPair, type LabPicture, type LabPixelSettings, type LabReply, type LabRequestSettings, type LabSwap } from '../shared/optionLab'
import { labPixels, labPoses, labRequests } from './optionLab'
import { labKinds } from './optionLabKinds'
import { getStageRunOptions } from './stages'

async function reply<T>(work: () => Promise<T>): Promise<LabReply<T>> {
  try {
    return { ok: true, value: await work() }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** W108 옵션 확인. A newer picture request stops the one before it. */
export function registerOptionLabIpc(): void {
  const running = new Map<string, AbortController>()
  const newest = (name: string): AbortSignal => {
    running.get(name)?.abort()
    const controller = new AbortController()
    running.set(name, controller)
    return controller.signal
  }
  ipcMain.handle(OPTION_LAB_IPC.request, (_event, root: string, words: string, pair: LabPair<LabRequestSettings>) =>
    reply(async () => labRequests(root, words, pair, await getStageRunOptions())))
  ipcMain.handle(OPTION_LAB_IPC.pixels, (_event, root: string, picture: LabPicture, pair: LabPair<LabPixelSettings>) => {
    const signal = newest('pixels')
    return reply(async () => labPixels(root, picture, pair, await getStageRunOptions(), signal))
  })
  ipcMain.handle(OPTION_LAB_IPC.kind, (_event, root: string, picture: LabPicture, pair: LabPair<LabKindSettings>, swaps: LabSwap[]) => {
    const signal = newest(pair.now.settings.kind)
    return reply(async () => labKinds(root, picture, pair, swaps, await getStageRunOptions(), signal))
  })
  ipcMain.handle(OPTION_LAB_IPC.pose, (_event, tool: RunTool, words: LabPair<string>) =>
    reply(async () => labPoses(tool, words, await getStageRunOptions())))
}
