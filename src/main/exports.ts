import { ipcMain } from 'electron'
import { openLibrary } from '../core/library'
import { assetGameState, sendToGame } from '../core/sendToGame'
import { EXPORT_IPC, sentText, type SendResult } from '../shared/api'
import { getStageRunOptions } from './stages'

type AssetTarget = { root: string; assetId: string }

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** 게임에 보내기 (M3). The stage watcher sees `exported/v<N>.json` and tells the screens. */
export function registerExportIpc(): void {
  ipcMain.handle(EXPORT_IPC.send, async (_event, target: AssetTarget, version: number): Promise<SendResult> => {
    try {
      const sent = await sendToGame(await openLibrary(target.root), target.assetId, version, await getStageRunOptions())
      return { ok: true, ...sent, message: sentText(sent) }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(EXPORT_IPC.info, async (_event, target: AssetTarget) => {
    try {
      return { ok: true, info: await assetGameState(await openLibrary(target.root), target.assetId) }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
}
