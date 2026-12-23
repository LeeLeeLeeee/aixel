// Turns Claude Code (`--output-format stream-json`), Codex (`exec --json`) and agy (`--output-format stream-json`)
// output lines into short Korean activity lines, refusals and the run's own end. Ported from the earlier workbench runner without its
// make-step and partrig parts.

import type { RunCodexIssue } from '../../shared/runs'

type CodexLimit = Exclude<RunCodexIssue, 'reconnectTimeout'>

export interface LineEvent {
  generationStart?: string
  generationId?: string
  reconnecting?: string
  resumed?: true
  codexLimit?: CodexLimit
  /** One readable line for the screen and the log. */
  activity?: string
  /** A tool call the CLI refused for lack of permission. */
  denied?: string
  /** An error the CLI reported; the failure detail when nothing better ends the run. */
  error?: string
  /** The CLI's own end of the session, with its last report. */
  end?: { ok: boolean; message: string | null }
  /** A file Claude's Read tool opened without an error (picture-only reviews check every picture was seen). */
  opened?: string
  /** A file Claude's Read tool failed to open, with the tool's error: kept for the failure detail if never opened. */
  readFailed?: { path: string; error: string }
  /** Codex thread or agy conversation under which this run's pictures are kept. */
  session?: string
}

type Json = Record<string, unknown>

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): string => (typeof v === 'string' ? v : '')

export function oneLine(value: string, max = 160): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** Agent prose without Markdown marks: the app shows plain text. */
export function plainText(value: string): string {
  return value
    .replace(/^[ \t]*(?:>[ \t]?)+/gm, '')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replaceAll('**', '')
}

const AIXEL_TOOLS: Record<string, string> = {
  pixel_read: '그림 읽는 중',
  pixel_preview: '그림 보는 중',
  pixel_checks: '검사 보는 중',
  pixel_set_cells: '칸 고치는 중',
  pixel_replace_color: '색 바꾸는 중',
  pixel_fill: '칸 채우는 중',
  pixel_copy_region: '칸 옮기는 중',
  pixel_set_durations: '컷 시간 바꾸는 중',
  pixel_undo: '되돌리는 중',
  mannequin_read: '모형 읽는 중',
  mannequin_pose: '모형 자세 고치는 중',
  mannequin_set_body: '모형 체형 고치는 중',
  mannequin_preview: '모형 가이드 보는 중'
}

function toolActivity(name: string): string {
  const aixel = /^mcp__aixel__(\w+)$/.exec(name)?.[1] ?? /^aixel\.(\w+)$/.exec(name)?.[1]
  if (aixel) return AIXEL_TOOLS[aixel] ?? `도구 사용: ${aixel}`
  if (['Read', 'Glob', 'Grep'].includes(name)) return '자료 읽는 중'
  if (['Write', 'Edit', 'MultiEdit'].includes(name)) return '파일 쓰는 중'
  if (name === 'Bash') return '명령 실행 중'
  if (name === 'ToolSearch') return '도구 준비하는 중'
  return `도구 사용: ${name}`
}

function deniedTool(name: string, input: unknown): string {
  const detail = isObject(input) ? text(input.command) || text(input.file_path) : ''
  return detail ? `${name}: ${oneLine(detail, 120)}` : name
}

function codexLimit(message: string): CodexLimit | undefined {
  if (/\b(?:model (?:is )?at capacity|model[_ ]capacity(?:[_ ]exceeded)?|flex capacity unavailable|policy-restricted capacity is unavailable)\b/i.test(message)) return 'modelCapacity'
  if (/\b(?:rate[_ -]limit(?:ed|s|_exceeded)?|too many requests|(?:usage|quota) limit|insufficient_quota|status (?:code )?429|quota exceeded|your API (?:key|project|organization) has reached its spend limit)\b/i.test(message)) return 'rateLimited'
  return undefined
}

