import { app, BrowserWindow, ipcMain } from 'electron'
import { HANDOFF_NOBODY, newAssetProblem, OPEN_IPC, parseOpenRequest, type OpenDelivery } from '../shared/openRequest'
import { openProblem, shownRoot, switchLibrary } from './library'
import { captureError, handleErrorIpc } from './errorJournal'
import { quietWindow } from './quietWindow'

/**
 * M36a 「aixel에서 열기」 (shared/openRequest.ts). Every start asks for the single-instance lock; the first aixel holds
 * it and hears later starts. A start that does not get it still runs as before (two windows stay possible); only a
 * start carrying `AIXEL_OPEN` hands its request over.
 */
const startRequest = readable(process.env.AIXEL_OPEN)
const handoffOnly = process.env.AIXEL_OPEN_HANDOFF === '1'
// Runs (CLI children) must not inherit them.
delete process.env.AIXEL_OPEN
delete process.env.AIXEL_OPEN_HANDOFF

/** The request as it came, when it can be opened or refused in words (W208); anything else is dropped as before. */
function readable(raw: unknown): unknown {
  return parseOpenRequest(raw) || newAssetProblem(raw) ? raw : null
}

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
    const request = readable((data as { open?: unknown } | null)?.open)
    if (request) void deliver(request, createWindow)
  })
  if (startRequest) void deliver(startRequest, createWindow)
}

async function read(raw: unknown): Promise<OpenDelivery> {
  const refuse = (error: string): OpenDelivery => ({ request: null, error })
  const request = parseOpenRequest(raw)
  if (!request) return refuse(newAssetProblem(raw) ?? '열기 요청을 읽지 못함')
  const planned = request.screen === 'new-asset'
  const error = await openProblem(request.library, planned ? undefined : request.assetId, planned ? request.gameId : undefined)
  if (error) return refuse(error)
  return { request: planned ? { ...request, library: await shownRoot(request.library) } : request, error: null }
}

async function deliver(raw: unknown, createWindow: () => BrowserWindow): Promise<void> {
  const id = ++deliveryId
  pending = null
  const delivery = await read(raw).catch((e: unknown): OpenDelivery => ({ request: null, error: e instanceof Error ? e.message : String(e) }))
  if (id !== deliveryId) return
  pending = delivery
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
