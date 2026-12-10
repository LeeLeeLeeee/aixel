import { ipcMain } from 'electron'
import { readPreview, savePreview, stageMotion, stageScene } from '../core/effectPreview'
import { EFFECT_STAGE_IPC, type EffectPreview, type StageReply } from '../shared/effectStage'

async function reply<T>(work: () => Promise<T>): Promise<StageReply<T>> {
  try {
    return { ok: true, value: await work() }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** M33b 미리 보기 무대: `preview.json`, 고를 캐릭터와 타일셋, 캐릭터 동작의 컷. */
export function registerEffectStageIpc(): void {
  ipcMain.handle(EFFECT_STAGE_IPC.readPreview, (_event, root: string, assetId: string) => reply(() => readPreview(root, assetId)))
  ipcMain.handle(EFFECT_STAGE_IPC.savePreview, (_event, root: string, assetId: string, preview: EffectPreview) =>
    reply(() => savePreview(root, assetId, preview)))
  ipcMain.handle(EFFECT_STAGE_IPC.scene, (_event, root: string, assetId?: string) => reply(() => stageScene(root, assetId)))
  ipcMain.handle(EFFECT_STAGE_IPC.motion, (_event, root: string, assetId: string, stageId: string) =>
    reply(() => stageMotion(root, assetId, stageId)))
}
