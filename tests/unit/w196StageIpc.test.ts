import { EventEmitter } from 'node:events'
import { beforeAll, expect, it, vi } from 'vitest'
import { errorStore } from '../../src/main/errorJournal'
import { registerStageIpc } from '../../src/main/stages'
import { registerStyleIpc, registerStyleRunHandlers } from '../../src/main/styles'
import { STAGE_IPC } from '../../src/shared/stages'
import { STAGE_SETUP_IPC } from '../../src/shared/stageSetup'
import { STYLE_IPC } from '../../src/shared/styles'
import { tempDir, tempLibrary } from './helpers'

const { handlers, getPath, drawLayerPictures } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  getPath: vi.fn(),
  drawLayerPictures: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath, getAppPath: () => process.cwd() },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler), on: vi.fn() }
}))
vi.mock('../../src/main/runner/service', () => ({
  configureRunBridge: vi.fn(), stagesBridge: vi.fn(), runService: () => ({ active: () => null, onChanged: vi.fn() })
}))
vi.mock('../../src/core/ai/layerPictures', async (real) => ({ ...await real<object>(), drawLayerPictures }))
vi.mock('../../src/core/stages/tileMotion', async (real) => ({ ...await real<object>(), tileMotionPictureJob: async () => ({}) }))

beforeAll(async () => {
  getPath.mockReturnValue(await tempDir())
  registerStageIpc()
  registerStyleIpc()
})

class TestSender extends EventEmitter {
  private destroyed = false
  send = vi.fn()
  isDestroyed() { return this.destroyed }
  destroy() {
    this.destroyed = true
    this.emit('destroyed')
  }
}

it('타일 움직임 무늬 요청은 창이 사라지면 멈춘다', async () => {
  const sender = new TestSender()
  let signal: AbortSignal | undefined
  drawLayerPictures.mockImplementation((_root, _doc, _base, _palette, _request, options: { signal?: AbortSignal }) => new Promise((_, reject) => {
    signal = options.signal
    signal?.addEventListener('abort', () => reject(signal!.reason))
    if (!signal) reject(new Error('멈출 수 없음'))
  }))
  const answer = handlers.get(STAGE_IPC.requestTileMotionPattern)!({ sender }, { root: 'r', assetId: 'a', stageId: '05-tile' }, 'hash', '')
  await vi.waitFor(() => expect(signal).toBeDefined(), 4000)
  expect(sender.send).toHaveBeenCalledWith(STYLE_IPC.onDesignJobs, [expect.objectContaining({ root: 'r' })])
  sender.send.mockClear()
  sender.destroy()
  expect(await answer).toMatchObject({ ok: false })
  expect(sender.send).not.toHaveBeenCalled()
  expect(signal!.aborted).toBe(true)
  expect(sender.eventNames()).toEqual([])
})

const recorded = async (root: string) => (await errorStore().list(root)).groups.map(({ operation }) => operation).sort()

it('저장이 실패하면 오류 목록에 남는다', async () => {
  const { root } = await tempLibrary()
  const target = { root, assetId: 'gone', stageId: '01-design' }
  for (const channel of [STAGE_IPC.pickCandidate, STAGE_IPC.setFinish, STAGE_IPC.outline, STAGE_IPC.saveTestMap, STAGE_IPC.acceptEdgeResult]) {
    expect(await handlers.get(channel)!({}, target, 'x', 'x')).toMatchObject({ ok: false })
  }
  registerStyleRunHandlers({ redraw: async () => { throw new Error('그리지 못했습니다.') } })
  expect(await handlers.get(STYLE_IPC.redraw)!({ sender: new TestSender() }, { root })).toEqual({ ok: false, error: '그리지 못했습니다.' })
  expect(await recorded(root)).toEqual([
    STAGE_IPC.pickCandidate, STAGE_IPC.setFinish, STAGE_IPC.outline, STAGE_IPC.saveTestMap, STAGE_IPC.acceptEdgeResult, STYLE_IPC.redraw
  ].sort())
})

it('화면이 스스로 읽는 요청은 실패해도 오류 목록에 남지 않는다', async () => {
  const { root } = await tempLibrary()
  const target = { root, assetId: 'gone', stageId: '01-design' }
  for (const channel of [STAGE_IPC.read, STAGE_IPC.open, STAGE_IPC.list, STAGE_IPC.checkSettings, STAGE_IPC.readTestMap, STAGE_SETUP_IPC.mannequinReference]) {
    await Promise.resolve(handlers.get(channel)!({}, target)).catch(() => undefined)
  }
  await handlers.get(STYLE_IPC.read)!({}, root, 'gone')
  expect(await recorded(root)).toEqual([])
  await handlers.get(STAGE_SETUP_IPC.mannequinReference)!({}, target, true)
  expect(await recorded(root)).toEqual([STAGE_SETUP_IPC.mannequinReference])
})

it('작업본이 바뀌었거나 실행이 끝나지 않아 거절한 저장은 오류 목록에 남지 않는다', async () => {
  const { root } = await tempLibrary()
  const save = (reason: string) => {
    registerStyleRunHandlers({ redraw: async () => { throw new Error(reason) } })
    return handlers.get(STYLE_IPC.redraw)!({ sender: new TestSender() }, { root })
  }
  for (const reason of [
    '그사이 작업본이 바뀌었습니다. 다시 읽고 고쳐 주세요', '가장 최근 편집이 human의 「칠하기」(으)로 바뀌어 되돌리지 않았습니다',
    '선택한 시안이 바뀌었습니다.', '이 단계의 실행 결과를 처리한 뒤 확정해 주세요.', '타일셋의 다른 실행을 마친 뒤 받아 주세요.'
  ]) {
    expect(await save(reason)).toEqual({ ok: false, error: reason })
  }
  expect(await recorded(root)).toEqual([])

  await save('저장된 입력 판의 그림이 바뀌었습니다.')
  expect(await recorded(root)).toEqual([STYLE_IPC.redraw])
})
