import { app, BrowserWindow } from 'electron'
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
/** Hidden windows rendering at once. Each holds a WebGL context; Chromium drops old ones past about 16. */
const WINDOW_LIMIT = 2
const IDLE_MS = 30_000
const PAGE_MS = 30_000
const LOAD_MS = 120_000
const CUT_MS = 60_000

export const windowSceneRenderer: SceneRenderer = { id, run: renderSceneInWindow }

interface RenderWindow {
  win: BrowserWindow
  /** The model the current job hands over when the page asks for it. */
  model: Buffer | null
  /** Rejects once the page crashes or stops answering. */
  gone: Promise<never>
  idle?: NodeJS.Timeout
}

const idle: RenderWindow[] = []
const ours = new Set<BrowserWindow>()
const waiting: (() => void)[] = []
let busy = 0
let installed = false

function destroy(slot: RenderWindow): void {
  clearTimeout(slot.idle)
  slot.model = null
  if (!slot.win.isDestroyed()) slot.win.destroy()
}

/** Closes the idle render windows, e.g. when the app quits or its last own window closes. */
export function closeSceneRenderWindows(): void {
  for (const slot of idle.splice(0)) destroy(slot)
}

/** Idle hidden windows must not keep the app open, or stop macOS from making a new window on activate. */
export function installSceneRenderWindows(): void {
  if (installed) return
  installed = true
  const watch = (win: BrowserWindow) => {
    if (ours.has(win)) return
    win.once('closed', () => {
      if (BrowserWindow.getAllWindows().every((other) => ours.has(other) || other.isDestroyed())) closeSceneRenderWindows()
    })
  }
  for (const win of BrowserWindow.getAllWindows()) watch(win)
  app.on('browser-window-created', (_event, win) => watch(win))
  app.on('before-quit', closeSceneRenderWindows)
}

function within<T>(slot: RenderWindow, work: Promise<T>, ms: number, what: string, signal: AbortSignal): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  let onAbort: (() => void) | undefined
  const limits = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`3D 렌더 창이 ${what}에서 ${ms / 1000}초 안에 답하지 않아 멈췄습니다. 다시 실행해 주세요.`)), ms)
    onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error('렌더를 취소했습니다.'))
    signal.addEventListener('abort', onAbort, { once: true })
  })
  return Promise.race([work, slot.gone, limits]).finally(() => {
    clearTimeout(timer)
    if (onAbort) signal.removeEventListener('abort', onAbort)
  })
}

async function openWindow(signal: AbortSignal): Promise<RenderWindow> {
  const win = new BrowserWindow({
    show: false, skipTaskbar: true, width: 128, height: 128,
    webPreferences: {
      preload: join(__dirname, '../preload/sceneRender.js'),
      offscreen: true, backgroundThrottling: false, contextIsolation: true, sandbox: true, nodeIntegration: false
    }
  })
  ours.add(win)
  win.once('closed', () => ours.delete(win))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  let fail: (error: Error) => void = () => {}
  const gone = new Promise<never>((_, reject) => { fail = reject })
  gone.catch(() => {})
  const slot: RenderWindow = { win, model: null, gone }
  win.webContents.once('render-process-gone', (_event, details) => {
    fail(new Error(`3D 렌더 창이 멈췄습니다(${details.reason}). 다시 실행해 주세요.`))
    // A crashed idle window is dropped, so the next job opens a new one.
    if (idle.includes(slot)) {
      idle.splice(idle.indexOf(slot), 1)
      destroy(slot)
    }
  })
  win.once('closed', () => fail(new Error('3D 렌더 창이 닫혔습니다. 다시 실행해 주세요.')))
  win.webContents.ipc.handle('sceneRender:model', () => {
    if (!slot.model) throw new Error('넘길 3D 모델이 없습니다.')
    return slot.model
  })
  try {
    const dev = process.env.ELECTRON_RENDERER_URL
    await within(slot, dev ? win.loadURL(new URL('sceneRender.html', dev).href) : win.loadFile(join(__dirname, '../renderer/sceneRender.html')),
      PAGE_MS, '페이지 열기', signal)
    return slot
  } catch (error) {
    destroy(slot)
    throw error
  }
}

