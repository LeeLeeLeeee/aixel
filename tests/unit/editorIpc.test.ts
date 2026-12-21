import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createAsset, openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import { documentHash, StageStore } from '../../src/core/stage'
import { registerEditorIpc } from '../../src/main/editor'
import { EditorSession } from '../../src/main/editorService'
import { EDITOR_IPC } from '../../src/shared/api'
import type { EditorAction, EditorResult, EditorTarget } from '../../src/shared/editor'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const { handlers, buildRig, showMessageBox } = vi.hoisted(() => ({
  handlers: new Map<string, (event: { sender: typeof sender }, target?: EditorTarget, action?: EditorAction | string) => EditorResult | Promise<EditorResult>>(),
  buildRig: vi.fn(),
  showMessageBox: vi.fn()
}))
vi.mock('electron', () => ({ BrowserWindow: { fromWebContents: () => ({}) }, dialog: { showMessageBox }, ipcMain: { handle: handlers.set.bind(handlers) } }))
vi.mock('../../src/main/rigBuilder', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/main/rigBuilder')>(),
  rigBuilderFor: () => buildRig
}))

const sender = { id: 1, once: vi.fn(), isDestroyed: () => false, send: vi.fn() }
const ipc = (channel: string, target: EditorTarget, action?: EditorAction | string) => handlers.get(channel)!({ sender }, target, action)

async function setup() {
  registerEditorIpc()
  const library = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(library, png, { name: '시험', palette: [DARK, RED] })
  const stage = new StageStore<PixelDocument>(await openAsset(library, assetId), '04-touch')
  return { target: { root: library.root, assetId }, stage }
}

afterEach(() => {
  handlers.get(EDITOR_IPC.close)?.({ sender })
  handlers.clear()
  buildRig.mockReset()
  showMessageBox.mockReset()
  sender.send.mockClear()
  vi.restoreAllMocks()
})

it.each([true, false])('겹친 열기는 마지막 요청만 감시하고 창을 닫으면 모두 해제한다 (먼저 연 쪽 먼저 완료 %s)', async (inOrder) => {
  const { target: first } = await setup()
  const { target: second } = await setup()
  const window = { ...sender, id: 2, once: vi.fn() }
  const a = await EditorSession.open(first.root, first.assetId)
  const b = await EditorSession.open(second.root, second.assetId)
  let releaseA!: (session: EditorSession) => void
  let releaseB!: (session: EditorSession) => void
  vi.spyOn(EditorSession, 'open').mockReturnValueOnce(new Promise((resolve) => { releaseA = resolve }))
    .mockReturnValueOnce(new Promise((resolve) => { releaseB = resolve }))
  const active = new Set<EditorSession>()
  vi.spyOn(EditorSession.prototype, 'watch').mockImplementation(function (this: EditorSession) { active.add(this) })
  vi.spyOn(EditorSession.prototype, 'close').mockImplementation(function (this: EditorSession) { active.delete(this) })
  const open = handlers.get(EDITOR_IPC.open)!
  const one = open({ sender: window }, first)
  const two = open({ sender: window }, second)
  if (inOrder) {
    releaseA(a)
    await one
    releaseB(b)
  } else {
    releaseB(b)
    await two
    releaseA(a)
  }
  await Promise.all([one, two])
  const beforeClose = [...active].map((session) => session.root)
  window.once.mock.calls.find(([event]) => event === 'destroyed')![1]()
  expect(beforeClose).toEqual([second.root])
  expect(active.size).toBe(0)
})

it('discards an outside edit after switching assets and identifies changes from the current stage', async () => {
  const { target: first } = await setup()
  const { target: second } = await setup()
  const watchers: Array<() => void> = []
  vi.spyOn(EditorSession.prototype, 'watch').mockImplementation((callback) => { watchers.push(callback) })
  expect(await ipc(EDITOR_IPC.open, first)).toMatchObject({ ok: true })

  const view = EditorSession.prototype.view
  let markStarted!: () => void
  let release!: () => void
  const started = new Promise<void>((resolve) => { markStarted = resolve })
  const released = new Promise<void>((resolve) => { release = resolve })
  vi.spyOn(EditorSession.prototype, 'view').mockImplementation(async function (this: EditorSession, workspace) {
    if (this.asset.meta.assetId === first.assetId) {
      markStarted()
      await released
    }
    return view.call(this, workspace)
  })
  const stale = watchers[0]()
  await started
  try {
    expect(await ipc(EDITOR_IPC.open, second)).toMatchObject({ ok: true })
  } finally {
    release()
  }
  await stale
  expect(sender.send).not.toHaveBeenCalled()
  await watchers[1]()
  expect(sender.send).toHaveBeenCalledExactlyOnceWith(EDITOR_IPC.changed, {
    target: { ...second, stageId: '04-touch' },
    result: expect.objectContaining({ ok: true })
  })
})

