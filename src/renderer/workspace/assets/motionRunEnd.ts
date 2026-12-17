import type { CharacterTasksView } from '../../../shared/characterTasks'
import type { PickInfo } from '../../../shared/motions'
import { DIRECTIONS_STAGE, type Direction } from '../../../shared/rig'
import type { RunView } from '../../../shared/runs'
import type { RunEnd } from '../runEndWords'

type Job = PickInfo['jobs'][number]

/** A direction's drawing the press left to take: its stage run is done and waits on 받기 or 버리기. */
export interface LeftResult {
  stageId: string
  dir: Direction | null
  runId: string
  /** The press stopped on this result's 크기·잘림 check (it takes a clean one by itself). */
  checkStopped: boolean
}

const waitingStageRun = (runs: readonly RunView[], stageId: string): RunView | null =>
  runs.find((run) => run.target.stageId === stageId && run.task.kind === 'stage' && run.state === 'done' && run.decision === 'waiting') ?? null

/** W89 a1: the results a stopped press left, one per direction, in the press's order (a running press takes its own). */
export function pressResults(job: Job | null | undefined, runs: readonly RunView[]): LeftResult[] {
  if (!job || job.running) return []
  return job.stages.flatMap(({ stageId, dir }) => {
    const run = waitingStageRun(runs, stageId)
    return run ? [{ stageId, dir, runId: run.runId, checkStopped: job.stop?.runId === run.runId }] : []
  })
}

/** The result to open first: the one of the direction shown, else the press's first. */
export function resultToOpen(results: readonly LeftResult[], dir: Direction | null): LeftResult | null {
  return results.find((r) => r.dir === dir) ?? results[0] ?? null
}

/**
 * W89 a1: how a stopped press ended, for the 새 동작 place's state: a result left to take (받기 전, or 검사에서 멈춤 when
 * the press stopped on its 크기·잘림 check), the person's 그만두기, a failed run, or a check before any run (계획 검사,
 * 자세 검토 거절). Null: the press did not stop (going on, or done).
 */
export function pressEnd(job: Job | null | undefined, runs: readonly RunView[]): RunEnd | null {
  if (!job || job.running) return null
  const results = pressResults(job, runs)
  if (results.length) return results.some((r) => r.checkStopped) ? 'checkStopped' : 'waiting'
  const refused = job.steps?.some((step) => step.refused)
  if (!job.stop && !refused) return null
  if (job.stop?.person) return 'canceled'
  const run = job.stop?.runId ? runs.find((r) => r.runId === job.stop!.runId) : undefined
  if (run?.state === 'failed' && run.failure?.kind !== 'pose-refused') return 'failed'
  if (run?.state === 'canceled') return 'canceled'
  return 'checkStopped'
}

/**
 * W89 a1: a motion's last AI drawing (a build or 고른 컷 다시 요청) that failed or was stopped, still about the draft
 * shown: a run started on another draft (the person drew or took a result since) is past. A refused 자세 검토 is the
 * motion's own 검사 state, not a failure here.
 */
export function motionRunEnd(stageRuns: readonly RunView[], draftHash: string | null): { end: Extract<RunEnd, 'failed' | 'canceled'>; run: RunView } | null {
  const run = stageRuns.find((r) => r.task.kind === 'stage' || r.task.kind === 'redo')
  if (!run || (run.baseHash !== null && run.baseHash !== draftHash)) return null
  if (run.state === 'failed' && run.failure?.kind !== 'pose-refused') return { end: 'failed', run }
  if (run.state === 'canceled') return { end: 'canceled', run }
  return null
}

/** A failed or stopped run's reason in one line. */
export function runEndWhy(run: RunView): string {
  if (run.state === 'canceled') return run.cancelReason ?? '그만둠'
  return run.failure?.reason ?? '까닭 없음'
}

/** W89 a1: the character draws more directions (07 방향 그림 is one of its stages) and has no confirmed 방향 그림 yet. */
export function directionsToDraw(tasks: Pick<CharacterTasksView, 'graph' | 'stages'>): boolean {
  return tasks.graph.stages.some(({ id }) => id === DIRECTIONS_STAGE)
    && !tasks.stages.some(({ def, versions }) => def.id === DIRECTIONS_STAGE && versions.length > 0)
}
