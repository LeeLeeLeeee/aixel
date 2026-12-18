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

// W82 Tfix2: a window whose page holds the close until its saves are sent cancels a quit; once those saves are sent it
// closes itself, and the quit goes on.
let quitting = false
app.on('before-quit', () => { quitting = true })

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
  let quitHeld = false
  win.webContents.on('will-prevent-unload', () => { if (quitting) quitHeld = true })
  win.on('closed', () => { if (quitHeld) app.quit() })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
  return win
}

void app.whenReady().then(() => {
  registerBuiltinMethods()
  registerSceneRendering()
  if (process.platform === 'darwin') app.dock?.setIcon(appIcon)
  ipcMain.handle(IPC.currentLibrary, () => currentLibrary())
  ipcMain.handle(IPC.openLibrary, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) throw new Error('창이 없습니다')
    return pickLibrary(win)
  })
  void startAiServer().catch((error: unknown) => console.error('AI 도구 서버를 열지 못했습니다:', error))
  createWindow()
  registerOpenRequests(createWindow)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('will-quit', () => {
  void stopAiServer()
})

// Pixel editor (M1).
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
void app.whenReady().then(async () => (await import('./styleRuns')).registerStyleRuns((await import('./stages')).getStageRunOptions))
import { registerEffectSetIpc } from './effectSets'
import { registerPropTemplateIpc } from './propTemplates'
import { registerEffectTemplateIpc } from './effectLayerTemplates'
void app.whenReady().then(registerEffectSetIpc)
void app.whenReady().then(registerPropTemplateIpc)
void app.whenReady().then(registerEffectTemplateIpc)

// AI runs (M2): one queue for CLI runs and in-app jobs.
import { registerRunIpc, stopRuns } from './runner/ipc'
void app.whenReady().then(registerRunIpc)
// An idle quit goes through Electron once. An active quit allows the CLI's five-second TERM grace
// plus time to persist cancellation and close windows. The watchdog also covers a stuck save.
const QUIT_DEADLINE_MS = 10_000
let runsStopped = false
let quitWatchdog: NodeJS.Timeout | undefined
app.on('before-quit', (event) => {
  if (runsStopped) return
  if (quitWatchdog) {
    event.preventDefault()
    return
  }
  const stopping = stopRuns()
  if (!stopping) {
    runsStopped = true
    return
  }
  event.preventDefault()
  quitWatchdog = setTimeout(() => app.exit(0), QUIT_DEADLINE_MS)
  void stopping
    .catch((error: unknown) => console.warn('실행을 멈추지 못했습니다', error))
    .finally(() => {
      runsStopped = true
      // Electron must finish the canceled before-quit callback before the next quit begins.
      setImmediate(() => app.quit())
    })
})
app.once('quit', () => clearTimeout(quitWatchdog))

// Character stages (M2).
import { registerStageIpc } from './stages'
void app.whenReady().then(registerStageIpc)

import { registerErrorsIpc } from './errorsIpc'
void app.whenReady().then(registerErrorsIpc)

// 게임에 보내기 (M3).
import { registerExportIpc } from './exports'
void app.whenReady().then(registerExportIpc)

// 동작 단계 (M4).
import { registerMotionsIpc } from './motions'
void app.whenReady().then(registerMotionsIpc)

// 라이브러리 정리 (M7a).
import { registerCleanupIpc } from './cleanup'
void app.whenReady().then(registerCleanupIpc)

// M33b 미리 보기 무대.
import { registerEffectStageIpc } from './effectStage'
void app.whenReady().then(registerEffectStageIpc)
import { registerEffectPathIpc } from './effectPaths'
void app.whenReady().then(registerEffectPathIpc)
