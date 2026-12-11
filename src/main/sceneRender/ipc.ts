import { app, ipcMain } from 'electron'
import { SCENE_METHOD, SCENE_STAGES, type SceneDocument } from '../../shared/scene'
import type { StageTarget } from '../../shared/stages'
import { openAsset } from '../../core/asset'
import { openLibrary } from '../../core/library'
import { registerSceneWorkflow } from '../../core/methods/scene'
import { sceneSettingsHash } from '../../core/methods/scene/document'
import { renderScenePreview } from '../../core/methods/scene/previewRender'
import { registerSceneRenderer } from '../../core/methods/scene/renderer'
import { sceneRenderScript } from '../../core/methods/scene/renderRuns'
import { sceneRuns } from '../../core/methods/scene/runs'
import { StageStore } from '../../core/stage'
import type { ScenePreviewReply } from '../../shared/sceneRuns'
import { installSceneRenderWindows, windowSceneRenderer } from './window'

export function registerSceneRendering(): void {
  registerSceneRenderer(windowSceneRenderer)
  registerSceneWorkflow({ stageScript: sceneRenderScript, runs: sceneRuns })
  installSceneRenderWindows()
  const active = new Map<string, ReturnType<typeof renderScenePreview>>()
  const quit = new AbortController()
  app.on('before-quit', () => quit.abort())
  ipcMain.handle('sceneRender:preview', async (_event, target: StageTarget, hash: string): Promise<ScenePreviewReply> => {
    try {
      const { model, materials, camera } = SCENE_STAGES
      if (![model, materials, camera].some((stage) => stage === target.stageId) || !/^[a-f0-9]{64}$/.test(hash)) {
        throw new Error('모델, 재질, 조명과 카메라에서 볼 장면과 설정을 다시 골라 주세요.')
      }
      const asset = await openAsset(await openLibrary(target.root), target.assetId)
      if (asset.meta.method !== SCENE_METHOD) throw new Error('3D 장면을 골라 주세요.')
      const stage = new StageStore<SceneDocument>(asset, target.stageId)
      const draft = await stage.hasDraft() ? await stage.readDraft() : null
      const doc = draft && sceneSettingsHash(draft.document) === hash ? draft.document : (await stage.latestVersion())?.document
      if (!doc || sceneSettingsHash(doc) !== hash) throw new Error('미리 볼 장면이 바뀌었습니다. 화면을 다시 열어 주세요.')
      const key = `${asset.blobs.dir}/${hash}`
      const pending = active.get(key)
      if (pending) return { ok: true, ...await pending }
      // The render queue's window limit and time limits end a stuck render, so this entry never stays.
      const result = renderScenePreview(asset, doc, quit.signal)
      active.set(key, result)
      try {
        return { ok: true, ...await result }
      } finally {
        active.delete(key)
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}
