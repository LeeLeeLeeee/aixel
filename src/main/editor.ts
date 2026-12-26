import { captureError, handleErrorIpc } from './errorJournal'
import { resolve } from 'node:path'
import { BrowserWindow, dialog, ipcMain, type WebContents } from 'electron'
import { editorConfirmMotion } from '../core/stages/motions'
import { isMotionStage } from '../shared/motions'
import { partsStageDirection, RIG_STAGES } from '../shared/rig'
import { EDITOR_IPC } from '../shared/api'
import { openLibrary } from '../core/library'
import { listParts, removePart } from '../core/partDrawer'
import type { PartListReply, PartReply } from '../shared/partDrawer'
import type { EditorFindResult } from '../shared/editor'
import type { PendingPaint, EditorAction, EditorChanged, EditorResult, EditorTarget, EditorTurnResult } from '../shared/editor'
import { EditorSession } from './editorService'
import { editorError } from './editorErrors'
import { rigBuilderFor, rigTurnerFor } from './rigBuilder'
import { applyLayerPaint, LayerPaintConflict, openLayerPaint } from '../core/stages/layerPaint'
import { STRIDE_EDIT } from '../core/stages/strides'
import { isLayerPaintStage, type LayerPaintPart } from '../shared/layered/paint'
import type { StageTarget } from '../shared/stages'

/** Open editors by window. One window shows one asset at a time. */
const sessionWindows = new WeakSet<WebContents>()
const sessions = new WeakMap<WebContents, { editor?: EditorSession }>()
const confirming = new Map<string, Promise<EditorResult>>()

type Drawing = Awaited<ReturnType<typeof openLayerPaint>> & { target: StageTarget; finishing: boolean; close: () => void }
const drawings = new WeakMap<WebContents, Drawing>()

function ownDrawing(sender: WebContents, target: EditorTarget) {
  const drawing = drawings.get(sender)
  if (!drawing || drawing.target.root !== target.root || drawing.target.assetId !== target.assetId ||
      drawing.stageId !== target.stageId || drawing.finishing) throw new Error('이 창에서 그리던 그림이 아닙니다.')
  return drawing
}

function trackDrawing(sender: WebContents, target: StageTarget, drawing: Awaited<ReturnType<typeof openLayerPaint>>) {
  const current = { ...drawing, target, finishing: false, close }
  drawings.set(sender, current)
  sender.once('destroyed', close)
  sender.once('render-process-gone', close)
  sender.once('did-start-navigation', close)

  function close() {
    sender.off('destroyed', close)
    sender.off('render-process-gone', close)
    sender.off('did-start-navigation', close)
    drawings.delete(sender)
    if (!current.finishing) void current.release().catch(captureError)
  }
}

function closeSession(sender: WebContents): void {
  sessions.get(sender)?.editor?.close()
  sessions.delete(sender)
}

