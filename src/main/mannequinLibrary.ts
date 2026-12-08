import { dialog, ipcMain } from 'electron'
import { DIRECTION_AZIMUTH, ELEVATION_RANGE, MANNEQUIN_STAGE } from '../shared/mannequin'
import {
  MANNEQUIN_LIBRARY_IPC, type MannequinDocAction, type MannequinDocKind, type PreviewModel, type SheetRequest, type SheetSaved
} from '../shared/mannequinLibrary'
import { previewFit, type MotionDoc } from '../shared/mannequinMotion'
import { openAsset } from '../core/asset'
import { listAssetIds, openLibrary, type Library } from '../core/library'
import { actLibraryDoc, listMannequinLibrary, openLibraryDoc, startMotion } from '../core/mannequinLibrary'
import { motionSheet, writeMotionSheet } from '../core/mannequinSheet'
import type { PixelDocument } from '../core/methods/pixel/document'
import { mannequinLayer } from '../core/methods/pixel/mannequin'
import { StageStore } from '../core/stage'

/** Characters with a confirmed 모형 판: their model can show a library motion (newest version each). */
async function previews(lib: Library): Promise<PreviewModel[]> {
  const out: PreviewModel[] = []
  for (const assetId of await listAssetIds(lib)) {
    try {
      const asset = await openAsset(lib, assetId)
      if (asset.meta.method !== 'pixel' || !asset.meta.mannequin) continue
      const version = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion()
      const found = version && mannequinLayer(version.document)
      if (!version || !found) continue
      out.push({ assetId, name: asset.meta.name, version: version.version, fit: found.layer.mannequin, canvas: { width: version.document.width, height: version.document.height } })
    } catch { /* An asset that cannot be read is listed on the library screen with its reason, not here. */ }
  }
  return out
}

async function saveSheet(lib: Library, id: string, request: SheetRequest): Promise<SheetSaved | null> {
  const view = await openLibraryDoc(lib, 'motion', id)
  if (view.hash !== request.hash) throw new Error('그사이 동작이 바뀌었습니다. 다시 읽고 저장해 주세요.')
  const azimuth = DIRECTION_AZIMUTH[request.direction]
  if (azimuth === undefined) throw new Error(`모르는 방향입니다: ${request.direction}`)
  if (!(request.elevation >= ELEVATION_RANGE[0] && request.elevation <= ELEVATION_RANGE[1])) throw new Error('내려다보기는 0–90°입니다.')
  if (![1, 2, 4].includes(request.zoom)) throw new Error('배율은 1배, 2배, 4배입니다.')
  const motion = view.document as MotionDoc
  const model = request.preview ? (await previews(lib)).find((p) => p.assetId === request.preview) : null
  if (request.preview && !model) throw new Error('고른 캐릭터의 확정한 모형 판이 없습니다.')
  if (model && model.fit.template !== motion.template) throw new Error('동작과 캐릭터 모형의 틀이 다릅니다.')
  const view3d = { azimuth, elevation: request.elevation }
  // The character's own 04 canvas only in the view it was fitted in; other views get one box for every cut.
  const own = model && model.fit.view.azimuth === azimuth && model.fit.view.elevation === request.elevation
  const fit = model ? { ...model.fit, view: view3d } : previewFit(motion.template, view3d)
  const result = motionSheet(motion, fit, request.direction, own ? model.canvas : null, { zoom: request.zoom, joints: request.joints })
  const chosen = await dialog.showOpenDialog({ title: 'PNG 시트를 저장할 폴더', properties: ['openDirectory', 'createDirectory'] })
  const folder = chosen.filePaths[0]
  if (chosen.canceled || !folder) return null
  return { folder, files: await writeMotionSheet(folder, result), json: result.json }
}

async function reply<T>(operation: () => Promise<T>) {
  try {
    return { ok: true as const, value: await operation() }
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
  }
}

export function registerMannequinLibraryIpc(): void {
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.list, (_e, root: string) => reply(async () => listMannequinLibrary(await openLibrary(root))))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.startMotion, (_e, root: string, defaultId: string) => reply(async () => startMotion(await openLibrary(root), defaultId)))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.open, (_e, root: string, kind: MannequinDocKind, id: string) => reply(async () => openLibraryDoc(await openLibrary(root), kind, id)))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.act, (_e, root: string, kind: MannequinDocKind, id: string, action: MannequinDocAction) =>
    reply(async () => actLibraryDoc(await openLibrary(root), kind, id, action)))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.previews, (_e, root: string) => reply(async () => previews(await openLibrary(root))))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.saveSheet, (_e, root: string, id: string, request: SheetRequest) => reply(async () => saveSheet(await openLibrary(root), id, request)))
}
