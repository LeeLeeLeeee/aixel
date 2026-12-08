import type { SceneRendererId } from '../../../shared/scene'

export interface SceneRendererContext {
  directory: string
  signal: AbortSignal
  progress(line: string, done: number | null, total: number | null): void
}

/**
 * Reads scene.json, request.json and in/model.glb from directory. Writes the requested out/<direction>/<frame>.png
 * files and out/result.json there. Never opens the library. The reported renderer ID must match id.
 */
export interface SceneRenderer {
  id: SceneRendererId
  run(ctx: SceneRendererContext): Promise<void>
}

let activeRenderer: SceneRenderer | undefined

export function registerSceneRenderer(renderer: SceneRenderer): void {
  activeRenderer = renderer
}

export function getSceneRenderer(): SceneRenderer {
  if (!activeRenderer) throw new Error('앱에서 렌더하세요.')
  return activeRenderer
}

export function sceneRendererId(): SceneRendererId | undefined {
  return activeRenderer?.id
}
