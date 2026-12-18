import type { RunCodexIssue } from '../../shared/runs'
import type { LineEvent } from './activity'

export interface CodexFailure {
  issue: RunCodexIssue
  message: string | null
}

export const CODEX_FAILURES: Record<RunCodexIssue, string> = {
  modelCapacity: '모델 용량 부족',
  rateLimited: '사용량 제한',
  reconnectTimeout: '재연결 시간 초과'
}

export function watchCodexReconnect(fail: (failure: CodexFailure) => void, ms = 60_000) {
  let timer: NodeJS.Timeout | undefined
  let waiting: CodexFailure | undefined

  const clear = (): void => {
    clearTimeout(timer)
    timer = undefined
    waiting = undefined
  }

  return {
    read(event: LineEvent): void {
      if (event.reconnecting) {
        if (event.codexLimit || !waiting || waiting.issue === 'reconnectTimeout') {
          waiting = { issue: event.codexLimit ?? 'reconnectTimeout', message: event.reconnecting }
        }
        timer ??= setTimeout(() => {
          if (waiting) fail(waiting)
        }, ms)
      } else if (event.codexLimit) {
        clear()
        fail({ issue: event.codexLimit, message: event.end?.message ?? event.error ?? null })
      } else if (event.resumed || event.end) {
        clear()
      }
    },
    pending: () => waiting,
    clear
  }
}
