import { BrowserWindow } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SceneRenderer, SceneRendererContext } from '../../core/methods/scene/renderer'
import { parseSceneDocument } from '../../core/methods/scene/document'
import { parseSceneRenderRequest } from '../../core/methods/scene/renderRequest'
import { readJson, writeFileAtomic, writeJsonAtomic } from '../../core/fsx'
import { sha256 } from '../../core/hash'
import { encodePng } from '../../core/png'
import type { SceneProjection, SceneRenderResult } from '../../shared/scene'

const id = { name: 'three-webgl', version: '0.187.0-aixel.1' }
const CHUNK_SIZE = 4 * 1024 * 1024

export const windowSceneRenderer: SceneRenderer = { id, run: renderSceneInWindow }

export async function renderSceneInWindow({ directory, signal, progress }: SceneRendererContext): Promise<void> {
  signal.throwIfAborted()
  const [doc, rawRequest, bytes] = await Promise.all([
    readJson(join(directory, 'scene.json')).then(parseSceneDocument),
    readJson(join(directory, 'request.json')),
    readFile(join(directory, 'in/model.glb'))
  ])
  const request = parseSceneRenderRequest(doc, rawRequest)
  if (sha256(bytes) !== doc.model.blob.hash) throw new Error('입력 GLB 해시가 장면과 다릅니다.')
  signal.throwIfAborted()
  const win = new BrowserWindow({
    show: false, skipTaskbar: true, width: 128, height: 128,
    webPreferences: { offscreen: true, backgroundThrottling: false, contextIsolation: true, sandbox: true, nodeIntegration: false }
  })
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const destroy = () => { if (!win.isDestroyed()) win.destroy() }
  signal.addEventListener('abort', destroy, { once: true })
  async function evaluate<T>(method: 'begin' | 'append' | 'load' | 'context' | 'capture', ...args: unknown[]): Promise<T> {
    signal.throwIfAborted()
    const out: T = await win.webContents.executeJavaScript(`globalThis.sceneRenderWorker.${method}(${args.map((arg) => JSON.stringify(arg)).join(',')})`)
    signal.throwIfAborted()
    return out
  }
  try {
    const dev = process.env.ELECTRON_RENDERER_URL
    if (dev) await win.loadURL(new URL('sceneRender.html', dev).href)
    else await win.loadFile(join(__dirname, '../renderer/sceneRender.html'))
    await evaluate('begin', bytes.length)
    for (let i = 0; i < bytes.length; i += CHUNK_SIZE) await evaluate('append', bytes.subarray(i, i + CHUNK_SIZE).toString('base64'))
    await evaluate('load', doc)
    const context = await evaluate<SceneRenderResult['context']>('context')
    const cuts: SceneRenderResult['cuts'] = []
    for (const { direction, frame, path } of request.cuts) {
      progress(`${direction} ${frame + 1}번째 컷 렌더`, cuts.length, request.cuts.length)
      const out = await evaluate<{ width: number; height: number; rgba: Uint8Array; projection: SceneProjection }>(
        'capture', request.take, { direction, frame }
      )
      const png = encodePng({ width: out.width, height: out.height, data: out.rgba })
      await writeFileAtomic(join(directory, path), png, { beforeRename: () => signal.throwIfAborted() })
      cuts.push({ direction, frame, path, hash: sha256(png), projection: out.projection })
    }
    await writeJsonAtomic(join(directory, 'out/result.json'), { schemaVersion: 1, renderer: id, context, cuts }, { beforeRename: () => signal.throwIfAborted() })
    progress('렌더를 마쳤습니다.', cuts.length, cuts.length)
  } catch (error) {
    signal.throwIfAborted()
    throw error
  } finally {
    signal.removeEventListener('abort', destroy)
    destroy()
  }
}