describe('editor IPC errors', () => {
  it('separates the duplicate cut status from the document diagnostic', async () => {
    const { target, stage } = await setup()
    const draft = await stage.readDraft()
    draft.document.frames.push(draft.document.frames[0])
    await writeFile(join(stage.dir, 'draft.json'), JSON.stringify(draft))

    expect(await ipc(EDITOR_IPC.open, target)).toEqual({
      ok: false,
      error: '컷 정보가 겹침',
      errorDetail: '픽셀 문서: 프레임 id가 겹칩니다',
      view: null
    })
  })

  it('keeps the latest canvas and raw conflict diagnostic when a pixel edit is refused', async () => {
    const { target, stage } = await setup()
    expect(await ipc(EDITOR_IPC.open, target)).toMatchObject({ ok: true })
    const { document } = await stage.readDraft()
    const layerId = document.layers[0].id
    const frameId = document.frames[0].id
    const cells = [{ x: 0, y: 0, before: null, after: RED }]
    const change: CellsChange = { type: 'cells', layerId, frameId, cells }
    await stage.applyEdit({ author: 'run:r1', reason: '시험 AI 편집', baseHash: documentHash(document), changes: [change] })
    const result = await ipc(EDITOR_IPC.act, target, { type: 'cells', layerId, cells: [{ ...cells[0], after: DARK }] })

    expect(result).toMatchObject({
      ok: false,
      error: '편집 충돌 · 다른 창이나 AI가 같은 픽셀을 먼저 고침',
      errorDetail: expect.stringContaining('칸의 지금 색이 before와 달라'),
      view: { layers: [{ id: layerId }] }
    })
    expect(result.view?.layers[0].cells[0]).toBe(RED)
  })

  it('shows an out-of-canvas recovery and keeps the offending coordinates in the detail', async () => {
    const { target, stage } = await setup()
    const { document } = await stage.readDraft()
    const layerId = document.layers[0].id
    const result = await ipc(EDITOR_IPC.act, target, { type: 'cells', layerId, cells: [{ x: -1, y: 2, before: null, after: RED }] })

    expect(result).toMatchObject({
      ok: false,
      error: '캔버스 밖 픽셀 · 캔버스 안에서 편집 · (-1, 2)',
      errorDetail: '캔버스 밖 칸: (-1, 2)',
      view: { layers: [{ id: layerId }] }
    })
    expect(documentHash((await stage.readDraft()).document)).toBe(documentHash(document))
  })

  it('sends a direct recovery instruction without adding a duplicate detail', async () => {
    const { target, stage } = await setup()
    const { document } = await stage.readDraft()
    const layerId = document.layers[0].id
    await ipc(EDITOR_IPC.act, target, { type: 'setLayerVisible', layerId, visible: false })
    const result = await ipc(EDITOR_IPC.act, target, { type: 'cells', layerId, dither: true, cells: [{ x: 0, y: 0, before: null, after: RED }] })
    expect(result).toMatchObject({ ok: false, error: '보이는 레이어를 먼저 고르세요', view: { layers: [{ visible: false }] } })
    expect(result).not.toHaveProperty('errorDetail')
  })

  it('gives the motion screen a one-line cause and recovery when rebuilding cuts fails', async () => {
    registerEditorIpc()
    const library = await tempLibrary()
    const asset = await createAsset(library, { name: '시험', kind: 'character', method: 'pixel', partRig: 'biped' })
    const target = { root: library.root, assetId: asset.meta.assetId, stageId: 'motion-00000000-0000-0000-0000-000000000001' }
    const stage = new StageStore<PixelDocument>(asset, target.stageId)
    const document: PixelDocument = {
      schemaVersion: PIXEL_SCHEMA_VERSION, width: 6, height: 6, palette: [DARK], tags: [],
      frames: [{ id: 'f1', durationMs: 100 }],
      layers: [{ kind: 'rig-part', id: 'rig', name: '부위', visible: true, parts: [], shapes: [], frames: { f1: [] }, needsRebuild: ['f1'] }]
    }
    await stage.createDraft(document, 'human')
    const detail = '리그 작업 결과를 읽을 수 없습니다. Python 설정과 실행 기록을 확인해 주세요.'
    buildRig.mockRejectedValueOnce(new Error(detail))

    expect(await ipc(EDITOR_IPC.act, target, { type: 'rigRebuildAll' })).toMatchObject({
      ok: false,
      error: '컷 만들기 결과를 읽을 수 없음 · Python 설정과 실행 기록 확인',
      errorDetail: detail,
      view: { docHash: documentHash(document), rig: { rebuildCuts: ['f1'] } }
    })
    expect(buildRig).toHaveBeenCalledWith(expect.objectContaining({ cuts: ['f1'] }))
  })
})

it('asks once and saves once when the same stage is confirmed while the dialog or save is pending', async () => {
  const { target, stage } = await setup()
  const hash = documentHash((await stage.readDraft()).document)
  let answer!: (result: { response: number }) => void
  showMessageBox.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
  const save = EditorSession.prototype.commit
  let release!: () => void
  const saving = new Promise<void>((resolve) => { release = resolve })
  const commit = vi.spyOn(EditorSession.prototype, 'commit').mockImplementation(async function (this: EditorSession, hash) {
    await saving
    return save.call(this, hash)
  })
  const first = ipc(EDITOR_IPC.commit, target, hash)
  await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledTimes(1))
  const second = ipc(EDITOR_IPC.commit, { ...target, stageId: stage.stageId }, hash)
  answer({ response: 0 })
  await vi.waitFor(() => expect(commit).toHaveBeenCalledTimes(1))
  const third = ipc(EDITOR_IPC.commit, target, hash)
  release()
  const results = await Promise.all([first, second, third])
  expect(results[0]).toMatchObject({ ok: true, message: '1판으로 확정했습니다' })
  expect(results).toEqual([results[0], results[0], results[0]])
  expect(showMessageBox).toHaveBeenCalledTimes(1)
  expect(commit).toHaveBeenCalledTimes(1)
})
