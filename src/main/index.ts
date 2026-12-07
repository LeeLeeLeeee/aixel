import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import { registerBuiltinMethods } from '../core/methods'
import { IPC } from '../shared/api'
import { currentLibrary, pickLibrary } from './library'
import { startAiServer, stopAiServer } from './aiServer'

// App icon for the dev run (no packaging yet): window icon and macOS Dock.
const appIcon = join(app.getAppPath(), 'resources', 'icon.png')

app.setName('aixel')

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 560,
    title: 'aixel',
    icon: appIcon,
    backgroundColor: '#000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: false
    }
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
  return win
}

void app.whenReady().then(() => {
  registerBuiltinMethods()
  if (process.platform === 'darwin') app.dock?.setIcon(appIcon)
  ipcMain.handle(IPC.currentLibrary, () => currentLibrary())
  ipcMain.handle(IPC.openLibrary, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) throw new Error('창이 없습니다')
    return pickLibrary(win)
  })
  void startAiServer().catch((error: unknown) => console.error('AI 도구 서버를 열지 못했습니다:', error))
  createWindow()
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

// AI runs (M2): one queue for CLI runs and in-app jobs.
import { registerRunIpc, stopRuns } from './runner/ipc'
void app.whenReady().then(registerRunIpc)
app.on('before-quit', () => {
  void stopRuns()
})

// Character stages (M2).
import { registerStageIpc } from './stages'
void app.whenReady().then(registerStageIpc)
