import type { SceneCutKey, SceneDocument, SceneTake } from '../../shared/scene'
import { createSceneViewer } from './viewer'

interface SceneRenderHost {
  readModel(): Promise<Uint8Array>
}

const host = (globalThis as unknown as { sceneRenderHost: SceneRenderHost }).sceneRenderHost
const viewer = createSceneViewer(document.querySelector('canvas')!)
/** The GLB and scene now in the viewer. A reused window skips reading and parsing the same model. */
let loaded: string | null = null

const worker = {
  async load(doc: SceneDocument) {
    const key = `${doc.model.blob.hash}/${doc.model.sceneIndex}`
    if (loaded === key) {
      viewer.update(doc)
      return
    }
    loaded = null
    const data = await host.readModel()
    const bytes = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data.buffer : data.slice().buffer
    await viewer.load(doc, bytes as ArrayBuffer)
    loaded = key
  },
  context() {
    return viewer.context
  },
  capture(take: SceneTake, cut: SceneCutKey) {
    return viewer.capture(take, cut)
  }
}
Object.assign(globalThis, { sceneRenderWorker: worker })
