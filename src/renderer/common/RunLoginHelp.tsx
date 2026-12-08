import { useState } from 'react'
import { runNeedsLogin, RUN_TOOL_LABELS, type RunView } from '../../shared/runs'
import { useStageSettings } from './StageSettings'
import './runLoginHelp.css'

export function runAccountText(run: RunView): string {
  if (run.worker.type !== 'cli') return ''
  const { tool, account } = run.worker.choice
  const override = run.accountOverride
  const accountLabel = override && override !== account ? `${account ?? 'CLI 기본'} (${override})` : account ?? 'CLI 기본'
  return `${RUN_TOOL_LABELS[tool]} · 계정 ${accountLabel}에서 실행했습니다.`
}

export function runLoginText(run: RunView): string {
  if (!runNeedsLogin(run) || run.worker.type !== 'cli') return ''
  const { tool } = run.worker.choice
  const override = run.accountOverride
  const variable = tool === 'claude' ? 'CLAUDE_CONFIG_DIR' : tool === 'codex' ? 'CODEX_HOME' : null
  const setup = override && variable ? `${variable}을 이 폴더로 지정하고 ` : ''
  const login = {
    agy: 'agy를 열고 로그인하세요.',
    claude: 'claude를 열어 /login을 실행하세요.',
    codex: 'codex login을 실행하세요.'
  }[tool]
  return `${runAccountText(run)} 터미널에서 ${setup}${login}`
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
      <div className="run-login-actions">
        {compact ? <span className="hint">위 동작 상태의 안내에 따라 로그인하세요.</span>
          : <button type="button" className="btn btn-sm" onClick={() => setSettingsOpen(true)}>설정 열기</button>}
        <button type="button" className="btn btn-sm" disabled={sending} onClick={() => void retry()}>다시 하기</button>
        <span className="run-login-result" role="status" tabIndex={error ? 0 : undefined}>{error ?? (sending ? '요청을 다시 보내는 중입니다…' : '')}</span>
      </div>
    </div>
  )
}
