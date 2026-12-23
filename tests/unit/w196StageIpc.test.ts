import { EventEmitter } from 'node:events'
import { beforeAll, expect, it, vi } from 'vitest'
import { registerStageIpc } from '../../src/main/stages'
import { STAGE_IPC } from '../../src/shared/stages'
import { tempDir } from './helpers'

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
})

it('타일 움직임 무늬 요청은 창이 사라지면 멈춘다', async () => {
  const sender = new EventEmitter()
  let signal: AbortSignal | undefined
  drawLayerPictures.mockImplementation((_root, _doc, _base, _palette, _request, options: { signal?: AbortSignal }) => new Promise((_, reject) => {
    signal = options.signal
    signal?.addEventListener('abort', () => reject(signal!.reason))
    if (!signal) reject(new Error('멈출 수 없음'))
  }))
  const answer = handlers.get(STAGE_IPC.requestTileMotionPattern)!({ sender }, { root: 'r', assetId: 'a', stageId: '05-tile' }, 'hash', '')
  await vi.waitFor(() => expect(signal).toBeDefined())
  sender.emit('destroyed')
  expect(await answer).toMatchObject({ ok: false })
  expect(signal!.aborted).toBe(true)
  expect(sender.eventNames()).toEqual([])
})
