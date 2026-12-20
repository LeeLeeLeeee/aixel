import type { RunQueueView, RunView } from '../../shared/runs'

export function runDestination(run: Pick<RunView, 'target' | 'state' | 'task'>) {
  const showResult = run.state === 'done'
  const blockCandidate = showResult && run.task.kind === 'blocks' && !run.task.transfer
  return { target: run.target, showResult, blockCandidate }
}

export function watchRunQueue(
  readQueue: () => Promise<RunQueueView>,
  onChanged: (read: () => void) => () => void,
  publish: (queue: RunQueueView) => void
): () => void {
  let revision = 0
  const read = (): void => {
    const request = ++revision
    void readQueue().then((queue) => {
      if (request === revision) publish(queue)
    }, () => undefined)
  }
  const off = onChanged(read)
  read()
  return () => {
    revision++
    off()
  }
}
