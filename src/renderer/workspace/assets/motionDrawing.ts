import type { MotionView } from '../../../shared/motions'
import type { RunTask, RunView } from '../../../shared/runs'

export function paintedCutIndex(frames: MotionView['frames'], frameId: string | undefined): number {
  return frames.findIndex(({ id }) => id === frameId)
}

function drawRequestCuts(task: RunTask): string[] | undefined {
  if (task.kind === 'stage') return task.drawCuts?.cuts
  if (task.kind === 'redo' && task.redo.kind === 'cuts') return task.redo.frameIds
}

type DrawingReceipt = { received: string[]; empty: string[] }

export function drawingReceipt({ drawnHistory }: Pick<MotionView, 'drawnHistory'>, run: RunView): DrawingReceipt | null {
  const requested = drawRequestCuts(run.task)
  const taken = drawnHistory?.received[run.runId]
  if (!requested || !taken) return null
  return {
    received: requested.filter((id) => taken.includes(id)),
    empty: requested.filter((id) => !taken.includes(id))
  }
}

export function drawingRetries(view: Pick<MotionView, 'stageId' | 'frames' | 'drawnHistory'>, runs: RunView[]) {
  const history = view.drawnHistory
  const cuts: string[] = []
  const empty: string[] = []
  const failed: string[] = []
  let latestReceipt: DrawingReceipt | null = null
  if (!history) return { cuts, empty, failed, latestReceipt }
  const latest = new Map<string, { queuedAt: string; result: 'received' | 'empty' | 'failed' }>()
  // An unrelated redraw leaves each older miss in place.
  for (const run of runs) {
    if (run.target.stageId !== view.stageId || run.queuedAt < history.since) continue
    const receipt = run.decision === 'accepted' ? drawingReceipt(view, run) : null
    latestReceipt ??= receipt
    if (!receipt && run.state !== 'failed') continue
    for (const id of drawRequestCuts(run.task) ?? []) {
      if (latest.has(id)) continue
      const result = !receipt ? 'failed' : receipt.received.includes(id) ? 'received' : 'empty'
      latest.set(id, { queuedAt: run.queuedAt, result })
    }
  }
  for (const { id, drawn } of view.frames) {
    const run = latest.get(id)
    if (!run || !drawn || drawn.handEdited || run.result === 'received' || (drawn.restoredAt && drawn.restoredAt >= run.queuedAt)) continue
    cuts.push(id)
    if (run.result === 'empty') empty.push(id)
    else failed.push(id)
  }
  return { cuts, empty, failed, latestReceipt }
}
