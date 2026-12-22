import { ipcMain } from 'electron'
import { openAsset } from '../core/asset'
import { stageMotion } from '../core/effectPreview'
import { listPaths, pathRevisions, readPath, removePath, savePath, withPathLock } from '../core/effectPaths'
import { openLibrary } from '../core/library'
import { attachPath } from '../core/pathAttach'
import { rigTipTrack } from '../core/rigTipTrack'
import { findMotions } from '../core/stages/motions'
import type { PathDraft, PathRef } from '../shared/effects/paths'
import { EFFECT_PATH_IPC, type PathReply, type PathTarget, type TipTrack } from '../shared/effectPaths'

async function reply<T>(work: () => Promise<T>): Promise<PathReply<T>> {
  try {
    return { ok: true, value: await work() }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** 동작의 가장 최근 확정 판(없으면 작업본)에서 뼈 끝 길. 발 자리와 키는 미리 보기 무대와 같은 값(`stageMotion`). */
export async function motionTipTrack(root: string, assetId: string, motion: string, facing: 'right' | 'left', startCut: number): Promise<TipTrack> {
  const asset = await openAsset(await openLibrary(root), assetId)
  const found = (await findMotions(asset)).find(({ stage }) => stage.stageId === motion)
  if (!found) throw new Error('동작을 찾을 수 없습니다')
  const doc = found.latest?.document ?? (await found.stage.hasDraft() ? (await found.stage.readDraft()).document : null)
  if (!doc) throw new Error(`「${found.settings.request.name}」 동작에 아직 컷이 없습니다`)
  const scene = await stageMotion(root, assetId, motion)
  return rigTipTrack(doc, scene.foot, facing, scene.heightCells, startCut)
}

/** M33e 경로 판 저장, 리그 뼈 끝 따라가기, 「이 길로 만들기」. */
export function registerEffectPathIpc(): void {
  ipcMain.handle(EFFECT_PATH_IPC.list, (_event, root: string) => reply(() => listPaths(root)))
  ipcMain.handle(EFFECT_PATH_IPC.get, (_event, root: string, ref: PathRef) => reply(() => readPath(root, ref)))
  ipcMain.handle(EFFECT_PATH_IPC.revisions, (_event, root: string, pathId: string) => reply(() => pathRevisions(root, pathId)))
  ipcMain.handle(EFFECT_PATH_IPC.save, (_event, root: string, base: { pathId: string; latestRevision: number } | null, draft: PathDraft) =>
    reply(() => savePath(root, base, draft)))
  ipcMain.handle(EFFECT_PATH_IPC.remove, (_event, root: string, ref: PathRef) =>
    reply(async () => removePath(await openLibrary(root), ref)))
  ipcMain.handle(EFFECT_PATH_IPC.tipTrack, (_event, root: string, assetId: string, motion: string, facing: 'right' | 'left', startCut: number) =>
    reply(() => motionTipTrack(root, assetId, motion, facing, startCut)))
  ipcMain.handle(EFFECT_PATH_IPC.attach, (_event, root: string, ref: PathRef, target: PathTarget) =>
    reply(async () => {
      const lib = await openLibrary(root)
      return withPathLock(lib.root, ref.pathId, () => attachPath(lib, ref, target))
    }))
}
