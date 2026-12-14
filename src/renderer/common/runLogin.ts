import { runNeedsLogin, RUN_TOOL_LABELS, type RunView } from '../../shared/runs'

/** The words of the M11d-1 login help, shared by the motion screen and the 할 일 list. */
export function runAccountText(run: RunView): string {
  if (run.worker.type !== 'cli') return ''
  const { tool, account } = run.worker.choice
  return `${RUN_TOOL_LABELS[tool]} · ${account ? `계정 ${account}` : '기본 계정'}에서 실행했습니다.`
}

export function runLoginText(run: RunView): string {
  if (!runNeedsLogin(run) || run.worker.type !== 'cli') return ''
  const { tool, account } = run.worker.choice
  return `${RUN_TOOL_LABELS[tool]} ${account ? `계정 ${account}` : '기본 계정'}에 다시 로그인해야 합니다.`
}

export function runLoginDetails(run: RunView): string {
  if (!runNeedsLogin(run) || run.worker.type !== 'cli') return ''
  const { tool } = run.worker.choice
  const override = run.accountOverride
  const variable = tool === 'claude' ? 'CLAUDE_CONFIG_DIR' : tool === 'codex' ? 'CODEX_HOME' : null
  const setup = override && variable ? `${variable}을 다음 폴더로 지정한 뒤 ` : ''
  const login = {
    agy: 'agy를 열고 로그인하세요.',
    claude: 'claude를 열어 /login을 실행하세요.',
    codex: 'codex login을 실행하세요.'
  }[tool]
  return `터미널에서 ${setup}${login}${setup ? `\n${override}` : ''}`
}
