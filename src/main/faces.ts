import { BrowserWindow, dialog, ipcMain } from 'electron'
import { writeFile } from 'node:fs/promises'
import { faceGif } from '../core/stages/faceGif'
import { faceAction } from '../core/stages/faces'
import type { FaceAction } from '../shared/face'
import { FACE_IPC, type FaceGifAsk } from '../shared/faceApi'

type AssetTarget = { root: string; assetId: string }

export function registerFacesIpc(): void {
  ipcMain.handle(FACE_IPC.act, (_event, target: AssetTarget, action: FaceAction) => faceAction(target, action))
  ipcMain.handle(FACE_IPC.gif, async (event, target: AssetTarget, ask: FaceGifAsk) => {
    const view = await faceAction(target, { type: 'open' })
    const { bytes, name } = faceGif(view, ask)
    const options = { defaultPath: `${name}.gif`, filters: [{ name: 'GIF', extensions: ['gif'] }] }
    const owner = BrowserWindow.fromWebContents(event.sender)
    const { canceled, filePath } = await (owner ? dialog.showSaveDialog(owner, options) : dialog.showSaveDialog(options))
    if (canceled || !filePath) return false
    await writeFile(filePath, bytes)
    return true
  })
}
