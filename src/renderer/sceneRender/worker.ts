import type { SceneCutKey, SceneDocument, SceneTake } from '../../shared/scene'
import { createSceneViewer } from './viewer'

const viewer = createSceneViewer(document.querySelector('canvas')!)
let glb: Uint8Array<ArrayBuffer> | undefined
let offset = 0

const worker = {
  begin(size: number) {
    glb = new Uint8Array(size)
    offset = 0
  },
  append(encoded: string) {
    if (!glb) throw new Error('모델 크기를 먼저 보내 주세요.')
    const data = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
    glb.set(data, offset)
    offset += data.length
  },
  async load(doc: SceneDocument) {
    if (!glb || glb.length !== offset) throw new Error('3D 모델의 일부가 빠졌습니다.')
    const bytes = glb.buffer
    glb = undefined
    await viewer.load(doc, bytes)
  },
  context() {
    return viewer.context
  },
  capture(take: SceneTake, cut: SceneCutKey) {
    return viewer.capture(take, cut)
  }
}
Object.assign(globalThis, { sceneRenderWorker: worker })
