// The argument lists a run spawns (never through a shell). The run reaches the app's AI tool server (MCP over
// HTTP on 127.0.0.1) with its one-time key; it gets no shell and writes files only inside its run folder.
import type { RunChoice } from '../../shared/runs'

export const MCP_NAME = 'aixel'
/** Codex reads the key from this variable (bearer_token_env_var), so the key is not on the command line. */
export const KEY_ENV = 'AIXEL_RUN_KEY'

export interface LaunchSpec {
  prompt: string
  /** The run's working folder (inside the run folder). */
  cwd: string
  mcpUrl: string
  token: string
  /** Folders the CLI may write files in (01 design pictures). Empty: no file writes at all. */
  write: string[]
  choice: RunChoice
}

/** Told to every run on top of the stage guide. */
export const HEADLESS_PROMPT =
  'aixel 앱이 비대화형으로 띄운 실행입니다. 질문할 사람이 없으니 막히면 이유를 남기고 끝냅니다. ' +
  '그림은 aixel MCP 도구로만 읽고 고칩니다. 셸 명령은 없습니다. 판 확정은 사람이 앱에서 합니다.'

const RULE_UNSAFE = /[?\\\u0000-\u001f]/
const escapeRule = (dir: string): string => dir.replace(/[*?[\]\\]/g, '\\$&')

/** Why a headless Claude Code cannot be limited to these folders; null when it can. */
export function claudeRuleProblem(spec: LaunchSpec): string | null {
  const dir = spec.write.find((d) => RULE_UNSAFE.test(d))
  return dir === undefined ? null : `폴더 경로에 Claude Code 권한 규칙으로 정확히 지정할 수 없는 글자가 있습니다: ${dir}`
}

/**
 * Headless Claude Code: `dontAsk` refuses every call no rule allows. The rules allow reading, the aixel tools,
 * and writing inside `write`. `--strict-mcp-config` keeps the user's other MCP servers out.
 */
export function claudeArgs(spec: LaunchSpec): string[] {
  const { model, effort } = spec.choice
  const mcp = { mcpServers: { [MCP_NAME]: { type: 'http', url: spec.mcpUrl, headers: { Authorization: `Bearer ${spec.token}` } } } }
  return [
    '-p',
    spec.prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--effort', effort] : []),
    '--mcp-config',
    JSON.stringify(mcp),
    '--strict-mcp-config',
    '--permission-mode',
    'dontAsk',
    '--append-system-prompt',
    HEADLESS_PROMPT,
    // Before --allowedTools, which takes every following word as another rule.
    ...spec.write.flatMap((dir) => ['--add-dir', dir]),
    '--allowedTools',
    'Read',
    'Glob',
    `mcp__${MCP_NAME}`,
    ...spec.write.flatMap((dir) => [`Write(/${escapeRule(dir)}/**)`, `Edit(/${escapeRule(dir)}/**)`])
  ]
}

const toml = (value: string): string => JSON.stringify(value)

/**
 * `codex exec --json`: read-only sandbox, or workspace-write limited to the run folder when the run writes
 * pictures. The aixel server is approved up front: with `approval_policy = "never"` codex refuses a call that
 * would ask.
 */
export function codexArgs(spec: LaunchSpec): string[] {
  const { model, effort } = spec.choice
  return [
    'exec',
    '--json',
    '--skip-git-repo-check',
    ...(model ? ['-m', model] : []),
    ...(effort ? ['-c', `model_reasoning_effort=${toml(effort)}`] : []),
    '-c',
    `mcp_servers.${MCP_NAME}.url=${toml(spec.mcpUrl)}`,
    '-c',
    `mcp_servers.${MCP_NAME}.bearer_token_env_var=${toml(KEY_ENV)}`,
    '-c',
    `mcp_servers.${MCP_NAME}.default_tools_approval_mode="approve"`,
    '-s',
    spec.write.length > 0 ? 'workspace-write' : 'read-only',
    '-C',
    spec.cwd,
    ...spec.write.filter((d) => d !== spec.cwd).flatMap((dir) => ['--add-dir', dir]),
    `${HEADLESS_PROMPT}\n\n${spec.prompt}`
  ]
}

/** A model name as one CLI argument: empty is the program's default, else why it cannot be used. */
export function modelProblem(model: string | null): string | null {
  if (model === null) return null
  if (model.trim() === '' || /\s/.test(model)) return '모델 이름에는 띄어쓰기를 넣을 수 없습니다'
  if (model.startsWith('-')) return '모델 이름은 -로 시작할 수 없습니다'
  if (/\p{Cc}/u.test(model)) return '모델 이름에 보이지 않는 제어 문자가 있습니다'
  return null
}
