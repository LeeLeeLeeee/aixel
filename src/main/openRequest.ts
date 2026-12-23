import { app, BrowserWindow, ipcMain } from 'electron'
import { HANDOFF_NOBODY, OPEN_IPC, parseOpenRequest, type OpenDelivery, type OpenRequest } from '../shared/openRequest'
import { openProblem, switchLibrary } from './library'
import { captureError, handleErrorIpc } from './errorJournal'
import { quietWindow } from './quietWindow'

/**
 * M36a 「aixel에서 열기」 (shared/openRequest.ts). Every start asks for the single-instance lock; the first aixel holds
 * it and hears later starts. A start that does not get it still runs as before (two windows stay possible); only a
 * start carrying `AIXEL_OPEN` hands its request over.
 */
const startRequest = parseOpenRequest(process.env.AIXEL_OPEN)
const handoffOnly = process.env.AIXEL_OPEN_HANDOFF === '1'
// Runs (CLI children) must not inherit them.
delete process.env.AIXEL_OPEN
delete process.env.AIXEL_OPEN_HANDOFF

let pending: OpenDelivery | null = null
let deliveryId = 0

/** Call right after app.setName: the lock lives in the userData folder. A handoff start exits here. */
export function claimOpenRequests(): void {
  const got = app.requestSingleInstanceLock(startRequest ? { open: startRequest } : undefined)
  // Synchronous exit: nothing else of the app starts. The lock (if taken) goes with the process.
  if (handoffOnly) process.exit(got ? HANDOFF_NOBODY : 0)
}

export function registerOpenRequests(createWindow: () => BrowserWindow): void {
  // The window switches the library only when it goes ahead (after asking about an unsaved path, M36a review).
  handleErrorIpc(OPEN_IPC.useLibrary, '라이브러리 열기', 'read-failed', async (_event, root: string) => {
    const error = await switchLibrary(root)
    if (error) captureError(error)
    return error
  })
  ipcMain.handle(OPEN_IPC.take, () => {
    const taken = pending
    pending = null
    return taken
  })
  app.on('second-instance', (_event, _argv, _cwd, data) => {
    const request = parseOpenRequest((data as { open?: unknown } | null)?.open)
    if (request) void deliver(request, createWindow)
  })
  if (startRequest) void deliver(startRequest, createWindow)
}

async function deliver(request: OpenRequest, createWindow: () => BrowserWindow): Promise<void> {
  const id = ++deliveryId
  pending = null
  const error = await openProblem(request.library, request.assetId).catch((e: unknown) => (e instanceof Error ? e.message : String(e)))
  if (id !== deliveryId) return
  pending = { request, error }
  const win = BrowserWindow.getAllWindows()[0] ?? createWindow()
  if (win.isMinimized()) win.restore()
  if (quietWindow(process.env).quiet) win.showInactive()
  else {
    win.show()
    win.focus()
    // The request came from another app: bring aixel to the front (macOS does not on focus alone).
    if (process.platform === 'darwin') app.focus({ steal: true })
  }
  win.webContents.send(OPEN_IPC.waiting)
}
