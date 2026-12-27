import { app, BrowserWindow, ipcMain } from 'electron'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { registerBuiltinMethods } from '../core/methods'
import { IPC } from '../shared/api'
import { currentLibrary, pickLibrary } from './library'
import { startAiServer, stopAiServer } from './aiServer'
import { registerSceneRendering } from './sceneRender/ipc'
import { claimOpenRequests, registerOpenRequests } from './openRequest'
import { quietWindow } from './quietWindow'

// App icon for the dev run (no packaging yet): window icon and macOS Dock.
const appIcon = join(app.getAppPath(), 'resources', 'icon.png')

app.setName('aixel')
// W57a: a quiet start (window checks) stays out of the Dock and never comes to the front.
const quiet = quietWindow(process.env)
if (quiet.activationPolicy && process.platform === 'darwin') app.setActivationPolicy(quiet.activationPolicy)
// A check run (M36a) keeps its settings and single-instance lock apart from the user's aixel.
if (process.env.AIXEL_USER_DATA) app.setPath('userData', process.env.AIXEL_USER_DATA)
// M36a: the first aixel hears open requests from game-workbench; a handoff start exits here.
claimOpenRequests()

// Electron's default answer to an uncaught main-process error is a modal error box. The box blocks the main
// thread's event loop where the error happened, so a later quit (and SIGTERM) never finishes. Write it down instead.
process.on('uncaughtException', (error) => {
  console.error('주 프로세스에서 처리하지 못한 오류:', error)
  try {
    const dir = join(app.getPath('userData'), 'logs')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'main-errors.log'), `${new Date().toISOString()} ${error.stack ?? String(error)}\n`)
  } catch {
    /* the console line is enough */
  }
})

let quitting = false

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1280,
    minHeight: 760,
    title: 'aixel',
    icon: appIcon,
    backgroundColor: '#000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: false
    },
    ...quiet.windowOptions
  })
  if (quiet.quiet) {
    // See-through and click-through, so the window neither covers nor catches the person's work; checks drive it inside.
    win.setIgnoreMouseEvents(true)
    win.showInactive()
  }
  win.on('closed', () => { if (quitting) setImmediate(finishQuit) })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
  return win
}

