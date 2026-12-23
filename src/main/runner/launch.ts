// How each CLI runs (never through a shell). The run reaches the app's AI tool server (MCP over
// HTTP on 127.0.0.1) with its one-time key. A design run can also save PNGs inside its run folder.
import { execFile } from 'node:child_process'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { runEffort, type RunChoice, type RunTool } from '../../shared/runs'
import { PIXELIZATION_MODELS } from '../../shared/styles'
import { PIXELIZATION_TOOLS } from '../../core/ai/keys'
import { commandForms } from './activity'
import { agyArgs, agyBrain, collectAgyPictures } from './agy'

export const MCP_NAME = 'aixel'
/** Codex reads the key from this variable (bearer_token_env_var), so the key is not on the command line. */
const KEY_ENV = 'AIXEL_RUN_KEY'

export interface LaunchSpec {
  prompt: string
  /** The run's working folder (inside the run folder). */
  cwd: string
  mcpUrl: string
  token: string
  design: boolean
  draws?: number
  methodRun?: boolean
  /** Folders the CLI may write files in (01 design pictures). Empty: no file writes at all. */
  write: string[]
  /** Shell commands (argv) a Claude run may run, each exactly as given (01: the picture script). */
  commands: string[][]
  standalone?: boolean
  /** M28 몸 그림: Codex draws side-view sketches and writes their structure (no aixel tools). */
  sketch?: boolean
  /** M33c 값 후보: Codex writes effect value files from the request (no pictures, no aixel tools). */
  values?: boolean
  blocks?: boolean
  imagesOnly?: boolean
  reviewTimeoutSeconds?: number
  pixelization?: { timeoutSeconds: number }
  disabledMcpServers?: string[]
  images?: string[]
  /** A mixed text and image user turn, with MCP available. */
  attachImages?: boolean
  /** W55b: the run reads only its prompt and answers in words (a JSON object): no pictures, files, tools or shell. */
  textOnly?: boolean
  /** W166: the AI draws with code it writes in its run folder and looks at it with the one command allowed. */
  direct?: boolean
  /** The conversation this prompt goes on in. */
  resume?: string
  choice: RunChoice
}

export interface Looking {
  images: string[]
  opened: Set<string>
  /** Read errors by path, cleared when a later Read opens the file. */
  failed: Map<string, string>
}

export interface ToolState {
  looking: Looking | null
  /** agy keeps pictures in its own conversation folders until the runner copies them. */
  agy?: { sessions: Set<string>; since: number; count: number; exact: boolean; brain: string }
}

interface ToolSpec {
  args(spec: LaunchSpec): string[]
  prepare(spec: LaunchSpec, env: NodeJS.ProcessEnv, state: ToolState): string | null | void
  stopOnStderr?: { pattern: RegExp; detail: string; activity: string }
  unopened?(looking: Looking): string | null
  collectOutput?(state: ToolState, cwd: string): Promise<number | null>
}