async function finishDrawing(sender: WebContents, target: EditorTarget, discard: boolean, retryHash?: string) {
  const drawing = ownDrawing(sender, target)
  if (!discard && drawing.pending.length) throw new Error('저장하지 못한 획을 먼저 확인해 주세요.')
  drawing.finishing = true
  closeSession(sender)
  try {
    const result = discard ? await drawing.discard() : await applyLayerPaint(drawing.target, retryHash)
    if (drawings.get(sender) === drawing) drawing.close()
    return { ok: true, message: result?.message }
  } finally {
    drawing.finishing = false
    // A window can disappear during a put. Keep its drawing reserved until the write is finished.
    if (drawings.get(sender) !== drawing) await drawing.release().catch(captureError)
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function currentView(session: EditorSession) {
  return session.view(true)
}

async function session(sender: WebContents, target: EditorTarget): Promise<EditorSession> {
  if (isLayerPaintStage(target.stageId)) ownDrawing(sender, target)
  const open = sessions.get(sender)?.editor
  const stageId = target.stageId ?? '04-touch'
  if (open && open.root === target.root && open.asset.meta.assetId === target.assetId && open.stage.stageId === stageId) return open
  open?.close()
  const request: { editor?: EditorSession } = {}
  sessions.set(sender, request)
  const next = await EditorSession.open(target.root, target.assetId, stageId)
  if (sender.isDestroyed()) {
    next.close()
    throw new Error('편집 창이 닫혔습니다.')
  }
  if (isMotionStage(stageId)) next.rigBuilder = rigBuilderFor(target.root)
  if (stageId === RIG_STAGES[1] || partsStageDirection(stageId) || isMotionStage(stageId)) next.rigTurner = rigTurnerFor(next)
  // Finish any requested work, but only the latest open may subscribe to changes.
  if (sessions.get(sender) !== request) return next
  request.editor = next
  const isCurrent = () => !sender.isDestroyed() && sessions.get(sender)?.editor === next
  next.watch(async () => {
    if (!isCurrent()) return
    const view = await currentView(next).catch(() => null)
    if (!view || !isCurrent()) return
    const change: EditorChanged = {
      target: { root: next.root, assetId: next.asset.meta.assetId, stageId: next.stage.stageId },
      result: { ok: true, view, message: view.history[0]?.reason === STRIDE_EDIT ? '발 맞추기를 저장했습니다' : '다른 창(AI나 명령)이 작업본을 고쳐서 새로 읽었습니다' }
    }
    sender.send(EDITOR_IPC.changed, change)
  })
  if (sessionWindows.has(sender)) return next
  sessionWindows.add(sender)
  sender.once('destroyed', () => closeSession(sender))
  return next
}

/** Runs `work`, then always answers with the draft as it is now, so a refused edit also refreshes the canvas. */
async function run(sender: WebContents, target: EditorTarget, work?: (s: EditorSession) => Promise<string | null | void>): Promise<EditorResult> {
  let s: EditorSession
  try {
    s = await session(sender, target)
  } catch (error) {
    return { ok: false, ...editorError(error, true), view: null }
  }
  try {
    const note = await work?.(s)
    return { ok: true, view: await currentView(s), message: note ?? null }
  } catch (error) {
    const view = await currentView(s).catch(() => null)
    return { ok: false, ...editorError(error, !work), view }
  }
}

export function registerEditorIpc(): void {
  ipcMain.handle(EDITOR_IPC.open, async (e, target: EditorTarget) => {
    const drawing = isLayerPaintStage(target.stageId) ? drawings.get(e.sender) : null
    const result = await run(e.sender, target, async () => drawing?.recovered ? '남은 그리기 있음 · 지난번에 저장한 그림을 이어서 엽니다.' : null)
    if (result.ok && drawing?.pending.length) result.pendingPaint = drawing.pending
    return result
  })
  handleErrorIpc(EDITOR_IPC.keepLayerPaint, '편집 보관', 'ipc-rejected', (e, target: EditorTarget, waiting: PendingPaint[]) =>
    ownDrawing(e.sender, target).keep(waiting))
  handleErrorIpc(EDITOR_IPC.act, '편집 저장', 'ipc-rejected', async (e, target: EditorTarget, action: EditorAction) => {
    let addedLayerId: string | undefined
    const result = await run(e.sender, target, async (s) => {
      addedLayerId = await s.act(action)
      return action.type === 'deleteReference' ? '밑바탕을 지웠습니다' : null
    })
    return result.ok && addedLayerId ? { ...result, addedLayerId } : result
  })
  handleErrorIpc(EDITOR_IPC.undo, '편집 저장', 'ipc-rejected', (e, target: EditorTarget) => run(e.sender, target, async (s) => (await s.undo()) ?? '되돌릴 편집이 없습니다'))
  handleErrorIpc(EDITOR_IPC.redo, '편집 저장', 'ipc-rejected', (e, target: EditorTarget) => run(e.sender, target, async (s) => (await s.redo()) ?? '다시 할 편집이 없습니다'))
  handleErrorIpc(EDITOR_IPC.restoreVersion, '작업본 복원', 'ipc-rejected', (e, target: EditorTarget, version: number, draftHash: string) =>
    run(e.sender, target, async (s) => {
      await s.restoreVersion(version, draftHash)
      return `${version}판에서 새 작업본을 만들었습니다`
    }))
  ipcMain.handle(EDITOR_IPC.inputRecords, (e, target: EditorTarget, version: number | null) => {
    const open = sessions.get(e.sender)?.editor
    if (!open || open.root !== target.root || open.asset.meta.assetId !== target.assetId || open.stage.stageId !== target.stageId) {
      throw new Error('이 편집기는 닫혔습니다.')
    }
    return open.inputRecords(version)
  })
  handleErrorIpc(EDITOR_IPC.addReference, '편집 저장', 'ipc-rejected', (e, target: EditorTarget) =>
    run(e.sender, target, async (s) => {
      const win = BrowserWindow.fromWebContents(e.sender)
      if (!win) throw new Error('창이 없습니다')
      const picked = await dialog.showOpenDialog(win, { title: '밑바탕으로 깔 PNG 고르기', properties: ['openFile'], filters: [{ name: 'PNG', extensions: ['png'] }] })
      const path = picked.filePaths[0]
      if (picked.canceled || !path) return null
      await s.addReference(path)
      return '밑바탕을 맨 아래에 깔았습니다'
    })
  )
  handleErrorIpc(EDITOR_IPC.commit, '편집 저장', 'ipc-rejected', async (e, target: EditorTarget, docHash: string, reason?: unknown) => {
    const key = JSON.stringify([resolve(target.root), target.assetId, target.stageId ?? '04-touch'])
    const active = confirming.get(key)
    if (active) return active
    const confirmation = (async () => {
      const why = typeof reason === 'string' ? reason : ''
      let reasonFor: string | null = null
      const result = await run(e.sender, target, async (s) => {
        const win = BrowserWindow.fromWebContents(e.sender)
        if (!win) throw new Error('창이 없습니다')
        // M51: a reason is written after this question was already answered, so it is not asked twice.
        const answer = why ? { response: 0 } : await dialog.showMessageBox(win, {
          type: 'question',
          buttons: ['판 확정', '그만두기'],
          defaultId: 0,
          cancelId: 1,
          message: '지금 작업본을 새 판으로 확정할까요?',
          detail: await s.commitNote() + '확정한 판은 잠겨서 다시 고치지 않습니다. 작업본은 그대로 남아 계속 고칠 수 있습니다.'
        })
        if (answer.response !== 0) return null
        const stageId = s.stage.stageId
        if (!isMotionStage(stageId)) return `${await s.commit(docHash)}판으로 확정했습니다`
        const done = await editorConfirmMotion({ ...target, stageId }, docHash, why)
        if ('version' in done) return `${done.version}판으로 확정했습니다`
        reasonFor = done.reasonFor
        return `그림 검토가 ${done.reasonFor}를 냈습니다. 손질한 뒤 다시 검토하거나, 그대로 확정하는 까닭을 위 칸에 적어 주세요.`
      })
      return result.ok && reasonFor ? { ...result, reasonFor } : result
    })().finally(() => confirming.delete(key))
    confirming.set(key, confirmation)
    return confirmation
  })
  ipcMain.handle(EDITOR_IPC.turnPreview, async (e, target: EditorTarget, partId: string): Promise<EditorTurnResult> => {
    try {
      return { ok: true, images: await (await session(e.sender, target)).turnPreview(partId) }
    } catch (error) {
      return { ok: false, error: message(error) }
    }
  })
  ipcMain.handle(EDITOR_IPC.parts, async (_e, target: EditorTarget): Promise<PartListReply> => {
    try {
      return { ok: true, ...await listParts(await openLibrary(target.root)) }
    } catch (error) {
      return { ok: false, error: message(error) }
    }
  })
  ipcMain.handle(EDITOR_IPC.savePart, async (e, target: EditorTarget, layerIds: string[], name: string): Promise<PartReply> => {
    try {
      await (await session(e.sender, target)).savePart(layerIds, name)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: message(error) }
    }
  })
  ipcMain.handle(EDITOR_IPC.removePart, async (_e, target: EditorTarget, partId: string): Promise<PartReply> => {
    try {
      await removePart(await openLibrary(target.root), partId)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: message(error) }
    }
  })
  ipcMain.handle(EDITOR_IPC.findShape, async (e, target: EditorTarget, layerId: string, frameId: string, cells: number[], frameIds: string[]): Promise<EditorFindResult> => {
    try {
      return { ok: true, ...await (await session(e.sender, target)).findShape(layerId, frameId, cells, frameIds) }
    } catch (error) {
      return { ok: false, error: message(error) }
    }
  })
  ipcMain.handle(EDITOR_IPC.openLayerPaint, async (e, target: StageTarget, seenHash: string, layerId: string, part: LayerPaintPart) => {
    try {
      const sender = e.sender
      if (drawings.has(sender)) throw new Error('열려 있는 그림을 먼저 넣거나 버려 주세요.')
      closeSession(sender)
      const drawing = await openLayerPaint(target, seenHash, layerId, part)
      if (sender.isDestroyed() || drawings.has(sender)) {
        await drawing.release()
        throw new Error('그리기 화면이 바뀌었습니다.')
      }
      const { stageId } = drawing
      trackDrawing(sender, { ...target, stageId }, drawing)
      return { ok: true, stageId }
    } catch (error) {
      return { ok: false, error: message(error) }
    }
  })
  handleErrorIpc(EDITOR_IPC.applyLayerPaint, '편집 저장', 'ipc-rejected', async (e, target: EditorTarget, retryHash?: string) => {
    try {
      return await finishDrawing(e.sender, target, false, retryHash)
    } catch (error) {
      if (error instanceof LayerPaintConflict) return { ok: false, error: error.message, retryHash: error.retryHash }
      captureError(error)
      return { ok: false, error: message(error) }
    }
  })
  handleErrorIpc(EDITOR_IPC.discardLayerPaint, '편집 저장', 'ipc-rejected', async (e, target: EditorTarget) => {
    try {
      return await finishDrawing(e.sender, target, true)
    } catch (error) {
      captureError(error)
      return { ok: false, error: message(error) }
    }
  })
  ipcMain.handle(EDITOR_IPC.close, (e) => {
    closeSession(e.sender)
  })
}