void app.whenReady().then(() => {
  registerBuiltinMethods()
  registerSceneRendering()
  if (process.platform === 'darwin') app.dock?.setIcon(appIcon)
  ipcMain.handle(IPC.currentLibrary, (event, request?: number) => {
    if (request === undefined) return currentLibrary()
    return currentLibrary((ids) => {
      if (!event.sender.isDestroyed()) event.sender.send(IPC.libraryChecking, request, ids)
    })
  })
  ipcMain.handle(IPC.openLibrary, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) throw new Error('창이 없습니다')
    return pickLibrary(win)
  })
  void startAiServer().catch((error: unknown) => console.error('AI 도구 서버를 열지 못했습니다:', error))
  createWindow()
  registerOpenRequests(createWindow)
  app.on('activate', () => {
    if (!quitting && BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (!quitting && process.platform !== 'darwin') app.quit()
})

app.on('will-quit', () => {
  void stopAiServer()
})

import { registerEditorIpc } from './editor'
void app.whenReady().then(registerEditorIpc)
import { registerPaintEditorIpc } from './paintEditor'
void app.whenReady().then(registerPaintEditorIpc)
import { registerEffectEditorIpc } from './effectValuesEditor'
void app.whenReady().then(registerEffectEditorIpc)
import { registerSceneEditorIpc } from './sceneEditor'
void app.whenReady().then(registerSceneEditorIpc)
import { registerMannequinEditorIpc } from './mannequinEditor'
void app.whenReady().then(registerMannequinEditorIpc)
import { registerMannequinLibraryIpc } from './mannequinLibrary'
void app.whenReady().then(registerMannequinLibraryIpc)
import { registerPaletteIpc } from './palettes'
void app.whenReady().then(registerPaletteIpc)
import { registerStyleIpc } from './styles'
void app.whenReady().then(registerStyleIpc)
void app.whenReady().then(async () => (await import('./styleRuns')).registerStyleRuns((await import('./stageSettings')).getStageRunOptions))
import { registerEffectSetIpc } from './effectSets'
import { registerPropTemplateIpc } from './propTemplates'
import { registerEffectTemplateIpc } from './effectLayerTemplates'
void app.whenReady().then(registerEffectSetIpc)
void app.whenReady().then(registerPropTemplateIpc)
void app.whenReady().then(registerEffectTemplateIpc)

// AI runs (M2): one queue for CLI runs and in-app jobs.
import { registerRunIpc, stopRuns } from './runner/ipc'
import { pendingRedoDrafts } from '../core/stages/redoDrafts'
import { QUIT_DEADLINE_MS, QUIT_SAVE_LIMIT_MS, QUIT_VETO_MS, quitStep } from './quitStep'
void app.whenReady().then(registerRunIpc)
let runsStopped = false
let savingDrafts = false
let finalQuit = false
let quitAskedAt = 0
const quitWatchdogs: NodeJS.Timeout[] = []

function finishQuit(): void {
  // A window can veto its close while the map's save queue drains and close itself when ready.
  const elapsedMs = Date.now() - quitAskedAt
  const step = quitStep({ elapsedMs, stopped: runsStopped, saving: savingDrafts, windows: BrowserWindow.getAllWindows().length, quitAsked: finalQuit })
  if (step === 'exit') {
    app.exit(0)
  } else if (step === 'quit' && !finalQuit) {
    finalQuit = true
    // runexit: a quit refused (will-quit) is ended by the deadline watchdog; one asked after the deadline gets its own.
    if (elapsedMs >= QUIT_DEADLINE_MS) quitWatchdogs.push(setTimeout(finishQuit, QUIT_VETO_MS))
    app.quit()
  }
}

app.on('before-quit', (event) => {
  if (finalQuit) return
  event.preventDefault()
  if (quitting) return
  quitting = true
  quitAskedAt = Date.now()
  // review-runrace2 10: checked again when runs get no more time, and at the last when saves get no more either.
  quitWatchdogs.push(setTimeout(finishQuit, QUIT_DEADLINE_MS), setTimeout(finishQuit, QUIT_SAVE_LIMIT_MS))
  // review-runrace 7: redo request words still being written finish before the app goes.
  const drafts = pendingRedoDrafts()
  const waits = [stopRuns(), drafts].filter((wait): wait is Promise<void> => wait !== undefined)
  const stopping = waits.length ? Promise.all(waits).then(() => undefined) : undefined
  runsStopped = !stopping
  void stopping?.catch((error: unknown) => console.warn('실행을 멈추지 못했습니다', error)).finally(() => {
    runsStopped = true
    setImmediate(finishQuit)
  })
  const closeWindows = (): void => {
    for (const win of BrowserWindow.getAllWindows()) win.close()
    finishQuit()
  }
  if (!drafts) {
    // Electron must finish the canceled before-quit callback before closing windows.
    setImmediate(closeWindows)
    return
  }
  // review-runrace2 10: the windows stay, saying so, until the words are written.
  savingDrafts = true
  for (const win of BrowserWindow.getAllWindows()) win.setTitle('저장 중 · 끝나면 닫힙니다')
  void drafts.finally(() => {
    savingDrafts = false
    setImmediate(closeWindows)
  })
})
app.once('quit', () => { for (const watchdog of quitWatchdogs) clearTimeout(watchdog) })

import { registerStageIpc } from './stages'
void app.whenReady().then(registerStageIpc)

import { registerOptionLabIpc } from './optionLabIpc'
void app.whenReady().then(registerOptionLabIpc)

import { registerErrorsIpc } from './errorsIpc'
void app.whenReady().then(registerErrorsIpc)

import { registerExportIpc } from './exports'
void app.whenReady().then(registerExportIpc)

import { registerTrailIpc } from './trail'
void app.whenReady().then(registerTrailIpc)

import { registerFacesIpc } from './faces'
void app.whenReady().then(registerFacesIpc)

import { registerMotionsIpc } from './motions'
void app.whenReady().then(registerMotionsIpc)
import { registerSequenceIpc } from './sequence'
void app.whenReady().then(registerSequenceIpc)

import { registerCleanupIpc } from './cleanup'
void app.whenReady().then(registerCleanupIpc)

import { registerEffectStageIpc } from './effectStage'
void app.whenReady().then(registerEffectStageIpc)
import { registerEffectPathIpc } from './effectPaths'
void app.whenReady().then(registerEffectPathIpc)
