import { SendCheckError } from '../core/sendCheckError'
import { captureError, handleErrorIpc } from './errorJournal'
import { ipcMain, shell } from 'electron'
import { openLibrary, libraryPaths } from '../core/library'
import { assetGameState, inspectLayeredProp, readExportPreview, sendToGame } from '../core/sendToGame'
import { inspectEffects, sendEffect, sendEffectSet } from '../core/sendEffects'
import { assetIncludedIn } from '../core/summary'
import { EXPORT_IPC, sentText, type EffectSendEntry, type EffectSendOutcome, type SendResult } from '../shared/api'
import type { ExpectedExportVersions, ExportPreviewResult } from '../shared/exportPreview'
import { getStageRunOptions } from './stages'

type AssetTarget = { root: string; assetId: string }

function captureSendError(error: unknown): void {
  captureError(error, error instanceof SendCheckError ? error.details : undefined)
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** 게임에 보내기 (M3). The stage watcher sees `exported/v<N>.json` and tells the screens. */
export function registerExportIpc(): void {
  handleErrorIpc(EXPORT_IPC.send, '게임에 보내기', 'send-publish', async (_event, target: AssetTarget, version: number, gameId?: string | null, expectedVersions?: ExpectedExportVersions): Promise<SendResult> => {
    try {
      const sent = await sendToGame(await openLibrary(target.root), target.assetId, version, {
        ...await getStageRunOptions(), exportGameId: gameId, expectedVersions
      })
      return { ok: true, ...sent, message: sentText(sent) }
    } catch (error) {
      captureSendError(error)
      return { ok: false, error: messageOf(error) }
    }
  }, (target, version, gameId) => ({ root: target?.root, assetId: target?.assetId, versionId: String(version), gameId: gameId ?? undefined }))
  ipcMain.handle(EXPORT_IPC.inspectCharacterSend, async (_event, target: AssetTarget): Promise<ExportPreviewResult> => {
    try {
      return { ok: true, preview: await readExportPreview(await openLibrary(target.root), target.assetId) }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(EXPORT_IPC.inspectLayeredProp, async (_event, target: AssetTarget, version: number, gameId: string | null) =>
    inspectLayeredProp(await openLibrary(target.root), target.assetId, version, gameId))
  ipcMain.handle(EXPORT_IPC.inspectEffects, async (_event, root: string, entries: EffectSendEntry[], gameId: string | null) =>
    inspectEffects(await openLibrary(root), entries, gameId))
  handleErrorIpc(EXPORT_IPC.sendEffectSet, '게임에 보내기', 'send-publish', async (_event, root: string, setId: string, entries: EffectSendEntry[], gameId: string | null): Promise<EffectSendOutcome> => {
    try {
      return await sendEffectSet(await openLibrary(root), setId, entries, gameId, await getStageRunOptions(), captureSendError)
    } catch (error) {
      captureError(error)
      return { state: 'failed', error: messageOf(error) }
    }
  }, (root, setId, _entries, gameId) => ({ root, assetId: setId, gameId: gameId ?? undefined }))
  handleErrorIpc(EXPORT_IPC.sendEffect, '게임에 보내기', 'send-publish', async (_event, root: string, entry: EffectSendEntry, gameId: string | null): Promise<EffectSendOutcome> => {
    try {
      return await sendEffect(await openLibrary(root), entry, gameId, await getStageRunOptions(), captureSendError)
    } catch (error) {
      captureError(error)
      return { state: 'failed', error: messageOf(error) }
    }
  }, (root, entry, gameId) => ({ root, assetId: entry?.assetId, versionId: entry && String(entry.version), gameId: gameId ?? undefined }))
  // 사용성 16: 「폴더 열기」 after a send. The asset's folder exists once it was sent; `exports/` always does.
  ipcMain.handle(EXPORT_IPC.open, async (_event, target: { root: string; assetId?: string }) => {
    try {
      const lib = await openLibrary(target.root)
      const failed = await shell.openPath(target.assetId ? libraryPaths.export(lib.root, target.assetId) : libraryPaths.exports(lib.root))
      return failed ? { ok: false, error: failed } : { ok: true }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(EXPORT_IPC.info, '보내기 상태 읽기', 'send-state', async (_event, target: AssetTarget) => {
    try {
      const lib = await openLibrary(target.root)
      const [info, includedIn] = await Promise.all([assetGameState(lib, target.assetId), assetIncludedIn(lib, target.assetId)])
      return { ok: true, info: { ...info, ...(includedIn.length > 0 && { includedIn }) } }
    } catch (error) {
      captureError(error)
      return { ok: false, error: messageOf(error) }
    }
  })
}
