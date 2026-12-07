import { ipcMain } from 'electron'
import { openLibrary } from '../core/library'
import { assetGameState, sendToGame } from '../core/sendToGame'
import { josa, ro } from '../shared/korean'
import { EXPORT_IPC, type SendResult } from '../shared/api'

type AssetTarget = { root: string; assetId: string }

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** 게임에 보내기 (M3). The stage watcher sees `exported/v<N>.json` and tells the screens. */
export function registerExportIpc(): void {
  ipcMain.handle(EXPORT_IPC.send, async (_event, target: AssetTarget, version: number): Promise<SendResult> => {
    try {
      const sent = await sendToGame(await openLibrary(target.root), target.assetId, version)
      const older = sent.olderSourceMotions
      const warning = older?.length ? ` 옛 04 기준으로 확정한 동작도 함께 보냈습니다 (${older.join(', ')}).` : ''
      return {
        ok: true, ...sent,
        message: `v${sent.version}${josa(sent.version, '을', '를')} 게임에 보낸 판 v${sent.exportVersion}${ro(sent.exportVersion)} 내보내기 폴더에 썼습니다. game-workbench가 가져갈 수 있습니다.${warning}`
      }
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
