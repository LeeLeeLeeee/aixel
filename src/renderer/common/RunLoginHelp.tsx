import { useState } from 'react'
import { runNeedsLogin, RUN_TOOL_LABELS, type RunView } from '../../shared/runs'
import { useStageSettings } from './StageSettings'
import './runLoginHelp.css'

export function RunLoginHelp({ run }: { run: RunView }): React.JSX.Element | null {
  const { setSettingsOpen } = useStageSettings()
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!runNeedsLogin(run) || run.worker.type !== 'cli') return null
  const { tool, account } = run.worker.choice
  const variable = tool === 'agy' ? null : tool === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'
  const home = run.accountHome ?? (account && (account.startsWith('/') ? account : `~/.${account}`))
  const accountLabel = home && home !== account ? `${account ?? 'CLI 기본'} (${home})` : account ?? 'CLI 기본'
  const setup = !variable ? '' : home
    ? `${variable}을 이 폴더로 지정하고 `
    : `${variable}이 실행 때와 같은지 확인하고 `
  const login = {
    agy: 'agy를 열고 로그인하세요.',
    claude: 'claude를 열어 /login을 실행하세요.',
    codex: 'codex login을 실행하세요.'
  }[tool]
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
      <p className="run-login-copy" tabIndex={0} aria-label="로그인 안내">
        {RUN_TOOL_LABELS[tool]} · 계정 {accountLabel}에서 실행했습니다. 터미널에서 {setup}{login}
      </p>
      <div className="run-login-actions">
        <button type="button" className="btn btn-sm" onClick={() => setSettingsOpen(true)}>설정 열기</button>
        <button type="button" className="btn btn-sm" disabled={sending} onClick={() => void retry()}>다시 하기</button>
        <span className="run-login-result" role="status" tabIndex={error ? 0 : undefined}>{error ?? (sending ? '요청을 다시 보내는 중입니다…' : '')}</span>
      </div>
    </div>
  )
}