const HEADLESS_HEAD = 'aixel 앱이 비대화형으로 띄운 실행입니다. 질문할 사람이 없으니 막히면 이유를 남기고 끝냅니다. '
const HEADLESS_TAIL = ' 판 확정은 사람이 앱에서 합니다.'
/** Told to runs that work through the aixel MCP. */
export const HEADLESS_PROMPT = `${HEADLESS_HEAD}그림은 aixel MCP 도구로만 읽고 고칩니다. 셸 명령은 없습니다.${HEADLESS_TAIL}`
const CODEX_SKETCH_PROMPT = `${HEADLESS_HEAD}몸 틀 그림 실행입니다. 내장 이미지 생성 도구 image_gen으로 옆모습 마네킹 그림을 그리고, 그림마다 구조 글(JSON)을 씁니다. 파일 보기 도구로 PNG를 열고, 셸로 생성한 그림을 실행 폴더에 복사할 수 있습니다. 실행 폴더 밖에는 쓰지 않습니다. 몸 틀 확정은 사람이 앱에서 합니다.`
const CODEX_VALUES_PROMPT = `${HEADLESS_HEAD}값 이펙트 후보 실행입니다. 그림을 그리지 않고 이펙트 값 파일(JSON)만 씁니다. 실행 폴더 밖에는 쓰지 않습니다. 후보를 쓸지는 사람이 앱에서 고릅니다.`
const CODEX_DESIGN_PROMPT = `${HEADLESS_HEAD}디자인 실행입니다. 내장 이미지 생성 도구 image_gen으로 시안을 그립니다. 파일 보기 도구로 PNG를 열고, 셸로 생성한 그림을 실행 폴더에 복사할 수 있습니다.${HEADLESS_TAIL}`
/** A picture-only review that could not see its pictures starts its answer with this; the runner fails the run. */
export const UNSEEN_MARK = '그림을 볼 수 없음'
const UNSEEN_RULE = `그림을 하나라도 볼 수 없으면 다른 말 없이 「${UNSEEN_MARK}: 까닭」 한 줄만 답합니다.`
/** W55b: a words-only run (AI 초안). */
const TEXT_PROMPT = `${HEADLESS_HEAD}지시만 읽고 글로 답합니다. 그림을 그리거나 파일을 읽고 쓰지 않으며 도구와 셸을 쓰지 않습니다. 결과를 쓸지는 사람이 앱에서 정합니다.`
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

/** W166 */
const DIRECT_PROMPT = `${HEADLESS_HEAD}실행 폴더 안에 그림을 그리는 코드를 쓰고, 지시에 적힌 명령으로 실행해 봅니다. 그 밖의 명령은 쓰지 않고 실행 폴더 밖에는 쓰지 않습니다.${HEADLESS_TAIL}`

/** Claude's Bash tool stops a command after 2 minutes by default; the picture script draws for several minutes. */
const COMMAND_TIMEOUT_MS = 20 * 60 * 1000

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
const commandRules = (argv: string[]): string[] => commandForms(argv).map((cmd) => `Bash(${cmd})`)

export function claudeImageTurn(prompt: string, images: Buffer[]): string {
  const content = [
    { type: 'text', text: prompt },
    ...images.map((image) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: image.toString('base64') } }))
  ]
  return JSON.stringify({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }) + '\n'
}

/**
 * Headless Claude Code: `dontAsk` refuses every call no rule allows. The rules allow reading, the aixel tools,
 * and writing inside `write`. `--strict-mcp-config` keeps the user's other MCP servers out.
 */
export function claudeArgs(spec: LaunchSpec): string[] {
  const { model } = spec.choice
  const effort = runEffort(spec.choice)
  const readsPictures = spec.imagesOnly || spec.pixelization
  const mcp = { mcpServers: spec.standalone ? {} : { [MCP_NAME]: { type: 'http', url: spec.mcpUrl, headers: { Authorization: `Bearer ${spec.token}` } } } }
  return [
    '-p',
    ...(spec.resume ? ['--resume', spec.resume] : []),
    ...(spec.attachImages ? ['--input-format', 'stream-json'] : [readsPictures ? claudeImagePrompt(spec.prompt, spec.images ?? []) : spec.prompt]),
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
    spec.blocks ? 'Read로 작업 폴더의 그림과 JSON을 읽고 Write 또는 Edit로 result.json만 작성합니다. 셸과 MCP는 쓰지 않습니다.'
      : spec.textOnly ? TEXT_PROMPT
      : spec.pixelization ? `${HEADLESS_HEAD}지시 끝에 적은 시안 파일을 Read로 연 뒤 aixel MCP로 초안을 고칩니다. ${UNSEEN_RULE}`
         : spec.imagesOnly ? CLAUDE_IMAGE_PROMPT : spec.direct ? DIRECT_PROMPT : spec.commands.length > 0 ? COMMAND_PROMPT : HEADLESS_PROMPT,
    // Before --allowedTools, which takes every following word as another rule.
    ...spec.write.flatMap((dir) => ['--add-dir', dir]),
    ...(spec.textOnly ? ['--setting-sources', '', '--tools', ''] : readsPictures ? ['--setting-sources', '', '--tools', 'Read']
      : spec.direct ? ['--setting-sources', '', '--tools', 'Read,Write,Edit,Bash'] : []),
    ...(spec.textOnly ? [] : ['--allowedTools']),
    ...(spec.textOnly ? [] : readsPictures ? (spec.images ?? []).map((file) => `Read(/${escapeRule(file)})`) : ['Read', 'Glob']),
    ...(spec.standalone ? [] : [`mcp__${MCP_NAME}`]),
    ...spec.write.flatMap((dir) => [`Write(/${escapeRule(dir)}/**)`, `Edit(/${escapeRule(dir)}/**)`]),
    ...spec.commands.flatMap(commandRules)
  ]
}

