import { dialog, ipcMain } from 'electron'
import { basename, extname } from 'node:path'
import { PALETTE_IPC, type PaletteEdit, type PaletteListReply, type PaletteReply } from '../shared/palettes'
import { openAsset, type AssetHandle } from '../core/asset'
import { openLibrary, type Library } from '../core/library'
import {
  createPalette, listPalettes, paletteUsage, previewPaletteSave,
  readPalette, readPaletteFile, readPalettePicture, removePalette, savePalette, usedPictureColors, writePaletteGpl
} from '../core/palette'

async function reply<T>(root: string, work: (lib: Library) => Promise<T>): Promise<PaletteReply<T>> {
  try {
    return { ok: true, value: await work(await openLibrary(root)) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function openPaletteAsset(lib: Library, id: string): Promise<AssetHandle> {
  if (typeof id !== 'string' || !id || id.startsWith('.') || /[/\\\0]/.test(id)) {
    throw new Error('에셋 ID가 올바르지 않습니다.')
  }
  return openAsset(lib, id)
}

async function confirmedPicture(asset: AssetHandle) {
  if (asset.meta.method !== 'pixel') throw new Error(`「${asset.meta.name}」에서는 픽셀 팔레트를 읽을 수 없습니다.`)
  const doc = await readPalettePicture(asset)
  if (!doc) throw new Error(`「${asset.meta.name}」에 확정한 픽셀 그림이 없어 색을 읽지 못했습니다.`)
  return doc
}

export function registerPaletteIpc(): void {
  ipcMain.handle(PALETTE_IPC.list, async (_event, root: string): Promise<PaletteListReply> => {
    const result = await reply(root, listPalettes)
    if (!result.ok) return result
    const { palettes, unreadable } = result.value
    return { ok: true, value: palettes, ...(unreadable.length ? { unreadable } : {}) }
  })
  ipcMain.handle(PALETTE_IPC.read, (_event, root: string, id: string, version?: number) =>
    reply(root, (lib) => readPalette(lib, id, version)))
  ipcMain.handle(PALETTE_IPC.usage, (_event, root: string, id: string) =>
    reply(root, (lib) => paletteUsage(lib, id)))
  ipcMain.handle(PALETTE_IPC.picture, (_event, root: string, id: string) =>
    reply(root, async (lib) => {
      const asset = await openPaletteAsset(lib, id)
      const doc = await confirmedPicture(asset)
      return { frames: doc.frames.length, full: doc.palette, used: await usedPictureColors(asset, doc) }
    }))
  ipcMain.handle(PALETTE_IPC.create, (_event, root: string, name: string, source?: { assetId: string; usedOnly?: boolean }) =>
    reply(root, async (lib) => {
      if (!source) return createPalette(lib, name)
      const asset = await openPaletteAsset(lib, source.assetId)
      const doc = await confirmedPicture(asset)
      return createPalette(lib, name, source.usedOnly ? await usedPictureColors(asset, doc) : doc.palette)
    }))
  ipcMain.handle(PALETTE_IPC.importFile, (_event, root: string) => reply(root, async (lib) => {
    const picked = await dialog.showOpenDialog({
      title: '팔레트 파일 가져오기',
      properties: ['openFile'],
      filters: [{ name: '팔레트', extensions: ['gpl', 'json'] }]
    })
    const path = picked.filePaths[0]
    if (picked.canceled || !path) return null
    return createPalette(lib, basename(path, extname(path)), await readPaletteFile(path))
  }))
  ipcMain.handle(PALETTE_IPC.previewSave, (_event, root: string, id: string, edit: PaletteEdit) =>
    reply(root, (lib) => previewPaletteSave(lib, id, edit)))
  ipcMain.handle(PALETTE_IPC.save, (_event, root: string, id: string, edit: PaletteEdit) =>
    reply(root, (lib) => savePalette(lib, id, edit)))
  ipcMain.handle(PALETTE_IPC.exportGpl, (_event, root: string, id: string) => reply(root, async (lib) => {
    const palette = await readPalette(lib, id)
    const picked = await dialog.showSaveDialog({
      title: '팔레트 내보내기',
      defaultPath: `${id}.gpl`,
      filters: [{ name: 'GIMP 팔레트', extensions: ['gpl'] }]
    })
    if (picked.canceled || !picked.filePath) return null
    const path = picked.filePath.toLowerCase().endsWith('.gpl') ? picked.filePath : `${picked.filePath}.gpl`
    await writePaletteGpl(path, palette)
    return path
  }))
  ipcMain.handle(PALETTE_IPC.remove, (_event, root: string, id: string) =>
    reply(root, (lib) => removePalette(lib, id)))
}
