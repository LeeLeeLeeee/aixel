import { isAssetRun, isBodySketchTarget, type AnyRunView, type RunQueueView, type RunView } from '../../shared/runs'

export const assetStageKey = ({ assetId, stageId }: RunView['target']): string => `${assetId}/${stageId}`
export const targetKey = (run: AnyRunView): string | null => isAssetRun(run) ? assetStageKey(run.target)
  : isBodySketchTarget(run.target) ? `sketch/${run.target.bodySketch.sketchId}` : null

/**
 * Issue 59: the recent Codex failures (account, capacity) the run list still shows. A failure gives way only to a run
 * of the same task on the same target queued after it ended (a retry); a run that was already going beside it, queued
 * in the same millisecond, or another kind of task (a check) does not hide it.
 */
export function codexFailures(queue: RunQueueView): AnyRunView[] {
  const others = [...queue.running, ...queue.waiting, ...queue.recent]
  return queue.recent.filter((run) => {
    const key = targetKey(run)
    if (!key || run.state !== 'failed' || !run.failure?.codexIssue) return false
    const endedAt = Date.parse(run.endedAt ?? '')
    return !others.some((other) => other.runId !== run.runId && targetKey(other) === key && other.task.kind === run.task.kind &&
      Date.parse(other.queuedAt) > endedAt)
  })
}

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
