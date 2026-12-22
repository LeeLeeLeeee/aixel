import { ipcMain } from 'electron'
import { EFFECT_SETS_IPC, type ColorSwap, type SetPhase, type SetPreview, type SetReply, type SetTemplateId } from '../shared/effectSets'
import { START_SHAPES_IPC, type StartShapeReply } from '../shared/startShapes'
import { openAsset } from '../core/asset'
import { readEffectData } from '../core/effectAssets'
import { readPath, withPathLock } from '../core/effectPaths'
import {
  createEffectSet, effectChoices, effectSetView, listEffectSets, makeEffectSetVariant, makeEffectVariant, newPhaseEffect,
  redoEffectSet, saveEffectSetVersion, saveSetPreview, setPhaseEffect, setTravelPath, undoEffectSet, upgradePhase
} from '../core/effectSets'
import { openLibrary, type Library } from '../core/library'
import {
  duplicateStartShape, listStartShapes, moveStartShape, removeStartShape, renameStartShape, saveStartShapeFrom
} from '../core/startShapes'

async function reply<T>(root: string, work: (lib: Library) => Promise<T>): Promise<SetReply<T> & StartShapeReply<T>> {
  try {
    return { ok: true, value: await work(await openLibrary(root)) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** M33c 스킬 그림 묶음, 색 변형, 시작 모양. */
export function registerEffectSetIpc(): void {
  const S = EFFECT_SETS_IPC
  ipcMain.handle(S.list, (_e, root: string) => reply(root, listEffectSets))
  ipcMain.handle(S.read, (_e, root: string, setId: string) => reply(root, (lib) => effectSetView(lib, setId)))
  ipcMain.handle(S.create, (_e, root: string, input: { template: SetTemplateId; name: string; gameId?: string | null }) =>
    reply(root, async (lib) => effectSetView(lib, await createEffectSet(lib, input))))
  ipcMain.handle(S.setPhase, (_e, root: string, setId: string, phase: SetPhase, assetId: string | null) =>
    reply(root, (lib) => setPhaseEffect(lib, setId, phase, assetId)))
  ipcMain.handle(S.upgrade, (_e, root: string, setId: string, phase: SetPhase) => reply(root, (lib) => upgradePhase(lib, setId, phase)))
  ipcMain.handle(S.setTravelPath, (_e, root: string, setId: string, path: { pathId: string; revision: number } | null) =>
    reply(root, (lib) => path ? withPathLock(lib.root, path.pathId, async () => {
      await readPath(lib.root, path)
      return setTravelPath(lib, setId, path)
    }) : setTravelPath(lib, setId, null)))
  ipcMain.handle(S.savePreview, (_e, root: string, setId: string, preview: SetPreview) => reply(root, (lib) => saveSetPreview(lib, setId, preview)))
  ipcMain.handle(S.saveVersion, (_e, root: string, setId: string) => reply(root, (lib) => saveEffectSetVersion(lib, setId)))
  ipcMain.handle(S.undo, (_e, root: string, setId: string) => reply(root, (lib) => undoEffectSet(lib, setId)))
  ipcMain.handle(S.redo, (_e, root: string, setId: string) => reply(root, (lib) => redoEffectSet(lib, setId)))
  ipcMain.handle(S.newPhaseEffect, (_e, root: string, setId: string, phase: SetPhase, startShapeId: string) =>
    reply(root, (lib) => newPhaseEffect(lib, setId, phase, startShapeId)))
  ipcMain.handle(S.choices, (_e, root: string) => reply(root, effectChoices))
  ipcMain.handle(S.phaseEffect, (_e, root: string, assetId: string, version: number) =>
    reply(root, async (lib) => readEffectData(await openAsset(lib, assetId), version)))
  ipcMain.handle(S.makeVariant, (_e, root: string, setId: string, input: { name: string; swap: ColorSwap }) =>
    reply(root, async (lib) => effectSetView(lib, await makeEffectSetVariant(lib, setId, input))))
  ipcMain.handle(S.makeEffectVariant, (_e, root: string, assetId: string, input: { name: string; swap: ColorSwap }) =>
    reply(root, async (lib) => ({ assetId: await makeEffectVariant(lib, assetId, input) })))

  const T = START_SHAPES_IPC
  ipcMain.handle(T.list, (_e, root: string) => reply(root, listStartShapes))
  ipcMain.handle(T.saveFrom, (_e, root: string, input: { assetId: string; name: string }) => reply(root, (lib) => saveStartShapeFrom(lib, input)))
  ipcMain.handle(T.rename, (_e, root: string, id: string, name: string) => reply(root, (lib) => renameStartShape(lib, id, name)))
  ipcMain.handle(T.move, (_e, root: string, id: string, by: -1 | 1) => reply(root, (lib) => moveStartShape(lib, id, by === -1 ? -1 : 1)))
  ipcMain.handle(T.duplicate, (_e, root: string, id: string) => reply(root, (lib) => duplicateStartShape(lib, id)))
  ipcMain.handle(T.remove, (_e, root: string, id: string) => reply(root, (lib) => removeStartShape(lib, id)))
}
