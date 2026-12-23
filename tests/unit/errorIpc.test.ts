import { beforeAll, expect, it, vi } from 'vitest'
import { errorStore } from '../../src/main/errorJournal'
import { registerRunIpc } from '../../src/main/runner/ipc'
import { registerStageIpc } from '../../src/main/stages'
import { RIG_CHAIN_IPC } from '../../src/shared/rigChain'
import { RUN_IPC } from '../../src/shared/runs'
import { tempDir, tempLibrary } from './helpers'

const { handlers, getPath, getRun, runRigChain } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  getPath: vi.fn(),
  getRun: vi.fn(),
  runRigChain: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath, getAppPath: () => process.cwd() },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler), on: vi.fn() }
}))

vi.mock('../../src/main/runner/service', () => ({
  configureRunBridge: vi.fn(),
  stagesBridge: vi.fn(),
  runService: () => ({
    get: getRun, active: () => null, onChanged: vi.fn(),
    accept: () => ({ ok: false, error: '작업본을 저장하지 못했습니다.' }),
    repairTile: () => ({ ok: false, error: '타일을 저장하지 못했습니다.' })
  })
}))

vi.mock('../../src/core/stages/rigChain', () => ({
  rigChainBehind: vi.fn(),
  runRigChain
}))

beforeAll(async () => {
  getPath.mockReturnValue(await tempDir())
  registerStageIpc()
  registerRunIpc()
})

it('받아들이기와 타일 손질 오류를 실행의 라이브러리와 대상에 기록한다', async () => {
  const first = await tempLibrary()
  const second = await tempLibrary()
  const target = { root: first.root, assetId: 'tile', stageId: '05-tile' }
  getRun.mockImplementation((runId) => runId === 'run' ? { target, worker: { type: 'app' } } : null)
  const accept = handlers.get(RUN_IPC.accept)!
  const repair = handlers.get(RUN_IPC.tileRepair)!
  expect(await accept({}, { runId: 'run' })).toEqual({ ok: false, error: '작업본을 저장하지 못했습니다.' })
  expect(await repair({}, { runId: 'run' })).toEqual({ ok: false, error: '타일을 저장하지 못했습니다.' })

  const store = errorStore()
  const { groups, unread } = await store.list(first.root)
  expect(unread).toBe(2)
  expect(groups).toHaveLength(2)
  for (const group of groups) {
    const rows = await store.group(first.root, group.key)
    expect(rows).toMatchObject([{ target: { assetId: 'tile', stageId: '05-tile' } }])
  }
  expect(await store.list(second.root)).toMatchObject({ groups: [], unread: 0 })
  expect(await store.list(null)).toMatchObject({ groups: [], unread: 0 })
})

it('연쇄 실행의 예외를 해당 에셋에 한 번 기록한다', async () => {
  const first = await tempLibrary()
  const second = await tempLibrary()
  const target = { root: first.root, assetId: 'hero' }
  runRigChain.mockRejectedValueOnce(new Error('부위 계산에 실패했습니다.'))
  const run = handlers.get(RIG_CHAIN_IPC.run)!
  expect(await run({}, target)).toEqual({ ok: false, error: '부위 계산에 실패했습니다.' })

  const store = errorStore()
  const { groups, unread } = await store.list(first.root)
  expect(unread).toBe(1)
  expect(groups).toMatchObject([{ count: 1, operation: RIG_CHAIN_IPC.run }])
  expect(await store.group(first.root, groups[0].key)).toMatchObject([
    { target: { assetId: 'hero' }, operationLabel: '뒤 단계 이어서 다시 만들기' }
  ])
  expect(await store.list(second.root)).toMatchObject({ groups: [], unread: 0 })
})
