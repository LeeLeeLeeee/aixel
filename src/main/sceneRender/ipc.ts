import { app, ipcMain } from 'electron'
import { SCENE_METHOD, SCENE_STAGES, type SceneDocument } from '../../shared/scene'
import type { StageTarget } from '../../shared/stages'
import { openAsset } from '../../core/asset'
import { sha256 } from '../../core/hash'
import { openLibrary } from '../../core/library'
import { registerSceneWorkflow } from '../../core/methods/scene'
import { sceneSettingsHash } from '../../core/methods/scene/document'
import { readScenePreview, writeScenePreview } from '../../core/methods/scene/preview'
import { registerSceneRenderer } from '../../core/methods/scene/renderer'
import { sceneRenderScript } from '../../core/methods/scene/renderRuns'
import { renderOne } from '../../core/methods/scene/runTools'
import { sceneRuns } from '../../core/methods/scene/runs'
import { StageStore } from '../../core/stage'
import { windowSceneRenderer } from './window'

export function registerSceneRendering(): void {
  registerSceneRenderer(windowSceneRenderer)
  registerSceneWorkflow({ stageScript: sceneRenderScript, runs: sceneRuns })
  const active = new Map<string, Promise<string>>()
  const quit = new AbortController()
  app.on('before-quit', () => quit.abort())
  ipcMain.handle('sceneRender:preview', async (_event, target: StageTarget, hash: string) => {
    try {
      const { model, materials, camera } = SCENE_STAGES
      if (![model, materials, camera].some((stage) => stage === target.stageId) || !/^[a-f0-9]{64}$/.test(hash)) {
        throw new Error('01–03에서 볼 장면과 설정을 다시 골라 주세요.')
      }
      const asset = await openAsset(await openLibrary(target.root), target.assetId)
      if (asset.meta.method !== SCENE_METHOD) throw new Error('3D 장면을 골라 주세요.')
      const stage = new StageStore<SceneDocument>(asset, target.stageId)
      const draft = await stage.hasDraft() ? await stage.readDraft() : null
      const doc = draft && sceneSettingsHash(draft.document) === hash ? draft.document : (await stage.latestVersion())?.document
      if (!doc || sceneSettingsHash(doc) !== hash) throw new Error('미리 볼 장면이 바뀌었습니다. 화면을 다시 열어 주세요.')
      const key = `${asset.blobs.dir}/${hash}`
      const pending = active.get(key)
      if (pending) return { ok: true, hash: await pending }
      const result = (async () => {
        const cached = await readScenePreview(doc, asset.blobs)
        if (cached) return sha256(cached)
        const take = doc.takes.find(({ kind }) => kind === 'still')
        if (!take) throw new Error('03에서 정지 그림 계획을 먼저 만들어 주세요.')
        const { png } = await renderOne(doc, take, { direction: doc.camera.baseDirection, frame: 0 }, asset.blobs, quit.signal)
        quit.signal.throwIfAborted()
        return writeScenePreview(doc, asset.blobs, png)
      })()
      active.set(key, result)
      try {
        return { ok: true, hash: await result }
      } finally {
        active.delete(key)
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}
