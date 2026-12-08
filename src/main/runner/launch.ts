// The argument lists a run spawns (never through a shell). The run reaches the app's AI tool server (MCP over
// HTTP on 127.0.0.1) with its one-time key. A design run can also save PNGs inside its run folder.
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
  design: boolean
  methodRun?: boolean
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
/** Told to runs that work through the aixel MCP. */
export const HEADLESS_PROMPT = `${HEADLESS_HEAD}그림은 aixel MCP 도구로만 읽고 고칩니다. 셸 명령은 없습니다.${HEADLESS_TAIL}`
const CODEX_DESIGN_PROMPT = `${HEADLESS_HEAD}01 디자인 실행입니다. 내장 이미지 생성 도구 image_gen으로 시안을 그립니다. 파일 보기 도구로 PNG를 열고, 셸로 생성한 그림을 실행 폴더에 복사할 수 있습니다.${HEADLESS_TAIL}`
/** A picture-only review that could not see its pictures starts its answer with this; the runner fails the run. */
export const UNSEEN_MARK = '그림을 볼 수 없음'
const UNSEEN_RULE = `그림을 하나라도 볼 수 없으면 다른 말 없이 「${UNSEEN_MARK}: 까닭」 한 줄만 답합니다.`
/** Codex gets the pictures attached (-i). */
const IMAGE_PROMPT = `${HEADLESS_HEAD}첨부한 그림을 보고 답합니다. 다른 자료를 읽거나 고치지 않습니다. ${UNSEEN_RULE}`
/** Claude has no attachments in -p: it opens each listed file with Read. */
const CLAUDE_IMAGE_PROMPT = `${HEADLESS_HEAD}지시 끝에 적은 그림 파일을 Read 도구로 모두 열어 본 뒤 답합니다. 다른 자료를 읽거나 고치지 않습니다. ${UNSEEN_RULE}`

/** The prompt of a Claude picture-only review: the pictures' paths go last, one per line. */
export function claudeImagePrompt(prompt: string, images: string[]): string {
  return `${prompt}\n\n볼 그림 ${images.length}장(Read 도구로 하나씩 엽니다):\n${images.map((file) => `- ${file}`).join('\n')}`
}

/** The reason a picture-only review gives for not seeing its pictures, or null. */
export function unseenReason(answer: string | null): string | null {
  const text = (answer ?? '').trim().replace(/^```\w*\s*|\s*```$/g, '')
  if (!text.startsWith(UNSEEN_MARK)) return null
  return text.slice(UNSEEN_MARK.length).replace(/^\s*[:：]\s*/, '').trim() || '까닭을 적지 않았습니다'
}

/** Told instead to a run allowed its stage's one shell command. */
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
    spec.imagesOnly ? claudeImagePrompt(spec.prompt, spec.images ?? []) : spec.prompt,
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
    spec.imagesOnly ? CLAUDE_IMAGE_PROMPT : spec.commands.length > 0 ? COMMAND_PROMPT : HEADLESS_PROMPT,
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
    ...(spec.design ? ['--enable', 'image_generation'] : []),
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
    // `-i` takes every following word up to the next flag, the prompt too, unless `--` ends the pictures.
    '--',
    `${spec.imagesOnly ? IMAGE_PROMPT : spec.standalone || (spec.design && spec.methodRun) ? DRAW_PROMPT : spec.design ? CODEX_DESIGN_PROMPT : HEADLESS_PROMPT}\n\n${spec.prompt}`
  ]
}
