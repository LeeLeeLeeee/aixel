import { expect, it, vi } from 'vitest'
import type { RunQueueView, RunView } from '../../src/shared/runs'
import { runDestination, watchRunQueue } from '../../src/renderer/common/runQueue'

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
