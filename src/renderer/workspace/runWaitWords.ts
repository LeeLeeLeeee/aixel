import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { isMotionStage } from '../../shared/motions'
import type { RunView } from '../../shared/runs'
import { RUN_HISTORY_SIZE } from './contract'
import { reconnectingWords } from './runEndWords'

export const waitWords = {
  button: (label: string) => `${label} · AI`,
  choose: 'AI와 모델 고르기',
  remembered: '고른 AI는 이 캐릭터에서 다음에도 기본값입니다.',
  generations: (count: number) => `그림 생성 ${count}번`,
  login: '로그인 도움',
  pending: (count: number) => `받을 결과 ${count}`
}

export function generationWarning(run?: Pick<RunView, 'progress'>): string | null {
  const g = run?.progress.generation
  return g && g.count !== null && g.count > g.limit ? `규칙 위반 · 그림을 ${g.count}번 생성함` : null
}

/** review-runexit 6: the run line's picture warnings: a broken limit and a count not saved yet, both when both hold. */
export function runGenerationWarning(run?: Pick<RunView, 'progress'>): { violation: boolean; text: string } | null {
  const violation = generationWarning(run)
  const text = [violation, run?.progress.generationUnsaved].filter(Boolean).join(' / ')
  return text ? { violation: !!violation, text } : null
}

export function aiRun(run: RunView): boolean {
  return run.worker.type === 'cli' && (!run.sheetRunId || run.sheetRunId === run.runId) && !(run.task.kind === 'redo' && run.task.fillFrom)
}

type Task = RunView['task']['kind']
const stageGroup = (stage: string): string => isMotionStage(stage) ? 'motion' : stage

/** Asset history only. The last five finishes need not be in submission order. */
export function usualTime(history: RunView[], task: Task, stageId: string): string | null {
  const times = history.filter((r) => r.state === 'done' && aiRun(r) && r.task.kind === task &&
    stageGroup(r.target.stageId) === stageGroup(stageId) && r.startedAt && r.endedAt)
    .map((r) => ({ end: Date.parse(r.endedAt!), duration: Date.parse(r.endedAt!) - Date.parse(r.startedAt!) }))
    .filter(({ duration }) => duration > 0)
    .sort((a, b) => b.end - a.end).slice(0, RUN_HISTORY_SIZE)
    .map(({ duration }) => duration).sort((a, b) => a - b)
  if (!times.length) return null
  const mid = Math.floor(times.length / 2)
  const ms = times.length % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2
  return ms < 60000 ? `보통 ${Math.max(1, Math.round(ms / 1000))}초` : `보통 ${Math.round(ms / 60000)}분`
}

function action(run: RunView): string {
  if (run.stopping) return '멈추는 중'
  if (run.state === 'queued') return '대기 중'
  const reconnect = reconnectingWords(run)
  if (reconnect) return reconnect
  switch (run.task.kind) {
    case 'check': case 'poseNote': return '검토 중'
    case 'motionPlan': return '계획 중'
    case 'blocks': return '관절·부위 맞추는 중'
    default: return run.target.stageId === MANNEQUIN_STAGE ? '모형 맞추는 중' : '그리는 중'
  }
}

export function waitText(run: RunView, now: number, label?: string): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(run.startedAt ?? run.queuedAt)) / 1000))
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  const prefix = label === undefined ? 'AI ' : `↻ ${label && !action(run).startsWith(label) ? label + ' ' : ''}`
  return `${prefix}${action(run)} · ${time}`
}
