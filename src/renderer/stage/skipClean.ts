import type { StageResult, StageTarget } from '../../shared/stages'

export async function skipCleanResult(target: StageTarget, waitingId?: string): Promise<StageResult> {
  if (waitingId) {
    const dropped = await window.aixelRuns.discardRun(waitingId)
    if (!dropped.ok) return { ok: false, stage: null, error: dropped.error }
  }
  return window.aixelStages.skipClean(target)
}
