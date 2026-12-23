// One picture or answer from a CLI outside the run queue: the app starts it, waits for it and reads what it left.
import { spawn, type ChildProcess } from 'node:child_process'
import { cp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { signalGroup } from '../../core/processGroup'
import type { CleanupJudge } from '../../core/stages/cleanupReview'
import { modelProblem, RUN_TOOL_LABELS, type RunChoice, type RunTool, type RunView } from '../../shared/runs'
import { PIXELIZATION_MODELS } from '../../shared/styles'
import { createLineReader, type LineEvent } from './activity'
import { prepareAgyPixelization } from './agy'
import { CodexPictures } from './codexPictures'
import { CODEX_FAILURES, watchCodexReconnect, type CodexFailure } from './codexReconnect'
import { findTool, toolEnv, withAccount } from './executable'
import { codexReviewServers, MCP_NAME, TOOL_SPECS, unseenReason, type LaunchSpec } from './launch'
import { PictureRecoveryError } from './pictureFiles'

/** After SIGTERM, how long a process group gets before SIGKILL: stage runs and standalone picture runs alike. */
export const STOP_GRACE_MS = 5000

type PixelizationRun = { url: string; token: string; timeoutSeconds: number }

type Generation = NonNullable<RunView['progress']['generation']>
export const generationStop = '초과 생성 시도를 멈췄습니다.'
export const claudeLimit = 'gen.sh 명령 횟수만 제한합니다. 명령 내부의 생성 완료 장수는 미확인입니다.'

export function generationWarning({ count, limit, command }: Generation): string {
  if (command) return `${generationStop} ${claudeLimit} 추가 비용이 들었을 수 있습니다.`
  if (count !== null && count > limit) return `${generationStop} 이미 ${count}장을 생성해 요청한 장수보다 비용이 더 들 수 있습니다.`
  const confirmed = count === null ? '생성 완료 장수는 미확인입니다.' : `${count}장까지 완료를 확인했습니다.`
  return `${generationStop} 추가 생성이 시작돼 비용이 들었을 수 있습니다. ${confirmed}`
}

// A completion without a start still uses the budget. A gen.sh result confirms no exact picture count.
export function generationReader(tool: RunTool, env: NodeJS.ProcessEnv, fixedLimit?: number, reportingLimit?: number) {
  const pictures = tool === 'codex' && fixedLimit ? new CodexPictures(env) : undefined
  const limit = fixedLimit ?? reportingLimit
  const perCall = tool === 'claude' ? fixedLimit ?? 1 : 1
  const completions = new Set<string>()
  const starts = new Set<string>()
  const attempts = new Set<string>()
  // Calls the server refused for a moment drew nothing: each requested picture may be asked for once more.
  let refused = 0
  const drawn = (): number => Math.max(0, completions.size - refused)
  const counted = (limit: number): Generation => ({
    count: tool === 'codex' && drawn() ? drawn() : null,
    ...(tool === 'claude' && { command: 'gen.sh' }),
    started: starts.size, attempted: attempts.size * perCall, limit
  })
  return {
    pictures,
    get completed() { return drawn() },
    get exceeded() { return fixedLimit !== undefined && attempts.size * perCall > fixedLimit + Math.min(refused, fixedLimit) },
    refuse(): Generation | undefined {
      if (!fixedLimit) return
      refused++
      return counted(fixedLimit)
    },
    read({ generationId, generationStart, session }: LineEvent): Generation | undefined {
      if (pictures && session) pictures.thread ??= session
      const completed = generationId && !completions.has(generationId)
      const started = fixedLimit && generationStart && !starts.has(generationStart)
      if (generationId) completions.add(generationId)
      if (started && generationStart) starts.add(generationStart)
      const attempt = generationStart ?? generationId
      if (fixedLimit && attempt) attempts.add(attempt)
      if (!limit || (!completed && !started)) return
      if (!fixedLimit) return { count: completions.size, limit }
      return counted(limit)
    }
  }
}

/** One picture-only Codex session per batch of candidates, shared with the cleanup runner. */
interface PictureRunOptions {
  generationNotice?: (notice: string, originals?: string[]) => void
  path?: string | null
  signal?: AbortSignal
  reviewTimeoutSeconds?: number
  pixelization?: PixelizationRun
  /** W174: the AI draws with its own code and looks at it with this command. `resume`: the conversation it goes on in. */
  direct?: { command: string[]; resume?: string; session(id: string): void }
  started?: (child: ChildProcess, account: string | undefined) => void
  ended?: () => void
  output?: (line: string) => void
  grace?: number
}

export function runPictureReview(choice: RunChoice, cwd: string, signal: AbortSignal, reviewTimeoutSeconds: number, output?: (line: string) => void): CleanupJudge {
  return pictureRun(choice, cwd, { signal, reviewTimeoutSeconds, output }, false)
}

export function codexCleanupJudge(choice: Omit<RunChoice, 'tool'>, cwd: string, options: PictureRunOptions = {}): CleanupJudge {
  return pictureRun({ ...choice, tool: 'codex' }, cwd, options, false)
}

/** Standalone picture requests use the configured account and leave the generated PNG in the working directory. */
export function codexStyleDraw(choice: Omit<RunChoice, 'tool'>, cwd: string, signal: AbortSignal,
  generationNotice: (notice: string, originals?: string[]) => void, output?: (line: string) => void): CleanupJudge {
  return pictureRun({ ...choice, tool: 'codex' }, cwd, { signal, generationNotice, output }, true)
}

/** Painting cell by cell takes looking and mending: the model and depth it was tried with (W166), unless others were picked. */
export const directChoice = (choice: RunChoice): RunChoice =>
  ({ ...choice, model: choice.model ?? PIXELIZATION_MODELS[choice.tool], effort: choice.effort ?? 'high' })
const DIRECT_SECONDS = 30 * 60

/**
 * W174: a picture painted on the game's grid outside the run queue (`prepareStills` makes the request). After the first
 * answer `followUp` is asked once, and what it says is mended in the same conversation. The caller reads `out` itself.
 */
export async function runDirect(choice: RunChoice, cwd: string, signal: AbortSignal,
  request: { prompt: string; command: string[]; images?: string[]; followUp(): Promise<string | null> }, output?: (line: string) => void): Promise<string> {
  let session: string | undefined
  const ask = (prompt: string, images: string[], resume?: string): Promise<string> =>
    pictureRun(directChoice(choice), cwd, { signal, output, direct: { command: request.command, resume, session: (id) => { session ??= id } } }, false)({ prompt, images })
  const answer = await ask(request.prompt, request.images ?? [])
  const wrong = await request.followUp()
  if (!wrong || !session) return answer
  const [drawn, kept] = [join(cwd, 'out'), join(cwd, 'out-first')]
  await cp(drawn, kept, { recursive: true })
  try {
    return await ask(wrong, [], session)
  } catch (error) {
    signal.throwIfAborted()
    // The first drawing is whole: a failed correction does not throw it away.
    output?.(`고쳐 그리기가 멈춰 처음 그린 그림을 씁니다. ${error instanceof Error ? error.message : String(error)}`)
    await rm(drawn, { recursive: true, force: true })
    await cp(kept, drawn, { recursive: true })
    return answer
  }
}

export function pictureRun(choice: RunChoice, cwd: string, options: PictureRunOptions, draw: boolean): CleanupJudge {
  const { signal = new AbortController().signal, pixelization, direct } = options
  let disabledMcpServers: string[] | undefined
  return async ({ prompt, images }) => {
    signal.throwIfAborted()
    const invalid = modelProblem(choice.model) ?? modelProblem(choice.effort)
    if (invalid) throw new Error(invalid)
    const { tool } = choice
    const cli = TOOL_SPECS[tool]
    const label = RUN_TOOL_LABELS[tool]
    const located = await findTool(tool, options.path ?? null)
    if ('problem' in located) throw new Error(located.problem)
    const env = withAccount(tool, choice.account, await toolEnv(located.path))
    const spec: LaunchSpec = {
      prompt, images, cwd, choice, reviewTimeoutSeconds: options.reviewTimeoutSeconds,
      standalone: !pixelization, imagesOnly: !draw && !pixelization && !direct, design: draw, pixelization: pixelization && { timeoutSeconds: pixelization.timeoutSeconds },
      mcpUrl: pixelization?.url ?? '', token: pixelization?.token ?? '', write: draw || direct ? [cwd] : [], commands: direct ? [direct.command] : [],
      direct: !!direct, resume: direct?.resume
    }
    if (tool === 'codex' && !draw && !direct) {
      disabledMcpServers ??= await codexReviewServers(located.path, cwd, env, signal)
      spec.disabledMcpServers = disabledMcpServers
    }
    if (tool === 'agy') await prepareAgyPixelization(spec, MCP_NAME)
    else {
      const why = cli.prepare(spec, env, { looking: null })
      if (why) throw new Error(why)
    }
    const opened = new Set<string>()
    signal.throwIfAborted()
    const drawings = draw ? generationReader(tool, env, 1) : undefined
    let stoppedAt: Generation | undefined
    return new Promise<string>((complete, reject) => {
      const child = spawn(located.path, cli.args(spec), { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      options.started?.(child, env.CODEX_HOME)
      let killTimer: NodeJS.Timeout | undefined
      const stop = () => {
        signalGroup(child, 'SIGTERM')
        killTimer ??= setTimeout(() => signalGroup(child, 'SIGKILL'), options.grace ?? STOP_GRACE_MS)
      }
      signal.addEventListener('abort', stop, { once: true })
      // The app going away takes the drawing with it: nobody is left to read it.
      const leave = () => signalGroup(child, 'SIGTERM')
      process.once('exit', leave)
      let timedOut = false
      const timeout = setTimeout(() => {
        timedOut = true
        stop()
      }, (pixelization?.timeoutSeconds ?? options.reviewTimeoutSeconds ?? (direct ? DIRECT_SECONDS : draw ? 300 : 60)) * 1000)
      const readLine = createLineReader(tool)
      let end: LineEvent['end']
      let problem: string | undefined
      let lastStderr = ''
      let failure: CodexFailure | undefined
      const reconnect = watchCodexReconnect((reason) => {
        failure = reason
        reconnect.clear()
        stop()
      })
      splitLines(child.stdout, (line) => {
        options.output?.(line)
        for (const event of readLine(line)) {
          const generation = drawings?.read(event)
          if (generation && drawings?.exceeded && !stoppedAt) {
            reconnect.clear()
            stop()
          }
          if (generation && drawings?.exceeded) stoppedAt = generation
          if (stoppedAt) continue
          if (!failure && !signal.aborted && !timedOut) reconnect.read(event)
          if (event.end) end = event.end
          if (event.error) problem = event.error
          if (event.session) direct?.session(event.session)
          if (event.opened) opened.add(resolve(cwd, event.opened))
        }
      })
      splitLines(child.stderr, (line) => {
        options.output?.(`[stderr] ${line}`)
        if (line.trim()) lastStderr = ` ${line.trim()}`
        if (cli.stopOnStderr?.pattern.test(line)) {
          problem = cli.stopOnStderr.detail
          stop()
        }
      })
      child.on('error', (error) => { problem = error.message })
      child.on('exit', stop)
      child.on('close', (code) => {
        clearTimeout(timeout)
        const pending = reconnect.pending()
        reconnect.clear()
        if (killTimer) signalGroup(child, 'SIGKILL')
        clearTimeout(killTimer)
        signal.removeEventListener('abort', stop)
        process.removeListener('exit', leave)
        options.ended?.()
        const unseen = pixelization
          ? unseenReason(end?.message ?? null) ?? cli.unopened?.({ images, opened, failed: new Map() }) : null
        const codexFailure = failure ?? (pending?.issue !== 'reconnectTimeout' ? pending : undefined)
        if (signal.aborted) reject(signal.reason)
        else if (stoppedAt) complete(`요청 ${stoppedAt.limit}장 · ${generationWarning(stoppedAt)}`)
        else if (codexFailure) reject(new Error(CODEX_FAILURES[codexFailure.issue], { cause: codexFailure.message }))
        else if (timedOut) reject(new Error(draw || direct ? '그림을 기다리는 시간이 초과됐습니다.' : pixelization ? `${label} 손질 시간이 초과됐습니다.` : `${label} 판단 시간이 초과됐습니다.`))
        else if (problem || code !== 0 || !end?.ok || (!draw && !pixelization && !end.message)) {
          reject(new Error(problem ?? end?.message ?? pending?.message ?? `${label} 응답을 받지 못했습니다 (종료 ${code}).${lastStderr}`))
        } else if (unseen) reject(new Error(unseen))
        else complete(end.message ?? '')
      })
    }).then(async result => {
      if (!stoppedAt) return result
      options.generationNotice?.(result)
      try {
        const preserved = await drawings?.pictures?.recover(cwd, stoppedAt.limit)
        if (preserved) options.generationNotice?.(`${result} · ${preserved.notice}`, preserved.originals)
      } catch (error) {
        if (error instanceof PictureRecoveryError) throw error
        throw new Error(`그림 원본을 가져오지 못했습니다. ${result}`, { cause: error })
      }
      signal.throwIfAborted()
      return result
    })
  }
}

export function splitLines(stream: NodeJS.ReadableStream, onLine: (line: string) => void): void {
  let rest = ''
  stream.setEncoding('utf8')
  stream.on('data', (chunk: string) => {
    const parts = (rest + chunk).split('\n')
    rest = parts.pop() ?? ''
    if (rest.length > 4 * 1024 * 1024) rest = rest.slice(0, 4 * 1024 * 1024)
    for (const part of parts) onLine(part.replace(/\r$/, ''))
  })
  stream.on('end', () => {
    if (rest) onLine(rest)
    rest = ''
  })
}
