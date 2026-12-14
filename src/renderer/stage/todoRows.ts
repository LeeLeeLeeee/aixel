import type { CharacterTodo, CharacterTodosView } from '../../shared/characterTodos'
import type { RunView } from '../../shared/runs'
import { isMotionStage, RIG_PLAN_FAILURE } from '../../shared/motions'
import { runAccountText, runLoginText } from '../common/runLogin'

const ORDER = { block: 0, decision: 1, waivable: 2, notice: 3 } as const

/** M20 (17): words in a program's own voice (「FileNotFoundError: …」, a file path), not the app's. */
const RAW_ERROR = /\b\w+(?:Error|Exception)\b|Traceback|\[Errno|(?:^|[\s'"(])\/(?:private|tmp|Users|var|home)\//

/**
 * M20 (17): a stopped run's plain sentence and the words to fold under 「자세히」. The CLI's own last line is always
 * folded; a reason in a program's own voice (a thrown error passed on as it was) is folded too, under `plain`.
 */
export function failureWords(reason: string | null | undefined, detail: string | null | undefined, plain: string): { reason: string; detail: string | null } {
  if (reason && RAW_ERROR.test(reason)) return { reason: plain, detail: [reason, detail].filter(Boolean).join('\n') }
  return { reason: reason || plain, detail: detail || null }
}

export function rigPlanFailureWords(run: RunView): string | null {
  const { task, target, failure } = run
  if (!failure?.detail || failure.kind === 'pose-refused' || !isMotionStage(target.stageId) || (task.kind !== 'stage' && task.kind !== 'redo')) return null
  const { detail } = failure
  if (detail.startsWith(RIG_PLAN_FAILURE)) return detail
  return /^\d+번이 1번과 같음\./.test(detail) ? `${RIG_PLAN_FAILURE} ${detail}` : null
}

function stoppedRuns(runs: RunView[], view: CharacterTodosView): CharacterTodo[] {
  const seen = new Set<string>()
  return runs.flatMap((run): CharacterTodo[] => {
    const { stageId } = run.target
    const stage = view.stageLabels[stageId]
    if (!stage) return []
    const task = run.task
    // W56a: a 기본 동작's after-review only notes; when it stops nothing waits on it.
    if (task.kind === 'poseNote') return []
    const job = task.kind === 'stage' ? task.rig?.job : undefined
    // M12e: 01 asks Codex and agy side by side; each AI's last stop is its own row.
    const drawer = stageId === '01-design' && run.worker.type === 'cli' ? `:${run.worker.choice.tool}` : ''
    const key = `${stageId}:${job ?? (task.kind === 'redo' ? 'stage' : task.kind)}${drawer}`
    if (seen.has(key)) return []
    seen.add(key)
    if (run.state !== 'failed' || run.worker.type !== 'cli' || view.poseReviewRuns.includes(run.runId)) return []
    // Confirmed, edited or started again since it stopped (e.g. the shape drawn by hand): dealt with another way.
    const changed = view.changedAt[stageId]
    if (changed && changed > (run.endedAt ?? run.queuedAt)) return []
    const planFailure = rigPlanFailureWords(run)
    if (planFailure) return [{
      id: run.runId, stageId, stage, status: 'block', focus: { kind: task.kind === 'redo' ? 'status' : 'plan' },
      problem: planFailure,
      remedy: task.kind === 'redo' ? '검사 결과 보기' : '컷 계획 보기'
    }]
    const login = runLoginText(run)
    const action = task.kind === 'check' ? '그림 검토' : job === 'draw-short' ? '새 모양 그리기' : task.kind === 'redo' ? '다시 요청' : 'AI 실행'
    const words = login ? { reason: '', detail: [run.failure?.reason, run.failure?.detail].filter(Boolean).join('\n') }
      : failureWords(run.failure?.reason, run.failure?.detail, '')
    return [{
      id: run.runId, stageId, stage, status: 'block', focus: { kind: 'status' }, runId: run.runId,
      problem: [`${action} 중 멈췄습니다.`, words.reason].filter(Boolean).join(' '), ...(words.detail && { detail: words.detail }),
      remedy: login || `${runAccountText(run)} 원인을 확인한 뒤 다시 하기`
    }]
  })
}

/** The rows to show: the open stage or motion first, then 막힘, 판단 대기, 넘길 수 있는 지적, 알림 within each. */
export function todoRows(view: CharacterTodosView, runs: RunView[], current: string | readonly string[] | null): CharacterTodo[] {
  const here = new Set(typeof current === 'string' ? [current] : current ?? [])
  return [
    ...view.rows.filter((row) => !row.runId ||
      runs.find(({ target, task }) => target.stageId === row.stageId && task.kind === 'stage' && !task.rig)?.runId === row.runId),
    ...stoppedRuns(runs, view)
  ].sort((a, b) => Number(here.has(b.stageId)) - Number(here.has(a.stageId)) || ORDER[a.status] - ORDER[b.status])
}
