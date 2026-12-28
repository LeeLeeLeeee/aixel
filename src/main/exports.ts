import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { readAiAssetRecords } from '../core/aiAssetRecord'
import { readAiRecordGames } from '../core/aiAssetInventory'
import { aiAssetCsv, type AiAssetRecord } from '../shared/aiAssetRecord'
import { colorVariant } from '../core/colorVariant'
import type { ColorVariantAction, ColorVariantResult } from '../shared/colorVariant'
import { characterPaletteFix } from '../core/characterPaletteFix'
import { prepareMotionGif, previewMotionGif } from '../core/methods/pixel/exportGif'
import type { GifScale, MotionGifPreviewResult, MotionGifSaveResult, MotionGifSource } from '../shared/motionGif'
import { exportPixelPng } from '../core/methods/pixel/exportPng'
import { SendCheckError } from '../core/sendCheckError'
import { captureError, handleErrorIpc } from './errorJournal'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { readSendParts } from '../core/sendParts'
import { openLibrary, libraryPaths } from '../core/library'
import { assetGameState, inspectLayeredProp, readExportPreview, saveWeaponFills, sendToGame } from '../core/sendToGame'
import { effectSetExportFolder, inspectEffects, sendEffect, sendEffectSet } from '../core/sendEffects'
import { assetIncludedIn } from '../core/summary'
import { EXPORT_IPC, sentText, type EffectSendEntry, type EffectSendOutcome, type SendResult } from '../shared/api'
import type { WeaponFills, ExpectedExportVersions, ExportPreviewResult, PaletteFixAction, PaletteFixResult, PaletteFixTarget } from '../shared/exportPreview'
import { openAsset } from '../core/asset'
import { readPublishedBundle } from '../core/exportBundle'
import { openWorkbench } from './openWorkbench'
import { getExportOptions } from './stageSettings'
import { pixelIdle } from './stages'

type AssetTarget = { root: string; assetId: string; gameId?: string | null }

