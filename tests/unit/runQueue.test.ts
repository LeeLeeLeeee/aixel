import { expect, it, vi } from 'vitest'
import type { RunQueueView, RunView } from '../../src/shared/runs'
import { codexFailures, runDestination, watchRunQueue } from '../../src/renderer/common/runQueue'

it('opens a finished joint and part candidate at the receiving screen', () => {
  const target = { root: '/lib', assetId: 'a', stageId: '05-mannequin' }
  const run = { target, state: 'done', task: { kind: 'blocks', job: 'job' } } as const satisfies Pick<RunView, 'target' | 'state' | 'task'>
  expect(runDestination(run)).toEqual({ target, showResult: true, blockCandidate: true })
  expect(runDestination({ ...run, state: 'running' }).blockCandidate).toBe(false)
  expect(runDestination({ ...run, task: { ...run.task, transfer: true } }).blockCandidate).toBe(false)
})

it('keeps the new queue count when a read from before taking a candidate arrives late', async () => {
  const before = [] as ((queue: RunQueueView) => void)[]
  const read = () => new Promise<RunQueueView>((resolve) => before.push(resolve))
  const publish = vi.fn()
  const off = vi.fn()
  let changed = (): void => { throw new Error('not subscribed') }
  const stop = watchRunQueue(read, (callback) => { changed = callback; return off }, publish)
  const empty = { limit: 5, pending: [], running: [], waiting: [], recent: [] } satisfies RunQueueView
  const pending = { ...empty, pending: [{ runId: 'candidate' } as RunView] }
  changed()
  before[1](empty)
  await Promise.resolve()
  before[0](pending)
  await Promise.resolve()
  expect(publish.mock.calls).toEqual([[empty]])
  changed()
  stop()
  before[2](pending)
  await Promise.resolve()
  expect(off).toHaveBeenCalledOnce()
  expect(publish).toHaveBeenCalledOnce()
})

it('issue 59: a Codex failure beside a parallel run of the same stage stays listed until a later retry', () => {
  const target = { root: '/lib', assetId: 'a', stageId: '01-design' }
  const run = (runId: string, number: number, state: RunView['state'], queuedAt: string, endedAt: string | null, codex = false) =>
    ({ runId, number, target, task: { kind: 'stage' }, state, queuedAt, endedAt, failure: codex ? { reason: '용량', detail: null, code: 'unknown', codexIssue: 'modelCapacity' } : null }) as unknown as RunView
  const failed = run('r1', 1, 'failed', '2026-12-21T10:00:00.000Z', '2026-12-21T10:05:00.000Z', true)
  const beside = run('r2', 2, 'running', '2026-12-21T10:01:00.000Z', null)
  const empty = { limit: 5, pending: [], running: [], waiting: [], recent: [] } satisfies RunQueueView
  // The parallel run started before the failure ended: it does not hide it, going or ended.
  expect(codexFailures({ ...empty, running: [beside], recent: [failed] })).toEqual([failed])
  const besideDone = { ...beside, state: 'done', endedAt: '2026-12-21T10:06:00.000Z' } as RunView
  expect(codexFailures({ ...empty, recent: [besideDone, failed] })).toEqual([failed])
  // Two parallel failures of the same stage are both listed.
  const besideFailed = { ...besideDone, state: 'failed', failure: failed.failure } as RunView
  expect(codexFailures({ ...empty, recent: [besideFailed, failed] })).toEqual([besideFailed, failed])
  // A retry queued after the failure ended takes its place.
  const retry = run('r3', 3, 'queued', '2026-12-21T10:07:00.000Z', null)
  expect(codexFailures({ ...empty, waiting: [retry], recent: [besideFailed, failed] })).toEqual([])
  // Other failures and other stages are not affected.
  const other = { ...failed, runId: 'r4', target: { ...target, stageId: '07-directions' } } as RunView
  expect(codexFailures({ ...empty, waiting: [retry], recent: [other, failed] })).toEqual([other])
  expect(codexFailures({ ...empty, recent: [{ ...failed, failure: { ...failed.failure!, codexIssue: undefined } } as RunView] })).toEqual([])
})

it('review-runexit 5: only a later run of the same task hides a Codex failure, and a run queued in the same millisecond does not', () => {
  const target = { root: '/lib', assetId: 'a', stageId: '04-touch' }
  const failed = { runId: 'r1', number: 1, target, task: { kind: 'stage' }, state: 'failed', queuedAt: '2026-12-21T10:00:00.000Z',
    endedAt: '2026-12-21T10:05:00.000Z', failure: { reason: '용량', detail: null, code: 'unknown', codexIssue: 'modelCapacity' } } as unknown as RunView
  const later = (runId: string, kind: string, queuedAt: string) =>
    ({ runId, number: 2, target, task: { kind }, state: 'queued', queuedAt, endedAt: null, failure: null }) as unknown as RunView
  const empty = { limit: 5, pending: [], running: [], waiting: [], recent: [] } satisfies RunQueueView
  expect(codexFailures({ ...empty, waiting: [later('c', 'check', '2026-12-21T10:06:00.000Z')], recent: [failed] })).toEqual([failed])
  expect(codexFailures({ ...empty, waiting: [later('same-ms', 'stage', '2026-12-21T10:05:00.000Z')], recent: [failed] })).toEqual([failed])
  expect(codexFailures({ ...empty, waiting: [later('retry', 'stage', '2026-12-21T10:05:00.001Z')], recent: [failed] })).toEqual([])
})
