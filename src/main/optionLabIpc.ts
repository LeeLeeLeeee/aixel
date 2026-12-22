import { ipcMain } from 'electron'
import { OPTION_LAB_IPC, type LabPair, type LabPicture, type LabPixelSettings, type LabReply, type LabRequestSettings } from '../shared/optionLab'
import { labPixels, labRequests } from './optionLab'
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
  let latest: AbortController | null = null
  ipcMain.handle(OPTION_LAB_IPC.request, (_event, root: string, words: string, pair: LabPair<LabRequestSettings>) =>
    reply(async () => labRequests(root, words, pair, await getStageRunOptions())))
  ipcMain.handle(OPTION_LAB_IPC.pixels, (_event, root: string, picture: LabPicture, pair: LabPair<LabPixelSettings>) => {
    latest?.abort()
    const { signal } = latest = new AbortController()
    return reply(async () => labPixels(root, picture, pair, await getStageRunOptions(), signal))
  })
}
