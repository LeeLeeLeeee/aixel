import { useState } from 'react'
import type { RunView } from '../../shared/runs'
import { runLoginDetails, runLoginText } from './runLogin'
import { useStageSettings } from './StageSettings'
import './runLoginHelp.css'

export function RunLoginDetails({ run }: { run: RunView }): React.JSX.Element | null {
  const details = runLoginDetails(run)
  if (!details) return null
  return <details className="run-login-copy">
    <summary>자세히</summary>
    {details.split('\n').map((line) => <p className="run-login-copy" key={line}>{line}</p>)}
  </details>
}

export function RunLoginHelp({ run, compact = false, actionsOnly = false }: {
  run: RunView; compact?: boolean; actionsOnly?: boolean
}): React.JSX.Element | null {
  const { setSettingsOpen } = useStageSettings()
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const login = runLoginText(run)
  if (!login && !(actionsOnly && run.worker.type === 'cli' && run.state === 'failed')) return null
  const retry = async (): Promise<void> => {
    setSending(true)
    setError(null)
    try {
      const answer = await window.aixelRuns.retryRun(run.runId)
      if (!answer.ok) setError(answer.error)
    } catch {
      setError('요청을 다시 보내지 못했습니다.')
    } finally {
      setSending(false)
    }
  }
  return (
    <div className="run-login">
      {compact || actionsOnly ? null : (
        <p className="run-login-copy" tabIndex={0} aria-label="로그인 안내">
          {login}
        </p>
      )}
      {compact ? null : <RunLoginDetails run={run} />}
      <div className="run-login-actions">
        {compact ? <span className="hint">위 동작 상태의 안내에 따라 로그인하세요.</span>
          : <button type="button" className="btn btn-sm" onClick={() => setSettingsOpen(true)}>설정 열기</button>}
        <button type="button" className="btn btn-sm" disabled={sending} onClick={() => void retry()}>{login ? '다시 하기' : '같은 요청 다시 보내기'}</button>
        <span className="run-login-result" role="status" tabIndex={error ? 0 : undefined}>{error ?? (sending ? '요청을 다시 보내는 중입니다…' : '')}</span>
      </div>
    </div>
  )
}
