import type { BodyPlanRef } from '../shared/bodyPlan'
import { dialog, ipcMain } from 'electron'
import { characterViewpoint, DIRECTION_AZIMUTH, ELEVATION_RANGE, MANNEQUIN_STAGE, type AssetViewpoint, type MannequinTemplateId } from '../shared/mannequin'
import {
  MANNEQUIN_LIBRARY_IPC, type BodyPlanAction, type BodyPlanSource, type MannequinDocAction, type MannequinDocKind, type PreviewModel, type SheetClash, type SheetRequest, type SheetSaved
} from '../shared/mannequinLibrary'
import { motionFit } from '../shared/bodyMotion'
import { previewFit, type MotionDoc } from '../shared/mannequinMotion'
import { characterRows, rowCuts } from '../shared/motionSheetRows'
import { openAsset } from '../core/asset'
import { listAssetIds, openLibrary, type Library } from '../core/library'
import { actLibraryDoc, copyMotion, listMannequinLibrary, openLibraryDoc, removeLibraryDoc, setMotionViewpoints, startBasicMotion, startMotion, startPoseSet } from '../core/mannequinLibrary'
import { motionSheet, sheetClashes, writeMotionSheet } from '../core/mannequinSheet'
import { actBodyPlan, listBodyPlans, openBodyPlan, readBodyPlanSketchSource, startBodyPlan } from '../core/bodyPlanLibrary'
import { usePlanForCharacter } from '../core/bodyPlanCharacter'
import type { PixelDocument } from '../core/methods/pixel/document'
import { mannequinLayer } from '../core/methods/pixel/mannequin'
import { weaponBoneOf } from '../core/methods/pixel/modelPose'
import { directionDefaults, PARTS } from '../core/stages/character'
import { poseContext } from '../core/stages/motionPose'
import { rigLayer } from '../core/stages/rigStages'
import type { AssetHandle } from '../core/asset'
import { StageStore, type VersionFile } from '../core/stage'
import { notifyLibraryMotionChanged } from './stages'

/** The model as the character's motions use it: an arms-out drawing lets its arms down (`motionFit`). */
function previewOf({ meta }: AssetHandle, version: VersionFile<PixelDocument>): PreviewModel | null {
  const found = mannequinLayer(version.document)
  if (!found) return null
  return { assetId: meta.assetId, name: meta.name, version: version.version, fit: motionFit(found.layer.mannequin, meta.initialPose), canvas: { width: version.document.width, height: version.document.height } }
}

/** W56b: whether the character's newest confirmed 부위 has a weapon part. */
async function hasWeapon(asset: AssetHandle): Promise<boolean> {
  const parts = await new StageStore<PixelDocument>(asset, PARTS).latestVersion()
  const layer = parts ? rigLayer(parts.document) : undefined
  return !!layer?.skeleton && weaponBoneOf(layer.skeleton, layer.parts) !== null
}

/** Characters with a confirmed 모형 판: their model can show a library motion (newest version each). */
async function previews(lib: Library): Promise<PreviewModel[]> {
  const out: PreviewModel[] = []
  for (const assetId of await listAssetIds(lib)) {
    try {
      const asset = await openAsset(lib, assetId)
      if (asset.meta.method !== 'pixel' || !asset.meta.mannequin) continue
      const version = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion()
      const model = version && previewOf(asset, version)
      if (model) out.push({ ...model, camera: characterViewpoint(await directionDefaults(asset), asset.meta).camera, weapon: await hasWeapon(asset) })
    } catch { /* An asset that cannot be read is listed on the library screen with its reason, not here. */ }
  }
  return out
}

/** The 모형 판 the person picked on screen, even when a newer one was confirmed since. */
async function previewVersion(lib: Library, pick: { assetId: string; version: number }): Promise<PreviewModel> {
  const asset = await openAsset(lib, pick.assetId)
  const model = asset.meta.method === 'pixel' && asset.meta.mannequin
    ? previewOf(asset, await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).readVersion(pick.version)) : null
  if (!model) throw new Error(`고른 캐릭터의 모형 ${pick.version}판을 읽지 못했습니다.`)
  return model
}

