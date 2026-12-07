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
  /** Shell commands (argv) a Claude run may run, each exactly as given (01: the picture script). */
  commands: string[][]
  standalone?: boolean
  imagesOnly?: boolean
  images?: string[]
  choice: RunChoice
}

const HEADLESS_HEAD = 'aixel 앱이 비대화형으로 띄운 실행입니다. 질문할 사람이 없으니 막히면 이유를 남기고 끝냅니다. '
const HEADLESS_TAIL = ' 판 확정은 사람이 앱에서 합니다.'
/** Told to every run on top of the stage guide. */
export const HEADLESS_PROMPT = `${HEADLESS_HEAD}그림은 aixel MCP 도구로만 읽고 고칩니다. 셸 명령은 없습니다.${HEADLESS_TAIL}`
/** Told instead to a run allowed its stage's one shell command. */
const IMAGE_PROMPT = `${HEADLESS_HEAD}첨부한 그림을 보고 답합니다. 다른 자료를 읽거나 고치지 않습니다.`
const DRAW_PROMPT = `${HEADLESS_HEAD}첨부한 참조로 그림을 생성해 실행 폴더에 저장합니다.${HEADLESS_TAIL}`
const COMMAND_PROMPT = `${HEADLESS_HEAD}셸 명령은 지시에 적힌 명령 하나만 그대로 실행됩니다. 다른 명령은 거절되며 우회하지 않습니다.${HEADLESS_TAIL}`

/** Claude's Bash tool stops a command after 2 minutes by default; the picture script draws for several minutes. */
export const COMMAND_TIMEOUT_MS = 20 * 60 * 1000

const RULE_UNSAFE = /[?\\\u0000-\u001f]/
const COMMAND_UNSAFE = /["()\\\u0000-\u001f]/
const escapeRule = (dir: string): string => dir.replace(/[*?[\]\\]/g, '\\$&')

/** Why a headless Claude Code cannot be limited to these folders and commands; null when it can. */
export function claudeRuleProblem(spec: LaunchSpec): string | null {
  const dir = [...spec.write, ...(spec.images ?? [])].find((d) => RULE_UNSAFE.test(d))
  if (dir !== undefined) return `폴더 경로에 Claude Code 권한 규칙으로 정확히 지정할 수 없는 글자가 있습니다: ${dir}`
  const word = spec.commands.flat().find((w) => COMMAND_UNSAFE.test(w) || w.includes('*'))
  return word === undefined ? null : `명령에 Claude Code 권한 규칙으로 정확히 지정할 수 없는 글자가 있습니다: ${word}`
}

/** One exact command as Bash rules: written plainly and with every word in double quotes (as a prompt shows it). */
const commandRules = (argv: string[]): string[] => [`Bash(${argv.join(' ')})`, `Bash(${argv.map((w) => (/^\d+$/.test(w) ? w : `"${w}"`)).join(' ')})`]

/**
 * Headless Claude Code: `dontAsk` refuses every call no rule allows. The rules allow reading, the aixel tools,
 * and writing inside `write`. `--strict-mcp-config` keeps the user's other MCP servers out.
 */
export function claudeArgs(spec: LaunchSpec): string[] {
  const { model, effort } = spec.choice
  const mcp = { mcpServers: spec.standalone ? {} : { [MCP_NAME]: { type: 'http', url: spec.mcpUrl, headers: { Authorization: `Bearer ${spec.token}` } } } }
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
    spec.imagesOnly ? IMAGE_PROMPT : spec.commands.length > 0 ? COMMAND_PROMPT : HEADLESS_PROMPT,
    // Before --allowedTools, which takes every following word as another rule.
    ...spec.write.flatMap((dir) => ['--add-dir', dir]),
    ...(spec.imagesOnly ? ['--setting-sources', '', '--tools', 'Read'] : []),
    '--allowedTools',
    ...(spec.imagesOnly ? (spec.images ?? []).map((file) => `Read(/${escapeRule(file)})`) : ['Read', 'Glob']),
    ...(spec.standalone ? [] : [`mcp__${MCP_NAME}`]),
    ...spec.write.flatMap((dir) => [`Write(/${escapeRule(dir)}/**)`, `Edit(/${escapeRule(dir)}/**)`]),
    ...spec.commands.flatMap(commandRules)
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
    ...(spec.standalone ? ['--ignore-user-config'] : [
      '-c', `mcp_servers.${MCP_NAME}.url=${toml(spec.mcpUrl)}`,
      '-c', `mcp_servers.${MCP_NAME}.bearer_token_env_var=${toml(KEY_ENV)}`,
      '-c', `mcp_servers.${MCP_NAME}.default_tools_approval_mode="approve"`
    ]),
    ...(spec.imagesOnly ? ['--disable', 'shell_tool', '--disable', 'image_generation', '-c', 'web_search="disabled"'] : []),
    '-s',
    spec.write.length > 0 ? 'workspace-write' : 'read-only',
    '-C',
    spec.cwd,
    ...spec.write.filter((d) => d !== spec.cwd).flatMap((dir) => ['--add-dir', dir]),
    ...(spec.images ?? []).flatMap((path) => ['-i', path]),
    `${spec.imagesOnly ? IMAGE_PROMPT : spec.standalone ? DRAW_PROMPT : HEADLESS_PROMPT}\n\n${spec.prompt}`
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