const toml = (value: string): string => JSON.stringify(value)

const CODEX_NO_EXTERNAL_TOOLS = ['plugins', 'apps', 'hooks', 'skill_mcp_dependency_install']
  .flatMap((feature) => ['--disable', feature])
const mcpList = z.array(z.object({ name: z.string().regex(/^[a-zA-Z0-9_-]+$/) }))

export async function codexReviewServers(path: string, cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<string[]> {
  try {
    // Codex merges tables, so mcp_servers={} leaves configured servers in place.
    const { stdout } = await promisify(execFile)(path, ['mcp', 'list', '--json', ...CODEX_NO_EXTERNAL_TOOLS], {
      cwd, env, signal, timeout: 5000
    })
    return mcpList.parse(JSON.parse(stdout)).map(({ name }) => name)
  } catch {
    signal.throwIfAborted()
    throw new Error('그림 검토에서 끌 Codex MCP 서버 목록을 읽을 수 없습니다.')
  }
}

/**
 * `codex exec --json`: read-only sandbox, or workspace-write limited to the run folder when the run writes
 * pictures. The aixel server is approved up front: with `approval_policy = "never"` codex refuses a call that
 * would ask.
 */
export function codexArgs(spec: LaunchSpec): string[] {
  const ignoresConfig = spec.standalone && !spec.imagesOnly
  // Without the user's config codex picks the first model of its own list, not the one the user set.
  const model = spec.choice.model ?? (ignoresConfig ? PIXELIZATION_MODELS.codex : null)
  const effort = runEffort(spec.choice)
  return [
    'exec',
    ...(spec.resume ? ['resume'] : []),
    '--json',
    '--skip-git-repo-check',
    '-c', `developer_instructions=${toml('이 실행에는 개인 규칙과 개인 스킬을 적용하지 않습니다.')}`,
    ...(spec.design ? ['--enable', 'image_generation'] : []),
    ...(model ? ['-m', model] : []),
    ...(effort ? ['-c', `model_reasoning_effort=${toml(effort)}`] : []),
    ...(spec.imagesOnly || spec.pixelization ? [
      ...CODEX_NO_EXTERNAL_TOOLS,
      '-c', 'approval_policy="never"',
      ...(spec.disabledMcpServers ?? []).filter((server) => !spec.pixelization || server !== MCP_NAME)
        .flatMap((server) => ['-c', `mcp_servers.${server}.enabled=false`])
    ] : []),
    ...(ignoresConfig ? ['--ignore-user-config'] : spec.standalone ? [] : [
      '-c', `mcp_servers.${MCP_NAME}.url=${toml(spec.mcpUrl)}`,
      '-c', `mcp_servers.${MCP_NAME}.bearer_token_env_var=${toml(KEY_ENV)}`,
      '-c', `mcp_servers.${MCP_NAME}.default_tools_approval_mode="approve"`
    ]),
    ...(spec.pixelization ? [
      '-c', `mcp_servers.${MCP_NAME}.enabled=true`,
      '-c', `mcp_servers.${MCP_NAME}.enabled_tools=${JSON.stringify(PIXELIZATION_TOOLS)}`
    ] : []),
    ...(spec.direct ? [
      ...CODEX_NO_EXTERNAL_TOOLS, '--disable', 'image_generation', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
      // Only the run folder: `prepare` puts TMPDIR in it.
      '-c', 'sandbox_workspace_write.network_access=false', '-c', 'sandbox_workspace_write.exclude_slash_tmp=true'
    ] : []),
    ...(spec.imagesOnly || spec.textOnly || spec.pixelization ? ['--disable', 'shell_tool', '--disable', 'image_generation', '-c', 'web_search="disabled"'] : []),
    ...(spec.imagesOnly || spec.pixelization ? ['--disable', 'unified_exec'] : []),
    // `exec resume` takes neither -s nor -C: the sandbox is a setting there, and the run folder the process's own.
    ...(spec.resume ? ['-c', 'sandbox_mode="workspace-write"'] : [
      '-s',
      spec.write.length > 0 ? 'workspace-write' : 'read-only',
      '-C',
      spec.cwd,
      ...spec.write.filter((d) => d !== spec.cwd).flatMap((dir) => ['--add-dir', dir])
    ]),
    ...(spec.images ?? []).flatMap((path) => ['-i', path]),
    // `-i` takes every following word up to the next flag, the prompt too, unless `--` ends the pictures.
    '--',
    ...(spec.resume ? [spec.resume] : []),
    `${spec.textOnly ? TEXT_PROMPT : spec.imagesOnly ? IMAGE_PROMPT : spec.direct ? DIRECT_PROMPT : spec.sketch ? CODEX_SKETCH_PROMPT : spec.blocks ? HEADLESS_HEAD + '덩어리 나누기 실행입니다. 실행 폴더 안의 그림과 자료를 읽고 result.json만 씁니다.' : spec.values ? CODEX_VALUES_PROMPT : spec.standalone || (spec.design && spec.methodRun) ? DRAW_PROMPT : spec.design ? CODEX_DESIGN_PROMPT : HEADLESS_PROMPT}\n\n${spec.prompt}`
  ]
}

export const TOOL_SPECS: Record<RunTool, ToolSpec> = {
  claude: {
    args: claudeArgs,
    prepare(spec, env) {
      if (spec.commands.length > 0) {
        env.BASH_DEFAULT_TIMEOUT_MS = String(COMMAND_TIMEOUT_MS)
        env.BASH_MAX_TIMEOUT_MS = String(COMMAND_TIMEOUT_MS)
      }
      if (spec.commands.some(([exe]) => exe && basename(exe) === 'gen.sh')) {
        // Claude calls the allowlisted script as written. Pass the depth to the Codex it starts.
        env.AIXEL_DRAW_EFFORT = runEffort(spec.choice) ?? undefined
      }
      return claudeRuleProblem(spec)
    },
    unopened({ images, opened }) {
      const missed = images.filter((file) => !opened.has(file))
      return missed.length > 0 ? `열지 않은 그림 ${missed.length}장: ${missed.map((file) => basename(file)).join(', ')}` : null
    }
  },
  codex: {
    args: codexArgs,
    prepare(spec, env) {
      if (spec.direct) env.TMPDIR = spec.cwd
      if (spec.standalone && spec.imagesOnly) delete env[KEY_ENV]
      else if (spec.token) env[KEY_ENV] = spec.token
    }
  },
  agy: {
    args: (spec) => agyArgs(spec, UNSEEN_RULE),
    prepare({ draws, design }, env, state) {
      if (!draws) return 'agy는 그림을 새로 그리는 요청에만 쓸 수 있습니다. 이 요청은 도구로 칸을 고치거나 그림을 검토하니 Codex나 Claude를 골라 주세요.'
      state.agy = { sessions: new Set(), since: Date.now(), count: draws, exact: !design, brain: agyBrain(env) }
    },
    // Without a login agy waits for a browser login no one can do here.
    stopOnStderr: {
      pattern: /^Authentication required/i,
      detail: 'agy 로그인이 필요합니다 (Authentication required).',
      activity: 'agy 로그인이 필요해 멈춥니다.'
    },
    async collectOutput({ agy }, cwd) {
      if (!agy) return null
      return collectAgyPictures(agy.brain, agy.sessions, agy.since, join(cwd, 'out'), agy.count, agy.exact)
    }
  }
}
