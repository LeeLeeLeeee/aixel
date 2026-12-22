import { runNeedsLogin, RUN_TOOL_LABELS, type RunView } from '../../shared/runs'

function accountText(account: string | null): string {
  if (!account) return '기본 계정'
  const name = account.split(/[/\\]/).filter(Boolean).at(-1)
  return name ? `계정 ${name}` : '지정 계정'
}

/** The AI that stopped the run: the run's own, or the one that worked on its sheet. */
function stopped(run: RunView) {
  if (run.failure?.ai) return run.failure.ai
  return run.worker.type === 'cli' ? { ...run.worker.choice, accountOverride: run.accountOverride } : null
}

/** The words of the M11d-1 login help, shared by the motion screen and the 할 일 list. */
export function runAccountText(run: RunView): string {
  const ai = stopped(run)
  if (!ai) return ''
  return `${RUN_TOOL_LABELS[ai.tool]} · ${accountText(ai.account)}에서 실행했습니다.`
}

export function runLoginText(run: RunView): string {
  const ai = stopped(run)
  if (!runNeedsLogin(run) || !ai) return ''
  return `${RUN_TOOL_LABELS[ai.tool]} · ${accountText(ai.account)} · 다시 로그인 필요`
}

export function runLoginDetails(run: RunView): string {
  const ai = stopped(run)
  if (!runNeedsLogin(run) || !ai) return ''
  const { tool, account } = ai
  const override = ai.accountOverride ?? (account && /^(?:[a-z]:)?[/\\]/i.test(account) ? account : null)
  const variable = tool === 'claude' ? 'CLAUDE_CONFIG_DIR' : tool === 'codex' ? 'CODEX_HOME' : null
  const setup = override && variable ? `${variable}을 다음 폴더로 지정한 뒤 ` : ''
  const login = {
    agy: 'agy를 열고 로그인하세요.',
    claude: 'claude를 열어 /login을 실행하세요.',
    codex: 'codex login을 실행하세요.'
  }[tool]
  return `터미널에서 ${setup}${login}${setup ? `\n${override}` : ''}`
}
