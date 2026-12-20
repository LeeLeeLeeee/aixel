import type { CharacterTasksView } from '../../../shared/characterTasks'
import { DRAWN_FIT_STOP, type PickInfo } from '../../../shared/motions'
import { DIRECTIONS_STAGE, type Direction } from '../../../shared/rig'
import type { RunView } from '../../../shared/runs'
import type { RunEnd } from '../runEndWords'

export function stillAtMotionStart<T>(origin: T, current: T, startedDir: Direction | null, currentDir: Direction | null): boolean {
  return origin === current && startedDir === currentDir
}

type Job = PickInfo['jobs'][number]

/** A press may span several directions. Only the displayed stage owns its clock, warning and login help. */
export function pressRun(job: Job | null, name: string, dir: Direction | null, runs: readonly RunView[]): RunView | undefined {
  if (job?.name !== name) return
  const stageId = job.stages.find((s) => s.dir === dir)?.stageId
  if (!stageId) return
  const stage = runs.filter((r) => r.target.stageId === stageId)
  const live = stage.find((r) => r.state === 'running' || r.state === 'queued')
  if (job.running) return live
  const stop = job.stop
  if (stop?.stageId !== stageId || !stop.runId) return
  return stage.find((r) => r.runId === stop.runId)
}

export function pressStopStage(job: Job | null | undefined, runs: readonly RunView[]): Job['stages'][number] | undefined {
  if (!job) return
  const stop = liveStop(job, runs)
  return stop ? job.stages.find((stage) => stage.stageId === stop.stageId) : undefined
}

/** The drawing a press stopped on and left to take: its stage run is done and waits on 받기 or 버리기. */
export interface LeftResult {
  stageId: string
  dir: Direction | null
  runId: string
  /** The press stopped on this result's 크기·잘림 check (it takes a clean one by itself). */
  checkStopped: boolean
}

/**
 * W89 a1 (리뷰 1): the result a stopped press left: the run its stop names, still waiting. A press stops on its first
 * problem, so it leaves one at most; a direction drawn apart from the press is not the press's.
 */
export function pressResult(job: Job | null | undefined, runs: readonly RunView[]): LeftResult | null {
  const stop = job?.stop
  if (!job || job.running || !stop?.runId) return null
  const run = runs.find((r) => r.runId === stop.runId)
  if (!run || run.task.kind !== 'stage' || run.state !== 'done' || run.decision !== 'waiting') return null
  const { stageId } = run.target
  return { stageId, dir: job.stages.find((s) => s.stageId === stageId)?.dir ?? null, runId: run.runId, checkStopped: stop.text.includes(DRAWN_FIT_STOP) }
}

/** 리뷰 7: a stop on a result taken or thrown away since is settled; the press goes on from its steps. */
export function liveStop(job: Job, runs: readonly RunView[]): Job['stop'] {
  const stop = job.stop
  if (!stop?.runId) return stop
  const run = runs.find((r) => r.runId === stop.runId)
  return run?.state === 'done' && run.decision !== 'waiting' ? null : stop
}

/**
 * W89 a1: how a stopped press ended, for the 새 동작 place's state: its result left to take (검사에서 멈춤 on the
 * 크기·잘림 check), the person's 그만두기, a failed run, a check before any run (계획 검사, 자세 검토 거절) or another
 * failure. Null: the press did not stop (going on, or done).
 */
export function pressEnd(job: Job | null | undefined, runs: readonly RunView[]): RunEnd | null {
  if (!job || job.running) return null
  const result = pressResult(job, runs)
  if (result) return result.checkStopped ? 'checkStopped' : 'waiting'
  const stop = liveStop(job, runs)
  const blocked = job.steps?.some((step) => step.refused || step.planBlocked)
  if (!stop) return blocked ? 'checkStopped' : null
  if (stop.person) return 'canceled'
  const run = stop.runId ? runs.find((r) => r.runId === stop.runId) : undefined
  if (run?.state === 'canceled') return 'canceled'
  if (blocked || run?.failure?.kind === 'pose-refused' || /계획 검사|자세 검토/.test(stop.text)) return 'checkStopped'
  return 'failed'
}

/**
 * W89 a1: a motion's last AI drawing (a build, its cuts, or a 다시 요청) that failed or was stopped, still about what is
 * shown. 리뷰 3: a build makes a new draft (its `baseHash` is that draft's), so it is current while the motion still needs
 * building; a cut drawing or a 다시 요청 copies the draft shown, so it is current while that draft is. A refused 자세 검토
 * is the motion's own 검사 state, not a failure here.
 */
export function motionRunEnd(stageRuns: readonly RunView[], draftHash: string | null, needsBuild: boolean): { end: Extract<RunEnd, 'failed' | 'canceled'>; run: RunView } | null {
  const run = stageRuns.find((r) => r.task.kind === 'stage' || r.task.kind === 'redo')
  if (!run) return null
  const build = run.task.kind === 'stage' && !run.task.drawCuts
  if (build ? !needsBuild : run.baseHash !== draftHash) return null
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