function captureSendError(error: unknown): void {
  captureError(error, error instanceof SendCheckError ? error.details : undefined)
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** 게임에 보내기 (M3). The stage watcher sees `exported/v<N>.json` and tells the screens. */
export function registerExportIpc(): void {
  const aiRecordGames = () => readAiRecordGames(process.env.AIXEL_WORKBENCH_CONFIG ??
    join(app.getPath('appData'), 'game-workbench', 'config.json'))
  ipcMain.handle(EXPORT_IPC.aiRecordGames, async () =>
    (await aiRecordGames()).map(({ id, name }) => ({ id, name })))
  ipcMain.handle(EXPORT_IPC.aiAssetRecords, async (_event, root: string, gameId: string) => {
    const game = (await aiRecordGames()).find(({ id }) => id === gameId)
    if (!game) throw new Error('Workbench에서 게임을 찾을 수 없습니다.')
    return readAiAssetRecords(root, game)
  })
  ipcMain.handle(EXPORT_IPC.saveAiAssetRecords, async (event, rows: Omit<AiAssetRecord, 'image'>[]) => {
    const options = { defaultPath: 'AI를 쓴 에셋 기록.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] }
    const owner = BrowserWindow.fromWebContents(event.sender)
    const { canceled, filePath } = await (owner ? dialog.showSaveDialog(owner, options) : dialog.showSaveDialog(options))
    if (canceled || !filePath) return false
    await writeFile(filePath, aiAssetCsv(rows), 'utf8')
    return true
  })
  ipcMain.handle(EXPORT_IPC.saveWeaponFills, async (_event, target: AssetTarget, hash: string, changes: WeaponFills) =>
    saveWeaponFills(await openLibrary(target.root), target.assetId, target.gameId, hash, changes))
  ipcMain.handle(EXPORT_IPC.colorVariant, async (_event, target: AssetTarget, action: ColorVariantAction): Promise<ColorVariantResult> => {
    try {
      return { ok: true, ...await colorVariant(target.root, target.assetId, action) }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(EXPORT_IPC.motionGifPreview, async (_event, source: MotionGifSource): Promise<MotionGifPreviewResult> => {
    try {
      return { ok: true, preview: await previewMotionGif(source) }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(EXPORT_IPC.motionGifSave, async (event, source: MotionGifSource, frameIds: string[], scale: GifScale): Promise<MotionGifSaveResult> => {
    try {
      const gif = await prepareMotionGif(source, frameIds, scale)
      const options = { defaultPath: gif.filename, filters: [{ name: 'GIF', extensions: ['gif'] }] }
      const owner = BrowserWindow.fromWebContents(event.sender)
      const { canceled, filePath } = await (owner ? dialog.showSaveDialog(owner, options) : dialog.showSaveDialog(options))
      if (canceled || !filePath) return { ok: true, saved: false }
      await gif.write(filePath)
      return { ok: true, saved: true }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
  handleErrorIpc(EXPORT_IPC.png, 'PNG 내보내기', 'send-publish', async (_event, target: AssetTarget, version: number) => {
    const lib = await openLibrary(target.root)
    const asset = await openAsset(lib, target.assetId)
    const name = asset.meta.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || target.assetId
    const path = await dialog.showSaveDialog({ defaultPath: `${name}.png`, filters: [{ name: 'PNG', extensions: ['png'] }] })
    if (path.canceled || !path.filePath) return { ok: true as const, saved: false }
    await exportPixelPng(lib, target.assetId, path.filePath, { mode: 'merged', version })
    return { ok: true as const, saved: true }
  })
  handleErrorIpc(EXPORT_IPC.send, '게임에 보내기', 'send-publish', async (event, target: AssetTarget, version: number, gameId?: string | null, expectedVersions?: ExpectedExportVersions, allowOmittedPriorMotions?: boolean, expectedParts?: string): Promise<SendResult> => {
    try {
      const sent = await sendToGame(await openLibrary(target.root), target.assetId, version, {
        ...await getExportOptions(), exportGameId: gameId, expectedVersions, allowOmittedPriorMotions, expectedParts,
        confirmProp: async (name, cuts, hasConfirmed) => {
          const win = BrowserWindow.fromWebContents(event.sender)
          if (!win) throw new Error('창이 없습니다')
          const remove = cuts === 1
          const buttons = hasConfirmed ? ['지금 것 확정하고 보내기', '확정한 판만 보내기', '그만두기'] : [remove ? '빼고 보내기' : '확정하고 보내기', '그만두기']
          const answer = await dialog.showMessageBox(win, {
            type: 'question', defaultId: 0, cancelId: buttons.length - 1, buttons,
            message: hasConfirmed ? `「${name}」의 성공 연출은 어느 판을 보낼까요?` : `「${name}」의 성공 연출${remove ? '을 빼고' : ` ${cuts}컷을 확정하고`} 보낼까요?`,
            detail: hasConfirmed
              ? `지금 것을 확정하면 ${remove ? '성공 연출을 뺍니다' : `${cuts}컷을 보냅니다`}. 확정한 판만 보내면 작업본은 그대로 남습니다.`
              : '작업본의 변경이 아직 확정한 판에 들어가지 않았습니다. 그만두면 작업본은 그대로 남습니다.'
          })
          if (answer.response === 0) return 'draft'
          return hasConfirmed && answer.response === 1 ? 'confirmed' : 'cancel'
        }
      })
      return { ok: true, ...sent, message: sentText(sent) }
    } catch (error) {
      captureSendError(error)
      return { ok: false, error: messageOf(error) }
    }
  }, (target, version, gameId) => ({ root: target?.root, assetId: target?.assetId, versionId: String(version), gameId: gameId ?? undefined }))
  ipcMain.handle(EXPORT_IPC.workbench, async (_event, target: AssetTarget, exportVersion: number) => {
    try {
      const lib = await openLibrary(target.root)
      const asset = await openAsset(lib, target.assetId)
      const bundle = await readPublishedBundle(asset, target.gameId)
      if (!bundle || exportVersion !== bundle.exportJson.exportVersion) {
        throw new Error('보낸 묶음이 바뀌었습니다. 다시 읽어 주세요.')
      }
      const gameId = bundle.exportJson.targetProfile?.gameId ?? bundle.exportJson.profile?.gameId
      if (!gameId?.trim()) throw new Error('보낸 묶음에 연결한 게임이 없습니다.')
      await openWorkbench(app.getAppPath(), { screen: 'aixel-import', library: lib.root, gameId, assetId: asset.meta.assetId, exportVersion })
      return { ok: true }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(EXPORT_IPC.characterPaletteFix, async (_event, target: PaletteFixTarget, action: PaletteFixAction): Promise<PaletteFixResult> => {
    try {
      return { ok: true, ...await characterPaletteFix(target, action, () => pixelIdle(target)) }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(EXPORT_IPC.inspectSendParts, async (_event, target: AssetTarget, version: number) =>
    readSendParts(await openLibrary(target.root), target.assetId, version))
  ipcMain.handle(EXPORT_IPC.inspectCharacterSend, async (_event, target: AssetTarget): Promise<ExportPreviewResult> => {
    try {
      return { ok: true, preview: await readExportPreview(await openLibrary(target.root), target.assetId, target.gameId) }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(EXPORT_IPC.inspectLayeredProp, async (_event, target: AssetTarget, version: number, gameId: string | null) =>
    inspectLayeredProp(await openLibrary(target.root), target.assetId, version, gameId))
  ipcMain.handle(EXPORT_IPC.inspectEffects, async (_event, root: string, entries: EffectSendEntry[], gameId: string | null) =>
    inspectEffects(await openLibrary(root), entries, gameId))
  handleErrorIpc(EXPORT_IPC.sendEffectSet, '게임에 보내기', 'send-publish', async (_event, root: string, setId: string, entries: EffectSendEntry[], gameId: string | null): Promise<EffectSendOutcome> => {
    try {
      return await sendEffectSet(await openLibrary(root), setId, entries, gameId, undefined, captureSendError)
    } catch (error) {
      captureError(error)
      return { state: 'failed', error: messageOf(error) }
    }
  }, (root, setId, _entries, gameId) => ({ root, assetId: setId, gameId: gameId ?? undefined }))
  handleErrorIpc(EXPORT_IPC.sendEffect, '게임에 보내기', 'send-publish', async (_event, root: string, entry: EffectSendEntry, gameId: string | null): Promise<EffectSendOutcome> => {
    try {
      return await sendEffect(await openLibrary(root), entry, gameId, undefined, captureSendError)
    } catch (error) {
      captureError(error)
      return { state: 'failed', error: messageOf(error) }
    }
  }, (root, entry, gameId) => ({ root, assetId: entry?.assetId, versionId: entry && String(entry.version), gameId: gameId ?? undefined }))
  // 사용성 16: 「폴더 열기」 after a send. The asset's folder exists once it was sent; `exports/` always does.
  ipcMain.handle(EXPORT_IPC.open, async (_event, target: { root: string; assetId?: string; gameId?: string | null; effectSet?: boolean }) => {
    try {
      const lib = await openLibrary(target.root)
      if (target.assetId && target.effectSet) {
        const failed = await shell.openPath(await effectSetExportFolder(lib, target.assetId, target.gameId))
        return failed ? { ok: false, error: failed } : { ok: true }
      }
      const bundle = target.assetId && target.gameId !== undefined ? await readPublishedBundle(await openAsset(lib, target.assetId), target.gameId) : null
      if (!bundle && target.gameId) throw new Error('받는 게임에 보낸 묶음이 없습니다.')
      const failed = await shell.openPath(bundle?.dir ?? (target.assetId ? libraryPaths.export(lib.root, target.assetId) : libraryPaths.exports(lib.root)))
      return failed ? { ok: false, error: failed } : { ok: true }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(EXPORT_IPC.info, async (_event, target: AssetTarget & { withBundle?: boolean }) => {
    try {
      const lib = await openLibrary(target.root)
      const [info, includedIn] = await Promise.all([assetGameState(lib, target.assetId, target.withBundle), assetIncludedIn(lib, target.assetId)])
      return { ok: true, info: { ...info, ...(includedIn.length > 0 && { includedIn }) } }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
}