async function acquire(signal: AbortSignal): Promise<RenderWindow> {
  installSceneRenderWindows()
  while (busy >= WINDOW_LIMIT) {
    await new Promise<void>((resolve, reject) => {
      const wake = () => {
        signal.removeEventListener('abort', stop)
        resolve()
      }
      const stop = () => {
        waiting.splice(waiting.indexOf(wake), 1)
        reject(signal.reason instanceof Error ? signal.reason : new Error('렌더를 취소했습니다.'))
      }
      waiting.push(wake)
      signal.addEventListener('abort', stop, { once: true })
    })
  }
  busy++
  try {
    const reused = idle.pop()
    if (reused) {
      clearTimeout(reused.idle)
      if (!reused.win.isDestroyed() && !reused.win.webContents.isCrashed()) return reused
      destroy(reused)
    }
    return await openWindow(signal)
  } catch (error) {
    release(null)
    throw error
  }
}

function release(slot: RenderWindow | null, healthy = false): void {
  busy--
  waiting.shift()?.()
  if (!slot) return
  slot.model = null
  if (!healthy || slot.win.isDestroyed()) {
    destroy(slot)
    return
  }
  slot.idle = setTimeout(() => {
    idle.splice(idle.indexOf(slot), 1)
    destroy(slot)
  }, IDLE_MS)
  idle.push(slot)
}

export async function renderSceneInWindow({ directory, signal, progress }: SceneRendererContext): Promise<void> {
  signal.throwIfAborted()
  const [doc, rawRequest, bytes] = await Promise.all([
    readJson(join(directory, 'scene.json')).then(parseSceneDocument),
    readJson(join(directory, 'request.json')),
    readFile(join(directory, 'in/model.glb'))
  ])
  const request = parseSceneRenderRequest(doc, rawRequest)
  if (sha256(bytes) !== doc.model.blob.hash) throw new Error('입력 GLB 해시가 장면과 다릅니다.')
  const slot = await acquire(signal)
  let healthy = false
  async function evaluate<T>(method: 'load' | 'context' | 'capture', ms: number, what: string, ...args: unknown[]): Promise<T> {
    signal.throwIfAborted()
    const call = slot.win.webContents.executeJavaScript(`globalThis.sceneRenderWorker.${method}(${args.map((arg) => JSON.stringify(arg)).join(',')})`)
    const out: T = await within(slot, call, ms, what, signal)
    signal.throwIfAborted()
    return out
  }
  try {
    slot.model = bytes
    await evaluate('load', LOAD_MS, '모델 열기', doc)
    slot.model = null
    const context = await evaluate<SceneRenderResult['context']>('context', PAGE_MS, '렌더 환경 읽기')
    const cuts: SceneRenderResult['cuts'] = []
    for (const { direction, frame, path } of request.cuts) {
      progress(`${direction} ${frame + 1}번째 컷 렌더`, cuts.length, request.cuts.length)
      const out = await evaluate<{ width: number; height: number; rgba: Uint8Array; projection: SceneProjection }>(
        'capture', CUT_MS, `${direction} ${frame + 1}번째 컷`, request.take, { direction, frame }
      )
      const png = encodePng({ width: out.width, height: out.height, data: out.rgba })
      await writeFileAtomic(join(directory, path), png, { beforeRename: () => signal.throwIfAborted() })
      cuts.push({ direction, frame, path, hash: sha256(png), projection: out.projection })
    }
    await writeJsonAtomic(join(directory, 'out/result.json'), { schemaVersion: 1, renderer: id, context, cuts }, { beforeRename: () => signal.throwIfAborted() })
    progress('렌더를 마쳤습니다.', cuts.length, cuts.length)
    healthy = true
  } catch (error) {
    signal.throwIfAborted()
    throw error
  } finally {
    // A window that failed, timed out or was canceled may be mid-render; it is never reused.
    release(slot, healthy && !signal.aborted)
  }
}
