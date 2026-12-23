import { beforeEach, describe, expect, it, vi } from 'vitest'

// W60m 리뷰 1, 5: 「옛 기준 동작 다시 짓기」 goes motion by motion, looks again before each one, and one motion failing
// does not stop the rest. The run queue and the motion store are stand-ins; what is checked is the press's order.
const motions = vi.hoisted(() => ({ old: [] as { stageId: string; label: string; rebuilt: boolean }[], open: new Map<string, () => unknown>() }))
const runs = vi.hoisted(() => ({
  active: new Map<string, unknown>(), started: [] as string[], accepted: [] as string[],
  state: 'done', settled: vi.fn<(id: string) => Promise<unknown>>(), cancel: vi.fn<(id: string, reason?: string) => Promise<void>>()
}))

vi.mock('../../src/core/stages/motions', () => ({
  oldBaseMotions: vi.fn(async () => motions.old.map((m) => ({ ...m, name: m.label }))),
  openMotion: vi.fn(async ({ stageId }: { stageId: string }) => motions.open.get(stageId)!())
}))
vi.mock('../../src/core/stages/modelMotion', () => ({ rebaseAnyMotion: vi.fn() }))
vi.mock('../../src/core/stages/character', () => ({ stageAsset: vi.fn(async () => ({})) }))
vi.mock('../../src/core/stages/motionPick', () => ({}))
vi.mock('../../src/core/stages/motionRuns', () => ({}))
vi.mock('../../src/main/motionPick', async (original) => ({
  ...await original<typeof import('../../src/main/motionPick')>(),
  startPoseNote: vi.fn(async () => undefined)
}))
vi.mock('../../src/main/runner/service', () => ({
  runService: () => ({
    active: ({ stageId }: { stageId: string }) => runs.active.get(stageId) ?? null,
    start: async ({ target }: { target: { stageId: string } }) => {
      runs.started.push(target.stageId)
      return { ok: true, run: { runId: `run-${target.stageId}`, state: runs.state, decision: 'waiting', worker: { type: 'app', name: '한 장 움직이기' } } }
    },
    settled: runs.settled,
    cancel: runs.cancel,
    result: async () => ({ aiHash: 'a', draftHash: 'd' }),
    accept: async ({ runId }: { runId: string }) => {
      runs.accepted.push(runId)
      return { ok: true }
    }
  })
}))

const { rebaseAnyMotion } = await import('../../src/core/stages/modelMotion')
const { rebuildOldMotions, rebuildState, stopRebuild } = await import('../../src/main/motionRebuild')

const target = { root: '/lib', assetId: 'a1' }
const view = { selectedSourceVersion: 2, latestSourceVersion: 2, sourceVersion: 1, draftHash: 'h', plan: { kind: 'hold' }, model: null }
const worker = { type: 'app' as const, job: 'script' as const, name: '짓기' }

async function press(): Promise<string | null> {
  await rebuildOldMotions(target, worker, { resourceRoot: '/' })
  await vi.waitFor(() => expect(rebuildState(target)?.going).toBe(false))
  return rebuildState(target)?.stop ?? null
}

beforeEach(() => {
  motions.old = [{ stageId: 'm-a', label: '걷기', rebuilt: false }, { stageId: 'm-b', label: '뛰기', rebuilt: false }]
  motions.open = new Map([['m-a', () => view], ['m-b', () => view]])
  runs.active.clear()
  runs.started = []
  runs.accepted = []
  runs.state = 'done'
  runs.settled.mockReset().mockResolvedValue(null)
  runs.cancel.mockReset().mockResolvedValue(undefined)
})

describe('W60m 리뷰 고침: 옛 기준 동작 한꺼번에 다시 짓기', () => {
  it('자세 없이 그린 동작은 새 기준으로 옮기지 않고 자세를 먼저 정하라고 알린다', async () => {
    motions.open.set('m-a', () => ({ ...view, picture: 'drawn', frames: [] }))
    expect(await press()).toContain('걷기 · 자세를 먼저 정해야 그릴 수 있습니다')
    expect(runs.started).toEqual(['m-b'])
    expect(vi.mocked(rebaseAnyMotion)).not.toHaveBeenCalled()
  })

  it('첫 실행을 취소하면 다음 동작은 시작하지 않는다', async () => {
    runs.state = 'running'
    let settle!: (value: unknown) => void
    runs.settled.mockReturnValueOnce(new Promise((resolve) => { settle = resolve }))
    runs.cancel.mockImplementationOnce(async () => settle({ state: 'canceled', cancelReason: '사람이 멈춤' }))
    const done = press()
    await vi.waitFor(() => expect(runs.settled).toHaveBeenCalledWith('run-m-a'))
    await stopRebuild(target)
    expect(runs.cancel).toHaveBeenCalledWith('run-m-a', '사람이 멈춤')
    expect(await done).toContain('사람이 멈춤')
    expect(runs.started).toEqual(['m-a'])
    expect(runs.accepted).toEqual([])
  })

  it('실행을 준비하는 동안 취소하면 어느 동작도 시작하지 않는다', async () => {
    let finishOpen!: (value: typeof view) => void
    const opened = new Promise<typeof view>((resolve) => { finishOpen = resolve })
    motions.open.set('m-a', () => opened)
    const done = press()
    await vi.waitFor(() => expect(rebuildState(target)?.progress?.stageId).toBe('m-a'))
    await stopRebuild(target)
    expect(rebuildState(target)?.progress?.stopping).toBe(true)
    finishOpen(view)
    expect(await done).toBe('사람이 멈춤')
    expect(runs.cancel).not.toHaveBeenCalled()
    expect(runs.started).toEqual([])
  })

  it('리뷰 5: 한 동작에서 예외가 나도 나머지 동작을 짓고, 멈춘 까닭에 그 동작을 적습니다', async () => {
    motions.open.set('m-a', () => { throw new Error('계획을 계산하지 못했습니다') })
    const stop = await press()
    expect(runs.started).toEqual(['m-b'])
    expect(runs.accepted).toEqual(['run-m-b'])
    expect(stop).toContain('걷기 · 계획을 계산하지 못했습니다')
  })

  it('리뷰 1: 앞 동작을 짓는 동안 옛 기준을 그대로 쓰기로 한 동작은 건너뜁니다', async () => {
    motions.open.set('m-a', () => {
      motions.old = motions.old.filter(({ stageId }) => stageId !== 'm-b')
      return view
    })
    const stop = await press()
    expect(runs.started).toEqual(['m-a'])
    expect(runs.accepted).toEqual(['run-m-a'])
    expect(stop).toContain('뛰기 · 그사이 옛 기준 그대로 쓰기를 골랐거나')
  })

  it('리뷰 1: 앞 동작을 짓는 동안 다른 실행이 시작된 동작은 건너뜁니다', async () => {
    motions.open.set('m-a', () => {
      runs.active.set('m-b', { runId: 'person-run', state: 'running' })
      return view
    })
    const stop = await press()
    expect(runs.started).toEqual(['m-a'])
    expect(runs.accepted).toEqual(['run-m-a'])
    expect(stop).toContain('뛰기 · 다른 실행이 걸려 있어 건너뛰었습니다')
  })

  it('리뷰 1: 사람이 시작한 실행이 걸린 동작은 그 결과를 받아들이지 않고 건너뜁니다', async () => {
    runs.active.set('m-a', { runId: 'person-run', state: 'done', decision: 'waiting', worker })
    const stop = await press()
    expect(runs.accepted).toEqual(['run-m-b'])
    expect(stop).toContain('걷기 · 다른 실행')
  })
})