async function saveSheet(lib: Library, id: string, request: SheetRequest): Promise<SheetSaved | SheetClash | null> {
  const view = await openLibraryDoc(lib, 'motion', id)
  if (view.hash !== request.hash) throw new Error('그사이 동작이 바뀌었습니다. 다시 읽고 저장해 주세요.')
  const { flipFrom } = request
  if (flipFrom && DIRECTION_AZIMUTH[flipFrom] + DIRECTION_AZIMUTH[request.direction] !== 360) throw new Error(`${flipFrom}에서 뒤집을 수 없는 방향입니다: ${request.direction}`)
  const azimuth = DIRECTION_AZIMUTH[flipFrom ?? request.direction]
  if (azimuth === undefined) throw new Error(`모르는 방향입니다: ${request.direction}`)
  if (!(request.elevation >= ELEVATION_RANGE[0] && request.elevation <= ELEVATION_RANGE[1])) throw new Error('내려다보기는 0–90°입니다.')
  if (![1, 2, 4].includes(request.zoom)) throw new Error('배율은 1배, 2배, 4배입니다.')
  const motion = view.document as MotionDoc
  const model = request.preview ? await previewVersion(lib, request.preview) : null
  const view3d = { azimuth, elevation: request.elevation }
  // A character's 모형 keeps its 04 canvas and ground in every view; the template's own body gets one box for every cut.
  const fit = model ? { ...model.fit, view: view3d } : previewFit(motion, view3d)
  const options = { zoom: request.zoom, joints: request.joints, floor: request.floor }
  const row = request.posed && model ? characterRows(await poseContext(await openAsset(lib, model.assetId)), motion, id).find(({ dir }) => dir === request.direction) : undefined
  if (request.posed && !row) throw new Error(`이 캐릭터가 쓰지 않는 방향입니다: ${request.direction}`)
  const result = row && model
    ? motionSheet(motion, row.fit, row.dir, null, { ...options, mirror: !!row.flip, frames: rowCuts(motion, row).cuts })
    : motionSheet(motion, fit, request.direction, model?.canvas ?? null, { ...options, mirror: !!flipFrom })
  let folder = request.folder
  if (!folder) {
    const chosen = await dialog.showOpenDialog({ title: 'PNG 시트를 저장할 폴더', properties: ['openDirectory', 'createDirectory'] })
    folder = chosen.filePaths[0]
    if (chosen.canceled || !folder) return null
  }
  const clashes = await sheetClashes(folder, result)
  if ((clashes.overwrite.length || clashes.remove.length) && !request.replace) return { kind: 'clash', folder, ...clashes }
  return { kind: 'saved', folder, files: await writeMotionSheet(folder, result), json: result.json, outside: result.outside.map((i) => i + 1) }
}

async function reply<T>(operation: () => Promise<T>) {
  try {
    return { ok: true as const, value: await operation() }
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
  }
}

export function registerMannequinLibraryIpc(): void {
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.list, (_e, root: string, withRemoval?: boolean) => reply(async () => listMannequinLibrary(await openLibrary(root), withRemoval)))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.startMotion, (_e, root: string, defaultId: string | BodyPlanRef, viewpoint?: AssetViewpoint) => reply(async () => startMotion(await openLibrary(root), defaultId, viewpoint)))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.setViewpoints, (_e, root: string, id: string, viewpoints: AssetViewpoint[]) => reply(async () => setMotionViewpoints(await openLibrary(root), id, viewpoints)))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.startPoseSet, (_e, root: string, plan: MannequinTemplateId | BodyPlanRef) => reply(async () => startPoseSet(await openLibrary(root), plan)))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.startBasic, (_e, root: string, plan: BodyPlanRef, id: string, viewpoint?: AssetViewpoint) => reply(async () => startBasicMotion(await openLibrary(root), plan, id, viewpoint)))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.copyMotion, (_e, root: string, id: string, name?: string) => reply(async () => copyMotion(await openLibrary(root), id, name)))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.remove, (_e, root: string, kind: MannequinDocKind, id: string) =>
    reply(async () => {
      await removeLibraryDoc(await openLibrary(root), kind, id)
      if (kind === 'motion') notifyLibraryMotionChanged(root)
    }))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.open, (_e, root: string, kind: MannequinDocKind, id: string) => reply(async () => openLibraryDoc(await openLibrary(root), kind, id)))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.act, (_e, root: string, kind: MannequinDocKind, id: string, action: MannequinDocAction) =>
    reply(async () => {
      const view = await actLibraryDoc(await openLibrary(root), kind, id, action)
      if (kind === 'motion' && action.type === 'confirm') notifyLibraryMotionChanged(root)
      return view
    }))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.previews, (_e, root: string) => reply(async () => previews(await openLibrary(root))))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.saveSheet, (_e, root: string, id: string, request: SheetRequest) => reply(async () => saveSheet(await openLibrary(root), id, request)))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.bodies, (_e, root: string) => reply(async () => listBodyPlans(await openLibrary(root))))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.startBody, (_e, root: string, source: BodyPlanSource, label: string) => reply(async () => startBodyPlan(await openLibrary(root), source, label)))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.openBody, (_e, root: string, id: string) => reply(async () => openBodyPlan(await openLibrary(root), id)))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.bodySketchSource, (_e, root: string, id: string) => reply(async () => readBodyPlanSketchSource(await openLibrary(root), id)))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.actBody, (_e, root: string, id: string, action: BodyPlanAction) => reply(async () => actBodyPlan(await openLibrary(root), id, action)))
  ipcMain.handle(MANNEQUIN_LIBRARY_IPC.useBody, (_e, root: string, id: string) => reply(async () => usePlanForCharacter(await openLibrary(root), id)))
}
