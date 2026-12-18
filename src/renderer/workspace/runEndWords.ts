import type { AnyRunView } from '../../shared/runs'

/** W89: 보던 작업 화면에서 AI 실행이 끝난 상태를 알리는 네 글자. WorkspaceFrame의 `state` 자리에 쓴다. */
export const RUN_END_WORDS = {
  waiting: '결과 받기 전',
  checkStopped: '검사에서 멈춤',
  failed: '실행 실패',
  canceled: '그만둠',
} as const

export type RunEnd = keyof typeof RUN_END_WORDS

export function runEndWords(end: RunEnd, run?: AnyRunView | null): string {
  const issue = end === 'failed' && run?.failure?.codexIssue ? run.failure.reason : null
  return issue ? `${RUN_END_WORDS[end]} · ${issue}` : RUN_END_WORDS[end]
}

export function reconnectingWords(run: AnyRunView | null | undefined): string | null {
  return run?.state === 'running' && !run.stopping && run.progress.reconnecting ? '다시 시도 중' : null
}

export function resolvedCodexFailure(run: AnyRunView, committedAt: string | undefined): boolean {
  return run.state === 'failed' && !!run.failure?.codexIssue && !!run.endedAt && !!committedAt && committedAt > run.endedAt
}