/**
 * A Codex picture call the server refused for a moment (분당 한도). Codex ends the call on stdout like a drawn one and says
 * 429 only on stderr. A limit waiting does not clear soon (주간 한도) is not one: 2분 is also what the request text allows.
 */
export function pictureRefusedBriefly(line: string): boolean {
  if (!/image generation failed: http 429\b/i.test(line) || /usage[_ ]limit|quota|per (?:day|week)/i.test(line)) return false
  const wait = /try again in (?:([\d.]+)d)?(?:([\d.]+)h)?(?:([\d.]+)m(?!s))?(?:([\d.]+)s)?/i.exec(line)
  const [days, hours, minutes, seconds] = (wait ?? []).slice(1).map((part) => Number(part ?? 0))
  return !wait || days * 86400 + hours * 3600 + minutes * 60 + seconds <= 120
}

export type StreamFormat = 'claude' | 'codex' | 'agy'

export const commandForms = (argv: string[]): string[] =>
  [argv.join(' '), argv.map((w) => (/^\d+$/.test(w) ? w : `"${w}"`)).join(' ')]

/** One reader per run (Claude refusals refer back to the tool call by id). */
export function createLineReader(format: StreamFormat, generationCommand?: string[]): (line: string) => LineEvent[] {
  const imageCommands = generationCommand ? commandForms(generationCommand) : []
  const tools = new Map<string, string>()
  const reads = new Map<string, string>()
  const denied = new Set<string>()
  const agyStarts = new Map<string, { id: string; child: string }>()
  let lastMessage: string | null = null

  const deny = (id: string, description: string): LineEvent[] => {
    if (denied.has(id)) return []
    denied.add(id)
    return [{ activity: `권한 없음: ${description}`, denied: description }]
  }

  const imageCalls = new Set<string>()
  const claude = (e: Json): LineEvent[] => {
    if (e.type === 'system' && e.subtype === 'init') return [{ activity: `시작했습니다${text(e.model) ? ` · ${text(e.model)}` : ''}`, ...(text(e.session_id) && { session: text(e.session_id) }) }]
    const content = isObject(e.message) && Array.isArray(e.message.content) ? e.message.content.filter(isObject) : []
    if (e.type === 'assistant') {
      return content.flatMap((block): LineEvent[] => {
        if (block.type === 'text' && text(block.text).trim()) return [{ activity: `AI: ${oneLine(plainText(text(block.text)))}` }]
        if (block.type !== 'tool_use') return []
        const name = text(block.name)
        if (name === 'Bash' && isObject(block.input) && imageCommands.includes(text(block.input.command).trim())) {
          imageCalls.add(text(block.id))
        }
        tools.set(text(block.id), deniedTool(name, block.input))
        if (name === 'Read' && isObject(block.input)) reads.set(text(block.id), text(block.input.file_path))
        return [{ activity: toolActivity(name), ...(imageCalls.has(text(block.id)) && { generationStart: text(block.id) }) }]
      })
    }
    if (e.type === 'user') {
      return content.flatMap((block): LineEvent[] => {
        if (block.type !== 'tool_result') return []
        const id = text(block.tool_use_id)
        if (block.is_error !== true) {
          if (id && imageCalls.has(id)) return [{ generationId: id }]
          const path = reads.get(id)
          return path ? [{ opened: path }] : []
        }
        const output = Array.isArray(block.content) ? block.content.filter(isObject).map((p) => text(p.text)).join('\n') : text(block.content)
        const description = tools.get(id) ?? '도구'
        const path = reads.get(id)
        const failed: LineEvent[] = path ? [{ readFailed: { path, error: oneLine(output) || `${description} 호출 실패` } }] : []
        if (/^Permission to use \S+ has been denied|haven't granted/.test(output)) return [...deny(id, description), ...failed]
        return [{ activity: `주의: ${oneLine(output) || `${description} 호출 실패`}` }, ...failed]
      })
    }
    if (e.type !== 'result') return []
    const refusals = (Array.isArray(e.permission_denials) ? e.permission_denials.filter(isObject) : []).flatMap((d) =>
      deny(text(d.tool_use_id), deniedTool(text(d.tool_name), d.tool_input))
    )
    const ok = e.subtype === 'success' && e.is_error !== true
    const message = plainText(text(e.result)).trim() || (e.subtype === 'error_max_turns' ? '최대 턴 수에 도달해 멈췄습니다.' : ok ? '' : '실행 중 오류로 멈췄습니다.')
    return [...refusals, { activity: `${ok ? '끝' : '실패'}: ${oneLine(message) || '완료'}`, end: { ok, message: message || null } }]
  }

  const codex = (e: Json): LineEvent[] => {
    if (e.type === 'thread.started') return [{ activity: '시작했습니다', ...(text(e.thread_id) && { session: text(e.thread_id) }) }]
    if (e.type === 'error') {
      const message = text(e.message)
      const limit = codexLimit(message)
      if (/^Reconnecting\.\.\.\s+(?:\d+\/\d+|waiting for network)\b/i.test(message.trim())) {
        return [{ activity: oneLine(message), reconnecting: message, codexLimit: limit }]
      }
      return [{ activity: `오류: ${oneLine(message)}`, error: message, codexLimit: limit }]
    }
    if (e.type === 'turn.failed') {
      const message = isObject(e.error) ? text(e.error.message) : ''
      return [{ activity: `실패: ${oneLine(message) || '작업이 실패했습니다.'}`, end: { ok: false, message: message || null }, codexLimit: codexLimit(message) }]
    }
    if (e.type === 'turn.completed') {
      const message = lastMessage === null ? null : plainText(lastMessage).trim()
      return [{ activity: `끝: ${message ? oneLine(message) : '완료'}`, end: { ok: true, message } }]
    }
    const item = isObject(e.item) ? e.item : null
    if (item === null) return []
    if (e.type === 'item.started' && item.type === 'tool_call' && item.tool === 'image_generation' && text(item.id)) {
      return [{ generationStart: text(item.id), resumed: true }]
    }
    if (e.type === 'item.started' && item.type === 'command_execution') return [{ resumed: true, activity: `명령 실행: ${oneLine(text(item.command))}` }]
    if (e.type === 'item.started' && item.type === 'file_change') return [{ resumed: true, activity: '파일 쓰는 중' }]
    if (e.type === 'item.started' && item.type === 'mcp_tool_call') return [{ resumed: true, activity: toolActivity(`${text(item.server)}.${text(item.tool)}`) }]
    if ((e.type === 'item.updated' || e.type === 'item.completed') && item.type === 'reasoning') return [{ resumed: true }]
    if (e.type !== 'item.completed') return []
    if (item.type === 'tool_call' && item.tool === 'image_generation' && text(item.id) &&
        !item.error && (item.status === undefined || item.status === 'completed')) return [{ generationId: text(item.id), resumed: true }]
    if (item.type === 'agent_message' && text(item.text).trim()) {
      lastMessage = text(item.text).trim()
      return [{ resumed: true, activity: `AI: ${oneLine(plainText(lastMessage))}` }]
    }
    if (item.type === 'mcp_tool_call') {
      const result = isObject(item.result) ? item.result : null
      const content = Array.isArray(result?.content) ? result.content.filter(isObject).map((p) => text(p.text)).join('\n') : ''
      const failed = item.status === 'failed' || result?.isError === true
      if (!failed) return [{ resumed: true }]
      const message = isObject(item.error) ? text(item.error.message) : text(item.error)
      if (/\brequires approval\b/i.test(message || content)) return [{ resumed: true }, ...deny(text(item.id), `${text(item.server)}.${text(item.tool)}`)]
      return [{ resumed: true, activity: `주의: ${oneLine(message || content) || '도구 호출 실패'}` }]
    }
    if (item.type === 'command_execution') {
      if (typeof item.exit_code === 'number' && item.exit_code !== 0) {
        return [{ resumed: true, activity: `명령 실패(${item.exit_code}): ${oneLine(text(item.command))}` }]
      }
      return [{ resumed: true }]
    }
    if (item.type === 'file_change') return [{ resumed: true, activity: item.status === 'failed' ? '파일 변경 실패' : '파일 변경 마침' }]
    return []
  }

  // agy 1.5.25: init, then step_update per step (tool ACTIVE/DONE/ERROR, subagents), then one result.
  const agy = (e: Json): LineEvent[] => {
    if (e.event === 'init') {
      const model = isObject(e.init) ? text(e.init.model) : ''
      return [{ activity: `시작했습니다${model ? ` · ${model}` : ''}`, session: text(e.conversation_id) }]
    }
    if (e.event === 'result' && isObject(e.result)) {
      const result = e.result
      const ok = result.status === 'SUCCESS'
      const message = plainText(text(result.response)).trim() || text(result.error).trim() || (ok ? '' : 'agy 실행이 실패했습니다.')
      const denied = (Array.isArray(result.denied_actions) ? result.denied_actions.filter(isObject) : [])
        .map((d) => text(d.display_name) || text(d.action) || '도구')
      return [
        ...[...new Set(denied)].map((name) => ({ denied: name })),
        { activity: `${ok ? '끝' : '실패'}: ${oneLine(message) || '완료'}`, end: { ok, message: message || null } }
      ]
    }
    const step = e.event === 'step_update' && isObject(e.step_update) ? e.step_update : null
    if (!step) return []
    const subagents = isObject(step.subagent_info) && Array.isArray(step.subagent_info.subagents) ? step.subagent_info.subagents.filter(isObject) : []
    const sessions: LineEvent[] = [text(step.conversation_id), ...subagents.map((agent) => text(agent.conversation_id))]
      .filter(Boolean).map((session) => ({ session }))
    if (step.step_type === 'subagent' && step.state === 'ACTIVE') {
      const images = subagents.filter((agent) => agent.type_name === 'image-generator')
      const starts = images.map((agent, i) => {
        const child = text(agent.conversation_id)
        const slot = typeof step.step_index === 'number' ? `${text(step.conversation_id)}:${step.step_index}:${i}` : ''
        // A repeated ACTIVE may add a step number or a child ID. A different known child is a new drawing.
        const prior = agyStarts.get(slot)
        const same = !child || !prior?.child || prior.child === child
        const start = agyStarts.get(child) ?? (same ? prior : undefined) ?? { id: child || slot, child }
        if (child) {
          start.child = child
          agyStarts.set(child, start)
        }
        if (slot) agyStarts.set(slot, start)
        return start.id
      })
      return [...sessions, ...starts.filter(Boolean).map((generationStart) => ({ generationStart })),
        { activity: images.length ? '그림 그리는 중' : '하위 에이전트 부르는 중' }]
    }
    if (step.step_type !== 'tool') return sessions
    const tool = text(step.tool_name) || '도구'
    const params = isObject(step.tool_info) && isObject(step.tool_info.parameters) ? step.tool_info.parameters : {}
    if (step.state === 'ACTIVE') {
      const command = text(params.CommandLine)
      if (command) return [...sessions, { activity: `명령 실행: ${oneLine(command)}` }]
      return [...sessions, { activity: ['read_file', 'view_file', 'list_dir', 'find_by_name', 'grep_search'].includes(tool) ? '자료 읽는 중' : `도구 사용: ${tool}` }]
    }
    if (step.state !== 'ERROR') return sessions
    const error = isObject(step.tool_info) && isObject(step.tool_info.error) ? text(step.tool_info.error.message) : ''
    return [...sessions, { activity: `주의: ${oneLine(error) || `${tool} 호출 실패`}` }]
  }

  return (line) => {
    let event: unknown
    try {
      event = JSON.parse(line)
    } catch {
      return []
    }
    if (!isObject(event)) return []
    return format === 'claude' ? claude(event) : format === 'agy' ? agy(event) : codex(event)
  }
}
