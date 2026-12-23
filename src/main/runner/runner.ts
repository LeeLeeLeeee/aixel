import { signalGroup } from '../../core/processGroup'
import pixelize from '../../../resources/stages/pixelize.json'
import { errorCodeFor, PAINTED_SIZE_ERROR, TOOL_ERROR_CODES } from '../../core/errorCauses'
import { imageModerationBlocked, savedImageModerationBlocked, type ErrorCode } from '../../shared/errors'
import { checkSuperseded } from '../../shared/checkSuperseded'
import type { RunTileRepairRequest, RunTileRepairResult } from '../../shared/runs'
// The run queue (plan 4-6). One run = one AI draft: at start the stage draft the person was looking at is copied
// (`src/core/aiDraft.ts`), the CLI gets a one-time key bound to that copy, and when it ends the person takes the
// result in or throws it away. CLI runs and in-app jobs (Python stage scripts) share the queue and the cancel
// rules. Cancel and redo cut the old run's key; whatever it sends later is refused and only noted.
// No Electron here: the CLI (`aixel run`) and the unit tests drive it with fake programs.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import { copyFile, cp, readdir, readFile, rm } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import type {
  AnyRunTarget,
  AnyRunView,
  BodySketchRunTarget,
  ValueRequestRunTarget,
  RunAcceptRequest,
  RunCleanupPreviewRequest,
  RunCleanupPreviewResult,
  RunCodexIssue,
  RunFailure,
  RunActResult,
  RunLog,
  RunLogLine,
  RunQueueView,
  RunResult,
  RunStartRequest,
  RunState,
  RunTarget,
  RunChoice,
  RunTask,
  RunTool,
  RunView
} from '../../shared/runs'
import { BODY_SKETCH_COUNT, type BodySketchChoice } from '../../shared/bodySketchRuns'
import { isMotionStage } from '../../shared/motions'
import { PLAN_PIXEL_PHASE } from '../../shared/motionPlan'
import { DIRECTIONS_STAGE } from '../../shared/rig'
import { josa } from '../../shared/korean'
import { PIXELIZATION_MODELS } from '../../shared/styles'
import { isAssetRun, isBodySketchTarget, isEffectFrameRun, isLibraryTarget, isValueRequestTarget, modelProblem, MissingFinishValuesError, PoseRefusedError, runEffort, runNeedsLogin, RUN_TOOL_LABELS, RUN_TOOLS } from '../../shared/runs'
import { VALUE_CANDIDATE_COUNT, type ValueRequestChoice } from '../../shared/valueCandidates'
import { readValueCandidate, readValueRequest, valueCandidateId, valueOutputCount, valueRequestPrompt, valueRequestsDir, valueRunFolder, valueRunsDir } from '../../core/valueRequestStore'
import { bodySketchPrompt, readBodySketch, sketchesDir, sketchOutputCount, sketchRunFolder, sketchRunsDir, candidateId } from '../../core/bodySketchStore'
import { createAiDraft, openAiDraft, removeAiDraft } from '../../core/aiDraft'
import { assertCurrentMethodRun, setMethodRun, withMethodRunLock } from '../../core/ai/methodAccess'
import { MANNEQUIN_LIBRARY_KEY, type KeyRing } from '../../core/ai/keys'
import { assetPaths, configurationRoot, openAsset, rigConfigurationNumber, rigConfigurationRevision, type AssetHandle } from '../../core/asset'
import { finishTransfer, pendingBlockRun } from '../../core/stages/blocks'
import { launchBlockJob, finishBlockJob } from '../../core/stages/blockJob'
import { exists, keepingFolders, readJson, writeFileAtomic, writeJsonAtomic } from '../../core/fsx'
import { libraryPaths, openLibrary } from '../../core/library'
import { claimRun, releaseRun, renewClaim, withRunClaims, type RunClaim } from '../../core/runClaims'
import { documentHash, StageStore } from '../../core/stage'
import { scriptCleanupReview, type CleanupJudge } from '../../core/stages/cleanupReview'
import { drawnJob } from '../../core/stages/drawnCuts'
import type { PixelDocument } from '../../core/methods/pixel/document'
import { withStageLock } from '../../core/stageLock'
import { prepareAgyPixelization } from './agy'
import { completePictures, PictureRecoveryError } from './pictureFiles'
import { CodexPictures } from './codexPictures'
import { createLineReader, oneLine, pictureRefusedBriefly, type LineEvent } from './activity'
import { CODEX_FAILURES, watchCodexReconnect, type CodexFailure } from './codexReconnect'
import { ACCOUNT_ENV, findTool, toolEnv, withAccount } from './executable'
import { claudeImageTurn, codexReviewServers, MCP_NAME, TOOL_SPECS, unseenReason, type LaunchSpec, type Looking, type ToolState } from './launch'
import { methodContext, prepareMethod, registeredRuns, verifyMethodInputs, type MethodRecord } from './methodRun'
import { newOwner, ownerAlive, parseOwner, type RunOwner } from './owner'
import { createRunResults, type RunResultRecord, type RunResultSource } from './runResults'
import { MotionReviewReadError } from '../../core/stages/motionRuns'
import { motionStageId } from '../../core/stages/motions'
import { paintedArea, type PreparedRun, type ScriptResult, type StageBridge } from './stageBridge'

export interface RunnerOptions<P extends PreparedRun, S extends ScriptResult> {
  bridge: StageBridge<P, S>
  keys: KeyRing
  /** The AI tool server's URL (`http://127.0.0.1:<port>/mcp`), opened on first use. */
  mcpUrl(): Promise<string>
  /** How many AI runs go at once. */
  limit?: number
  /** After SIGTERM, how long a canceled run's process group gets before SIGKILL. */
  stopGraceMs?: number
  /** Time for Codex to resume after it starts reconnecting. */
  codexReconnectMs?: number
  /**
   * Cancel cuts the key at once; the process gets SIGTERM after this long (default 0). Only the late-result check
   * (`aixel run --cut-delay`) sets it, so a real CLI keeps calling with its cut key for a while.
   */
  termDelayMs?: number
  /** Program paths chosen in settings (or a fake program in tests); empty: found on PATH. */
  toolPaths?: Partial<Record<(typeof RUN_TOOLS)[number], string>>
  onChanged?(run: AnyRunView): void
}

export type BodySketchTask = Extract<RunTask, { kind: 'bodySketch' }>
export type ValueCandidatesTask = Extract<RunTask, { kind: 'valueCandidates' }>

export interface Runner {
  start(request: RunStartRequest): Promise<RunActResult>
  /** M28: a library body sketch run (Codex draws; no asset, no AI draft, no key). The sketch folder must exist. */
  startBodySketch(target: BodySketchRunTarget, task: BodySketchTask, choice?: BodySketchChoice): Promise<RunActResult<RunView<BodySketchRunTarget>>>
  /** The sketch's runs, newest first. */
  sketchRuns(root: string, sketchId: string): Promise<RunView<BodySketchRunTarget>[]>
  /** M33c: a library value request run (Codex writes effect value files; no AI draft, no key). The request folder must exist. */
  startValueRequest(target: ValueRequestRunTarget, task: ValueCandidatesTask, choice?: ValueRequestChoice): Promise<RunActResult<RunView<ValueRequestRunTarget>>>
  /** The request's runs, newest first. */
  valueRuns(root: string, requestId: string): Promise<RunView<ValueRequestRunTarget>[]>
  retry(runId: string, root?: string): Promise<RunActResult<AnyRunView>>
  cancel(runId: string, reason?: string): Promise<RunActResult<AnyRunView>>
  result(runId: string, cleanupHistory?: boolean): Promise<RunResult | null>
  repairTile(request: RunTileRepairRequest): Promise<RunTileRepairResult>
  previewCleanup(request: RunCleanupPreviewRequest): Promise<RunCleanupPreviewResult>
  accept(request: RunAcceptRequest): Promise<RunActResult>
  discard(runId: string): Promise<RunActResult>
  queue(root: string): Promise<RunQueueView>
  assetRuns(root: string, assetId: string): Promise<RunView[]>
  /** Whether a start that claimed a stage (`runClaims`) may still be going: not yet listed in `assetRuns`. */
  startsGoing(claims: readonly RunClaim[]): Promise<boolean>
  /** review-runrace 1: work on a stage that is not a run (a rig build) holds a claim on it while it goes. */
  withStageClaim<T>(target: RunTarget, work: () => Promise<T>): Promise<T>
  /**
   * issues-final 35: the fit warnings of the motion stage's newest drawn candidate not taken (waiting or discarded),
   * from its run notes, when it was drawn on the draft `draftHash`. Empty when it was drawn on another state.
   */
  redoFitWarnings(target: RunTarget, draftHash: string): Promise<string[]>
  batchRuns(root: string, runIds: string[]): Promise<RunView[]>
  log(runId: string): Promise<RunLog | null>
  get(runId: string): AnyRunView | null
  /** The stage's queued or running run, else its newest result waiting for the person (not `check` runs). */
  active(target: RunTarget): RunView | null
  /** Resolves when the run has ended (or at once when it already has). */
  settled(runId: string): Promise<AnyRunView | null>
  /** A tool call of the run's live key was refused (from the AI tool server). */
  noteRefused(runId: string, tool: string, message: string): void
  /** A cut key of the run was used again (from the key ring). */
  noteLateCall(runId: string): void
  stopAll(reason: string): Promise<void> | undefined
}

const RECORD_VERSION = 1
/** A claim's lease: its holder renews it while it holds it, and one not renewed for this long was left behind. */
const CLAIM_LEASE_MS = 60_000
const CLAIM_RENEW_MS = 15_000
const OUTPUT_MAX = 10 * 1024 * 1024
const LINE_MAX = 64 * 1024
const MEMORY_LINES = 500
const RECENT = 30
/** Issue 73: how soon a picture count that failed to save is written again while its run goes on. */
const GENERATION_RETRY_MS = 2000
/** review-runexit 1: an unsaved ending is backed up this many times on quit, this far apart, within the quit deadline. */
const ENDING_TRIES = 5
const ENDING_RETRY_MS = 300
const REFUSED_MAX = 30
const LOST = '앱이 꺼져 실행이 끝난 것을 확인하지 못했습니다.'
const REDO_CANCEL = '다시 요청으로 끊음'
const USER_CANCEL = '사람이 취소함'

/** run.json: the view the screens read, plus what the runner needs to go on after a restart. */
interface RunRecord extends RunResultRecord<AnyRunView> {
  version: 1
  /** The process and runner running it (null in records made before owners were kept). */
  owner: RunOwner | null
}

/** An asset run's record: its view and request have the asset and stage. */
type AssetRecord = RunRecord & RunResultRecord<RunView>

/** The record when it is an asset run's; null for a body sketch run. */
const assetRecord = (record: RunRecord): AssetRecord | null => isAssetRun(record.view) ? record as AssetRecord : null

interface Live<P, S> {
  record: RunRecord
  folder: string
  workDir: string
  scriptResult: S | null
  /** Queued or running in another process or runner: shown, never launched or stopped from here. */
  foreign: boolean
  prepared: P | null
  process: {
    token: string | null
    child: ChildProcess | null
    abort: AbortController | null
    killTimer: NodeJS.Timeout | null
  }
  output: {
    lines: RunLogLine[]
    bytes: number
    end: (NonNullable<LineEvent['end']> & { forced?: true; codexIssue?: RunCodexIssue }) | null
    lastError: string | null
    lastStderr: string | null
    imageModeration: string | null
    spawnError: string | null
  }
  tool: ToolState
  cancelRequested: boolean
  /**
   * Issue 59: how the run had already failed when the cancel came (error end, spawn error or failing exit). It closes as
   * that failure, whatever the CLI says after the cancel.
   */
  failedBeforeCancel?: { end: Live<P, S>['output']['end']; code: number | null; signal: NodeJS.Signals | null }
  publishing?: boolean
  ending?: RunRecord
  saveFailed?: 'backed-up' | 'unsaved'
  onSaveFailed?: () => void
  pendingSave?: Promise<void>
  observedGeneration?: RunView['progress']['generation']
  generationRetry?: NodeJS.Timeout
  codexPictures?: CodexPictures
  /** W166: the cuts are being mended in the same conversation: the first answer, and where its cuts are kept. */
  mending?: { answer: string | null; drawn: string }
  /** The AI that works on the drawn sheet, when it is another one (`alsoNeeds`). */
  pixelAi?: RunChoice
  busy: boolean
  ended: Promise<void>
  resolveEnded: () => void
}

/** A failure detail with the pictures Claude tried and failed to open, so a later end (최대 턴 수) does not hide it. */
function withReadErrors(detail: string | null, looking: Looking | null): string | null {
  const errors = (looking?.images ?? []).flatMap((file) => {
    const error = looking?.failed.get(file)
    return error ? [`${basename(file)}(${error})`] : []
  })
  if (!errors.length) return detail
  const read = `열지 못한 그림 ${errors.length}장: ${errors.join(', ')}`
  return detail ? `${detail} · ${read}` : read
}

type AssetLive<P, S> = Live<P, S> & RunResultSource<S> & { record: AssetRecord }

const isAssetLive = <P, S>(l: Live<P, S>): l is AssetLive<P, S> => isAssetRun(l.record.view)

const now = (): string => new Date().toISOString()
const newRunId = (): string => `${now().replace(/[-:.TZ]/g, '').slice(0, 14)}-${randomUUID().slice(0, 8)}`
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The AI a failure names, with the account folder it ran in (as `accountOverride` of the run's own AI). */
function stoppedAi({ tool, account }: RunChoice): NonNullable<RunFailure['ai']> {
  const variable = ACCOUNT_ENV[tool]
  let folder: string | undefined
  try {
    folder = variable && withAccount(tool, account, process.env)[variable]
  } catch {
    // The account folder is gone: that is the failure itself.
  }
  return { tool, account, ...(folder && { accountOverride: folder }) }
}
const ended = (state: RunState): boolean => state === 'done' || state === 'failed' || state === 'canceled'

function runFolder(target: AnyRunTarget, runId: string): string {
  if (isBodySketchTarget(target)) return sketchRunFolder(target.root, target.bodySketch.sketchId, runId)
  if (isValueRequestTarget(target)) return valueRunFolder(target.root, target.valueRequest.requestId, runId)
  return join(libraryPaths.asset(target.root, target.assetId), 'runs', runId)
}

/** Issue 73: progress as written: with the count seen so far, without the in-memory note that it is not saved yet. */
function onDisk(progress: RunView['progress'], generation: RunView['progress']['generation']): RunView['progress'] {
  const { generationUnsaved: _unsaved, ...rest } = progress
  return generation ? { ...rest, generation } : rest
}

/** After SIGTERM, how long a process group gets before SIGKILL: stage runs and standalone picture runs alike. */
const STOP_GRACE_MS = 5000


type PixelizationRun = { url: string; token: string; timeoutSeconds: number }

type Generation = NonNullable<RunView['progress']['generation']>
const generationStop = '초과 생성 시도를 멈췄습니다.'
const claudeLimit = 'gen.sh 명령 횟수만 제한합니다. 명령 내부의 생성 완료 장수는 미확인입니다.'

function generationWarning({ count, limit, command }: Generation): string {
  if (command) return `${generationStop} ${claudeLimit} 추가 비용이 들었을 수 있습니다.`
  if (count !== null && count > limit) return `${generationStop} 이미 ${count}장을 생성해 요청한 장수보다 비용이 더 들 수 있습니다.`
  const confirmed = count === null ? '생성 완료 장수는 미확인입니다.' : `${count}장까지 완료를 확인했습니다.`
  return `${generationStop} 추가 생성이 시작돼 비용이 들었을 수 있습니다. ${confirmed}`
}

const RESTORED = 'AI가 저장하지 않은 그림을 되살렸습니다. 방향과 내용을 확인한 뒤 고르세요.'

// A completion without a start still uses the budget. A gen.sh result confirms no exact picture count.
function generationReader(tool: RunTool, env: NodeJS.ProcessEnv, fixedLimit?: number, reportingLimit?: number) {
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

export function runPixelization(
  choice: RunChoice, cwd: string, signal: AbortSignal, pixelization: PixelizationRun, output?: (line: string) => void
): CleanupJudge {
  return pictureRun(choice, cwd, { signal, pixelization, output }, false)
}

/** Painting cell by cell takes looking and mending: the model and depth it was tried with (W166), unless others were picked. */
const directChoice = (choice: RunChoice): RunChoice =>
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
    output?.(`고쳐 그리기가 멈춰 처음 그린 그림을 씁니다. ${errorText(error)}`)
    await rm(drawn, { recursive: true, force: true })
    await cp(kept, drawn, { recursive: true })
    return answer
  }
}

function pictureRun(choice: RunChoice, cwd: string, options: PictureRunOptions, draw: boolean): CleanupJudge {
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

function splitLines(stream: NodeJS.ReadableStream, onLine: (line: string) => void): void {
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

function parseRecord(value: unknown): RunRecord | null {
  if (value === null || typeof value !== 'object') return null
  const r = value as Partial<RunRecord>
  if (r.version !== RECORD_VERSION || !r.view || !r.request || typeof r.view.runId !== 'string') return null
  return {
    version: 1,
    view: r.view,
    request: r.request,
    aiDraft: typeof r.aiDraft === 'string' ? r.aiDraft : null,
    fresh: r.fresh === true,
    candidateIds: r.candidateIds ?? [],
    owner: parseOwner(r.owner),
    ...(r.method ? { method: r.method } : {})
  }
}

export function createRunner<P extends PreparedRun, S extends ScriptResult>(opts: RunnerOptions<P, S>): Runner {
  const limits = { cli: opts.limit ?? 5, app: 1 }
  const grace = opts.stopGraceMs ?? STOP_GRACE_MS
  const termDelay = opts.termDelayMs ?? 0
  const runs = new Map<string, Live<P, S>>()
  const retrying = new Set<string>()
  /** Per library: the read of its run records under way (one at a time). */
  const loading = new Map<string, Promise<void>>()
  let closing = false
  /** Starts and other work holding a claim on their stage (`runClaims`), by claim id: a start is not listed in `runs` yet. */
  const claiming = new Map<string, Promise<unknown>>()
  /** review-runrace2 11: every start from its first step, for `stopAll` to wait on (before it holds a claim too). */
  const starting = new Set<Promise<unknown>>()
  const owner = newOwner((runId) => {
    if (claiming.has(runId)) return true
    const l = runs.get(runId)
    return l !== undefined && !l.foreign && !ended(l.record.view.state) && !(closing && l.saveFailed === 'backed-up')
  })

  const emit = (l: Live<P, S>): void => {
    opts.onChanged?.({ ...l.record.view, progress: { ...l.record.view.progress }, refused: [...l.record.view.refused] })
    const { target } = l.record.view
    if (!isLibraryTarget(target)) opts.bridge.notifyStageChanged?.(target)
  }
  const save = (l: Live<P, S>, record = l.record): Promise<void> => {
    if (l.ending && record !== l.ending) return Promise.resolve()
    const file = join(l.folder, 'run.json')
    // Queue writes so a progress update cannot rename over the terminal record.
    const generation = l.observedGeneration
    const snapshot = { ...record, view: { ...record.view, progress: onDisk(record.view.progress, generation) } }
    const data = JSON.stringify(snapshot, null, 2) + '\n'
    const pending = (l.pendingSave ?? Promise.resolve()).catch(() => undefined).then(async () => {
      await writeFileAtomic(file, data)
      // Reads and unrelated progress events must only see counts already on disk.
      if (!generation) return
      const saved = (progress: RunView['progress']): RunView['progress'] =>
        generation === l.observedGeneration ? onDisk(progress, generation) : { ...progress, generation }
      l.record.view.progress = saved(l.record.view.progress)
      if (record !== l.record) record.view.progress = saved(record.view.progress)
    })
    l.pendingSave = pending
    return pending
  }

  /** Issue 73: a count that failed to save is shown on the run screen and written again until it is on disk. */
  const saveGeneration = (l: Live<P, S>): void => {
    void save(l).then(() => {
      if (!l.ending && !ended(l.record.view.state)) emit(l)
    }, (error: unknown) => {
      // The first failure of a streak goes to the log; the retries say so on the run screen.
      if (!l.record.view.progress.generationUnsaved) note(l, `그림 생성 횟수를 저장하지 못했습니다. ${errorText(error)}`)
      if (l.ending || ended(l.record.view.state)) return
      const g = l.observedGeneration
      const count = g ? g.count ?? g.attempted ?? g.started : null
      const what = count !== null && count !== undefined && g ? `그림 생성 ${count}번(요청 ${g.limit}장)` : '그림 생성 횟수'
      l.record.view.progress = { ...l.record.view.progress, generationUnsaved: `${what}을 실행 기록에 저장하지 못해 다시 저장하는 중입니다 · ${oneLine(errorText(error), 120)}` }
      emit(l)
      if (l.generationRetry) return
      l.generationRetry = setTimeout(() => {
        l.generationRetry = undefined
        if (!l.ending && !ended(l.record.view.state) && l.record.view.progress.generationUnsaved) saveGeneration(l)
      }, GENERATION_RETRY_MS)
      l.generationRetry.unref?.()
    })
  }

  const note = (l: Live<P, S>, text: string, at = now()): void => {
    const line = { at, text: oneLine(text, 300) }
    l.output.lines.push(line)
    if (l.output.lines.length > MEMORY_LINES) l.output.lines.shift()
    l.record.view.progress = { ...l.record.view.progress, lastLine: line.text, lastLineAt: line.at }
    try {
      appendFileSync(join(l.folder, 'activity.log'), `${line.at}\t${line.text}\n`)
    } catch {
      /* the folder is gone (asset removed); the line stays in memory */
    }
  }

  const writeOutput = (l: Live<P, S>, line: string): void => {
    const { output } = l
    if (output.bytes >= OUTPUT_MAX) return
    const row = `${line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)} …[잘림]` : line}\n`
    output.bytes += Buffer.byteLength(row)
    try {
      appendFileSync(join(l.folder, 'output.log'), output.bytes >= OUTPUT_MAX ? '[기록 상한에 도달해 이후 출력은 저장하지 않습니다]\n' : row)
    } catch {
      /* the folder is gone (asset removed); called from the CLI's output stream, so it must not throw */
    }
  }

  const makeLive = <R extends RunRecord>(record: R, folder: string): Live<P, S> & { record: R } => {
    let resolveEnded = (): void => undefined
    const endedPromise = new Promise<void>((r) => {
      resolveEnded = r
    })
    const l: Live<P, S> & { record: R } = {
      record,
      foreign: false,
      folder,
      workDir: join(folder, 'work'),
      prepared: null,
      process: { token: null, child: null, abort: null, killTimer: null },
      output: { lines: [], bytes: 0, end: null, lastError: null, lastStderr: null, imageModeration: null, spawnError: null },
      tool: { looking: null },
      cancelRequested: false,
      scriptResult: null,
      busy: false,
      ended: endedPromise,
      resolveEnded
    }
    if (ended(record.view.state)) resolveEnded()
    return l
  }

  const sheetPath = (l: Live<P, S>): string => join(l.workDir, 'out', 'candidate-1.png')

  // Older runs only reached the pixel phase after the drawing CLI completed successfully.
  const reachedPixelPhase = async (l: Live<P, S>): Promise<boolean> => {
    if (l.record.view.task.kind === 'redo' && l.record.view.task.fillFrom) return false
    if (!isAssetLive(l) || !isMotionStage(l.record.view.target.stageId) || !await exists(sheetPath(l))) return false
    const log = await readFile(join(l.folder, 'activity.log'), 'utf8').catch(() => '')
    if (!log.split('\n').some((line) => line.split('\t')[1]?.startsWith(PLAN_PIXEL_PHASE))) return false
    const saved = await readJson(join(l.folder, 'prepared.json')).catch(() => null)
    return !!saved && typeof saved === 'object' && 'planned' in saved && !!saved.planned
  }

  /**
   * Reads the library's run records this runner does not hold: new ones, and those another process or runner was
   * running last time. A queued or running run is closed only once its owner is gone; until then it is shown
   * as it is on disk. Results left waiting are checked against the stage (a take-in the app stopped in the middle
   * of is finished from what the stage holds).
   */
  const load = (root: string): Promise<void> => {
    const key = resolve(root)
    const reading = (loading.get(key) ?? Promise.resolve()).then(async () => {
      const assets = libraryPaths.assets(key)
      const sketches = sketchesDir(key)
      const values = valueRequestsDir(key)
      const runDirs = [
        ...(await exists(assets) ? (await readdir(assets)).map((assetId) => join(assets, assetId, 'runs')) : []),
        // M28: the library's body sketch runs.
        ...(await exists(sketches) ? (await readdir(sketches)).map((sketchId) => sketchRunsDir(key, sketchId)) : []),
        // M33c: the library's value request runs.
        ...(await exists(values) ? (await readdir(values)).map((requestId) => valueRunsDir(key, requestId)) : [])
      ]
      for (const dir of runDirs) {
        if (!(await exists(dir))) continue
        for (const runId of await readdir(dir)) {
          const known = runs.get(runId)
          if (known && !known.foreign) continue
          const folder = join(dir, runId)
          let record: RunRecord | null = null
          try {
            record = parseRecord(await readJson(join(folder, 'run.json')))
          } catch {
            continue
          }
          if (!record) continue
          // A start may have listed its run while the record was read; that run is this runner's.
          const listed = runs.get(runId)
          if (listed && !listed.foreign) continue
          const l = known ?? makeLive(record, folder)
          l.record = record
          runs.set(runId, l)
          if (ended(record.view.state)) {
            l.foreign = false
            l.resolveEnded()
            if (record.view.state === 'failed' && !record.view.sheetRunId && await reachedPixelPhase(l)) record.view.sheetRunId = runId
            if (!known) await settleDecision(l)
            continue
          }
          // Leave the run outside our queue until recovery commits. A failed read can then retry.
          l.foreign = true
          if (!record.owner || !await ownerAlive(record.owner, runId)) await closeLost(l)
        }
      }
    })
    const settled = reading.catch(() => undefined)
    loading.set(key, settled)
    return reading
  }

  const closeLost = async (l: Live<P, S>): Promise<void> => {
    const file = join(l.folder, 'ending.json')
    const backup = await readJson(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (backup !== undefined) {
      const pending = parseRecord(backup)
      if (!pending || pending.view.runId !== l.record.view.runId || !ended(pending.view.state)) {
        throw new Error('저장하지 못한 종료 기록을 읽을 수 없습니다.')
      }
      await save(l, pending)
      l.record = pending
      await rm(file, { force: true }).catch(() => undefined)
    } else {
      await dropAiDraft(l)
      const lost: RunRecord = {
        ...l.record,
        view: { ...l.record.view, state: 'failed', stopping: false, ahead: null, endedAt: now(), failure: { reason: LOST, detail: null, code: 'run-lost' } }
      }
      await save(l, lost)
      l.record = lost
    }
    l.foreign = false
    emit(l)
    l.resolveEnded()
  }

  /** Whether the stage already holds this run's result: its draft came from the run, or an edit is the run's. */
  const takenIntoStage = async ({ target, runId }: RunView): Promise<boolean> => {
    const asset = await openAsset(await openLibrary(target.root), target.assetId)
    const stage = new StageStore(asset, target.stageId)
    if (!(await stage.hasDraft())) return false
    const draft = await stage.readDraft()
    if (draft.origin?.runId === runId) return true
    for (const id of draft.history.done.slice(-50)) if ((await stage.readEdit(id)).author === `run:${runId}`) return true
    return false
  }

  /** An ended run read from disk: a decision saved before its AI draft was thrown away, or a take-in cut short. */
  const settleDecision = async (l: Live<P, S>): Promise<void> => {
    const recover = async () => {
      const { view } = l.record
      if (view.state !== 'done') return
      if (view.decision === 'waiting' && isAssetRun(view) && (await takenIntoStage(view))) {
        l.record.view = { ...view, decision: 'accepted' }
        note(l, '앱이 꺼지기 전에 작업본에 넣은 결과라 받아들인 것으로 기록합니다.')
      } else if (view.decision === 'waiting' || !l.record.aiDraft) return
      await dropAiDraft(l)
      await save(l)
    }
    try {
      if (!l.record.method) return await recover()
      const { target, state } = l.record.view
      if (state !== 'done' || isLibraryTarget(target)) return
      const asset = await openTarget(target)
      await withMethodRunLock(asset, target.stageId, async () => {
        const current = parseRecord(await readJson(join(l.folder, 'run.json')))
        if (!current) return
        l.record = current
        await recover()
      })
    } catch {
      /* the asset or stage is gone; the record stays as it is */
    }
  }

  const dropAiDraft = async (l: Live<P, S>): Promise<void> => {
    const draftId = l.record.aiDraft
    const { target, runId } = l.record.view
    if (!draftId || isLibraryTarget(target)) return
    try {
      const asset = await openAsset(await openLibrary(target.root), target.assetId)
      await removeAiDraft(asset, target.stageId, runId)
    } catch {
      /* the asset is gone; nothing to throw away */
    }
    l.record.aiDraft = null
  }

  const nextNumber = async (root: string): Promise<number> => {
    const file = join(root, 'runs.json')
    return withStageLock(join(root, '.runs.lock'), async () => {
      let last = 0
      if (await exists(file)) {
        const raw = await readJson(file)
        if (raw !== null && typeof raw === 'object' && 'last' in raw && typeof raw.last === 'number') last = raw.last
      }
      await writeJsonAtomic(file, { last: last + 1 })
      return last + 1
    })
  }

  const libraryRuns = (root: string): Live<P, S>[] => {
    const key = resolve(root)
    return [...runs.values()].filter((l) => resolve(l.record.view.target.root) === key)
  }

  // W59d: a review (그림 검토 `check`, 자세 검토 `poseNote`) is over in minutes and a person waits on it to confirm, while a
  // draft run can hold a slot for ten minutes. A free slot goes to a waiting review first; within each kind, request order.
  const isReview = (l: Live<P, S>): boolean => l.record.view.task.kind === 'check' || l.record.view.task.kind === 'poseNote'
  const startOrder = (a: Live<P, S>, b: Live<P, S>): number =>
    Number(isReview(b)) - Number(isReview(a)) || a.record.view.queuedAt.localeCompare(b.record.view.queuedAt)

  const queued = (): Live<P, S>[] =>
    [...runs.values()].filter((l) => !l.foreign && !l.ending && l.record.view.state === 'queued').sort(startOrder)

  const renumberQueue = (): void => {
    const ahead = { cli: 0, app: 0 }
    for (const l of queued()) {
      const index = ahead[l.record.view.worker.type]++
      if (l.record.view.ahead === index) continue
      l.record.view = { ...l.record.view, ahead: index }
      void save(l).catch(() => undefined)
      emit(l)
    }
  }

  const pump = (): void => {
    if (closing) return
    const running = { cli: 0, app: 0 }
    for (const { foreign, saveFailed, record: { view } } of runs.values()) {
      if (saveFailed) return
      if (!foreign && view.state === 'running') running[view.worker.type]++
    }
    for (const l of queued()) {
      const worker = l.record.view.worker.type
      if (running[worker] >= limits[worker]) continue
      running[worker]++
      l.record.view = { ...l.record.view, state: 'running', ahead: null, startedAt: now() }
      note(l, '실행을 시작합니다.')
      void launch(l).catch((error: unknown) => finishFailed(l, l.record.view.sheetRunId ? '저장한 시트를 처리하지 못했습니다.' : '실행을 시작하지 못했습니다.', errorText(error), errorCodeFor(error, 'unknown', l.record.view.worker.type === 'cli' ? l.record.view.worker.choice.tool : undefined)))
    }
    renumberQueue()
  }

  /** The run's prepared values: in memory, else read back from prepared.json, else (no stage module) made again. */
  const savedPreparation = async (l: Live<P, S>): Promise<P | null> => {
    if (!l.prepared && opts.bridge.restorePreparedRun) {
      const file = join(l.folder, 'prepared.json')
      if (await exists(file)) l.prepared = await opts.bridge.restorePreparedRun(await readJson(file))
    }
    return l.prepared
  }

  const preparedOf = async (l: AssetLive<P, S>): Promise<P> => (await savedPreparation(l)) ?? (l.prepared = await opts.bridge.prepare(l.record.request))

  // ---------- starting ----------

  const refuse = <V extends AnyRunView = RunView>(error: string, run: V | null = null): RunActResult<V> => ({ ok: false, error, run })

  const startProblem = (request: RunStartRequest): string | null => {
    const { worker, task } = request
    if (task.kind === 'redo' && task.fillFrom !== undefined &&
        (!task.fillFrom || worker.type !== 'cli' || !isMotionStage(request.target.stageId) || task.redo.kind !== 'cuts')) return '저장한 시트로 동작의 빈 컷만 채울 수 있습니다.'
    if (task.kind === 'redo' && task.cleanupAi !== undefined) {
      const choice = task.cleanupAi
      if (worker.type !== 'app' || request.target.stageId !== '03-clean') return '정리 다시 요청에서만 AI 판단을 받을 수 있습니다'
      if (!choice || !['account', 'model', 'effort'].every((key) => {
        const value = choice[key as keyof typeof choice]
        return value === null || typeof value === 'string'
      })) return 'AI 판단에 쓸 Codex 설정을 확인해 주세요'
      const problem = modelProblem(choice.model) ?? modelProblem(choice.effort)
      if (problem) return problem
    }
    if (request.editorSelection && (worker.type !== 'cli' || task.kind !== 'redo' || task.redo.kind !== 'painted')) return '고른 칸을 다시 요청해 주세요'
    if (task.kind === 'redo' && task.redo.kind === 'cuts' && !((isMotionStage(request.target.stageId) || ['06-poses', '06-states', '04-frames'].includes(request.target.stageId)) && opts.bridge.prepareStageCli)) return '정한 컷만 다시는 동작, 자세, 프레임, 상태에서 쓸 수 있습니다'
    if (task.kind === 'redo' && task.redo.kind === 'painted' && task.redo.cells.length === 0) return '칠한 곳이 없어 다시 요청할 수 없습니다'
    if (task.kind === 'poseNote' && (worker.type !== 'cli' || !isMotionStage(request.target.stageId))) return '자세 검토는 동작에서 모델로 돌립니다'
    if (task.kind === 'motionPlan' && (worker.type !== 'cli' || !isMotionStage(request.target.stageId))) return '동작 계획은 동작에서 모델로 요청합니다'
    if (worker.type === 'app') {
      if (!opts.bridge.runPixelStage) return '단계 스크립트를 돌릴 단계 정보가 없습니다'
      return null
    }
    if (!RUN_TOOLS.includes(worker.choice.tool)) return `모르는 프로그램입니다: ${String(worker.choice.tool)}`
    // M12e: agy only draws new pictures (01 시안, 07 방향, a motion's sheet); it has no aixel tools to change cells.
    const drawing = ['01-design', DIRECTIONS_STAGE, '04-frames', '06-poses', '06-states'].includes(request.target.stageId) || isMotionStage(request.target.stageId)
    if (worker.choice.tool === 'agy' && (!drawing || task.kind === 'check' || task.kind === 'method')) return 'agy는 그림을 새로 그리는 요청(디자인 시안, 방향, 동작과 프레임과 상태 그림)에만 쓸 수 있습니다'
    return modelProblem(worker.choice.model) ?? modelProblem(worker.choice.effort)
  }

  const queuedView = <T extends AnyRunTarget>(request: RunStartRequest<T>, runId: string, number: number, baseHash: string | null, inputs: NonNullable<RunView['inputs']>, warning?: string): RunView<T> => {
    const { worker } = request
    return {
      runId,
      number,
      target: request.target,
      task: request.task,
      worker: worker.type === 'cli' ? { ...worker, choice: { ...worker.choice, effort: runEffort(worker.choice) } } : worker,
      state: 'queued',
      stopping: false,
      ahead: null,
      queuedAt: now(),
      startedAt: null,
      endedAt: null,
      progress: { done: null, total: null, lastLine: '실행을 기다리는 중', lastLineAt: now() },
      message: warning ?? null,
      failure: null,
      cancelReason: null,
      decision: null,
      baseHash,
      refused: [],
      lateResultRefused: false,
      inputs: inputs.map(({ stageId, version }) => ({ stageId, version }))
    }
  }

  const openTarget = async (target: RunTarget) => {
    const asset = await openAsset(await openLibrary(target.root), target.assetId)
    if (target.rigConfiguration !== undefined && target.rigConfiguration !== rigConfigurationNumber(asset.meta)) {
      throw new Error('실행이 시작된 몸 설정으로 돌아간 뒤 다시 해 주세요.')
    }
    return asset
  }

  const startMethod = async (request: RunStartRequest, runId: string): Promise<RunActResult> => {
    const { target } = request
    const { root, stageId } = target
    const folder = runFolder(target, runId)
    let asset: AssetHandle | undefined
    try {
      const opened = asset = await openTarget(target)
      const resourceRoot = await opts.bridge.methodResourceRoot?.() ?? process.cwd()
      const { record: method, aiDraft, baseHash } = await prepareMethod(opened, request, runId, join(folder, 'work'), resourceRoot)
      const number = await nextNumber(root)
      const view = queuedView(request, runId, number, baseHash, method.inputs, method.warning)
      const l = makeLive({ version: 1, view, request, aiDraft, method, fresh: false, candidateIds: [], owner }, folder)
      const publishes = !method.review || !!method.generation
      const superseded = await withMethodRunLock(opened, stageId, async () => {
        const before = publishes ? libraryRuns(root).filter((o) =>
          !o.foreign && !ended(o.record.view.state) && o.record.method &&
          (!o.record.method.review || !!o.record.method.generation) && sameTarget(o.record.view.target, target)
        ) : []
        await underClaims(target, async () => {
          await save(l)
          if (publishes) await setMethodRun(opened, stageId, runId)
          runs.set(runId, l)
        })
        return before
      })
      note(l, `실행 ${number}${josa(number, '을', '를')} 대기열에 넣었습니다.`)
      for (const old of superseded) await cancel(old.record.view.runId, REDO_CANCEL)
      emit(l)
      pump()
      return { ok: true, run: l.record.view, message: method.warning ?? null }
    } catch (error) {
      if (!runs.has(runId)) {
        await Promise.allSettled([rm(folder, { recursive: true, force: true }), ...(asset ? [removeAiDraft(asset, stageId, runId)] : [])])
      }
      return refuse(errorText(error))
    }
  }

  const start = (request: RunStartRequest, companionOf?: string, sheetFrom?: Live<P, S>): Promise<RunActResult> => {
    if (closing) return Promise.resolve(refuse('앱을 닫는 중입니다.'))
    const going = startNow(request, companionOf, sheetFrom)
    starting.add(going)
    return going.finally(() => starting.delete(going))
  }

  const startNow = async (request: RunStartRequest, companionOf?: string, sheetFrom?: Live<P, S>): Promise<RunActResult> => {
    const problem = startProblem(request)
    if (problem) return refuse(problem)
    const root = resolve(request.target.root)
    await load(root)
    const target: RunTarget = { ...request.target, root }
    const asset = await openTarget(target).catch((error: unknown) => ({ problem: errorText(error) }))
    if ('problem' in asset) return refuse(asset.problem)
    target.rigConfiguration = rigConfigurationNumber(asset.meta)
    const sameConfiguration = async () => {
      if (rigConfigurationRevision((await openTarget(target)).meta) !== rigConfigurationRevision(asset.meta)) {
        throw new Error('몸 설정이 바뀌었습니다. 실행을 다시 시작해 주세요.')
      }
    }
    if (request.task.kind === 'blocks') {
      if (request.worker.type !== 'cli' || target.stageId !== 'mannequin' || !/^[0-9a-f]{64}$/.test(request.task.job)) return refuse('덩어리 요청을 확인해 주세요.')
      const runId = newRunId()
      return claimed(target, runId, async () => {
        await sameConfiguration()
        const folder = runFolder(target, runId)
        const view = queuedView({ ...request, target }, runId, await nextNumber(root), null, [])
        // review-runrace2 11: the app may have begun closing while this start waited.
        if (closing) return refuse('앱을 닫는 중입니다.')
        mkdirSync(join(folder, 'work'), { recursive: true })
        const l = makeLive({ version: 1, view, request: { ...request, target }, aiDraft: null, fresh: false, candidateIds: [], owner }, folder)
        try {
          await save(l)
          if (closing) throw new Error('앱을 닫는 중입니다.')
        } catch (error) {
          await rm(folder, { recursive: true, force: true })
          throw error
        }
        runs.set(runId, l)
        emit(l)
        pump()
        return { ok: true, run: view, message: null }
      })
    }
    const runId = newRunId()
    return claimed(target, runId, async () => {
      await sameConfiguration()
      return request.worker.type === 'cli' && request.task.kind === 'method'
        ? startMethod({ ...request, target }, runId)
        : startStage({ ...request, target }, runId, companionOf, sheetFrom)
    })
  }

  /**
   * issues-final 34: from before it prepares until its run is saved, a start holds a claim on its stage, so 「초안 버리기」
   * (which decides under the same lock) does not remove the stage it is about to use. The claim is a lease, renewed
   * while held; let go however the work ends (a file that cannot be removed is cleared by the next discard).
   */
  const holdClaim = <T>(target: RunTarget, id: string, work: () => Promise<T>): Promise<T> => {
    // review-runrace2 11: work asked for after the app began closing is not begun (`stopAll` no longer waits for it).
    if (closing) return Promise.reject(new Error('앱을 닫는 중입니다.'))
    const assetDir = libraryPaths.asset(target.root, target.assetId)
    const claim = (): RunClaim => ({ runId: id, stageId: target.stageId, owner, at: now() })
    // review-runrace2 2: a motion stage removed while this work goes on (its claim taken as left behind) is not made
    // again by its writes; they fail instead.
    const going = (async () => {
      await claimRun(assetDir, claim())
      const renew = setInterval(() => { renewClaim(assetDir, claim()).catch(() => undefined) }, CLAIM_RENEW_MS)
      renew.unref?.()
      try {
        const asset = await openTarget(target)
        const kept = isMotionStage(target.stageId) ? [assetPaths.stage(configurationRoot(asset), target.stageId)] : []
        return await keepingFolders(kept, work)
      } finally {
        clearInterval(renew)
        for (let tries = 0; tries < 3; tries++) {
          if (await releaseRun(assetDir, id).then(() => true, () => false)) break
          await sleep(100)
        }
      }
    })()
    claiming.set(id, going)
    return going.finally(() => claiming.delete(id))
  }

  const claimed = async (target: RunTarget, runId: string, work: () => Promise<RunActResult>): Promise<RunActResult> =>
    holdClaim(target, runId, work).catch((error: unknown) => refuse(errorText(error)))

  /**
   * review-runrace 2, 8: a start writes into its stage and lists its run under the claims lock, and only while the app
   * is not closing and the stage is still there: a start whose claim was taken as left behind while the motion was
   * discarded stops here instead of making the stage again.
   */
  const underClaims = <T>(target: RunTarget, work: () => Promise<T>): Promise<T> =>
    withRunClaims(libraryPaths.asset(target.root, target.assetId), async () => {
      if (closing) throw new Error('앱을 닫는 중입니다.')
      if (isMotionStage(target.stageId) &&
          !Object.values((await openTarget(target)).meta.motions).some((id) => motionStageId(id) === target.stageId)) {
        throw new Error('동작 초안이 지워져 실행을 시작하지 않았습니다.')
      }
      return work()
    })

  const startStage = async (request: RunStartRequest, runId: string, companionOf?: string, sheetFrom?: Live<P, S>): Promise<RunActResult> => {
    const { target } = request
    const { root } = target
    const { worker, task } = request
    if (task.kind === 'redo' && isMotionStage(target.stageId) && worker.type === 'cli' && worker.choice.effort == null && worker.choice.tool !== 'agy') {
      const previous = (await assetRuns(root, target.assetId)).find((run) =>
        run.target.stageId === target.stageId && run.worker.type === 'cli' && (run.task.kind === 'stage' || run.task.kind === 'redo'))
      const effort = previous?.worker.type === 'cli' && previous.worker.choice.tool === worker.choice.tool ? previous.worker.choice.effort : null
      request = { ...request, worker: { type: 'cli', choice: { ...worker.choice, effort: runEffort({ tool: worker.choice.tool, effort }) } } }
    }
    let prepared: P
    try {
      prepared = await opts.bridge.prepare({ ...request, target })
      if (sheetFrom) {
        const before = await savedPreparation(sheetFrom)
        if (!before || !opts.bridge.canReuseSheet?.(before, prepared)) return refuse('계획이나 기준 그림이 바뀌었습니다. 그림을 새로 만들어 주세요.')
        if (!await exists(sheetPath(sheetFrom))) return refuse('저장한 시트가 없습니다. 그림을 새로 만들어 주세요.')
      }
    } catch (error) {
      return refuse(errorText(error))
    }
    if (prepared.workerOverride) request = { ...request, worker: prepared.workerOverride }
    const cleaning = target.stageId === '03-clean' && request.worker.type === 'app' &&
      prepared.asset.meta.kind === 'character' && prepared.asset.meta.method === 'pixel'
    if (request.task.kind === 'redo' && request.task.cleanupAi && !cleaning) {
      return refuse('픽셀 캐릭터 정리 다시 요청에서만 AI 판단을 받을 수 있습니다')
    }
    const sourceRun = prepared.draft?.origin?.runId
    const producer = sourceRun ? runs.get(sourceRun)?.record.view : undefined
    if ((target.stageId === DIRECTIONS_STAGE || target.stageId === '06-parts') && request.task.kind === 'check' && request.worker.type === 'cli' &&
        producer?.worker.type === 'cli' && producer.worker.choice.tool === request.worker.choice.tool) {
      return refuse(`그림을 작업한 ${RUN_TOOL_LABELS[request.worker.choice.tool]} 대신 다른 모델을 골라 주세요`)
    }
    const folder = runFolder(target, runId)
    // Copy the draft the person was looking at now, so waiting in the queue loses nothing: later edits show up
    // as the person's cells (or overlaps) when the result comes back.
    let baseHash: string | null = null
    let aiDraft: string | null = null
    const draftStart = prepared.aiDraft
    const selection = request.editorSelection
    if (selection && (draftStart?.from !== 'draft' || prepared.scope?.cells === false)) return refuse('이 단계에서는 고른 칸을 다시 요청할 수 없습니다')
    if (draftStart) {
      const doc = draftStart.from === 'document' ? draftStart.document : prepared.draft?.document
      if (!doc) return refuse('AI 작업본을 만들 작업본이 없습니다')
      if (draftStart.from === 'draft' && request.seenDraftHash !== null && documentHash(doc) !== request.seenDraftHash) {
        return refuse('보고 있던 작업본과 지금 작업본이 다릅니다. 화면을 새로 보고 다시 실행해 주세요')
      }
      if (selection && (!doc.frames.some(({ id }) => id === selection.frameId) ||
        (prepared.editableCuts && !prepared.editableCuts.includes(selection.frameId)) ||
        !doc.layers.some((layer) => layer.id === selection.layerId && layer.visible && (layer.kind === 'pixel' || layer.kind === 'fx')))) {
        return refuse('선택한 컷과 그림 레이어를 다시 확인해 주세요')
      }
      try {
        baseHash = await underClaims(target, () => createAiDraft(prepared.asset, target.stageId, runId, doc))
      } catch (error) {
        await removeAiDraft(prepared.asset, target.stageId, runId).catch(() => undefined)
        return refuse(errorText(error))
      }
      aiDraft = openAiDraft(prepared.asset, target.stageId, runId).stageId
    }
    let number: number
    try {
      number = await nextNumber(root)
      mkdirSync(join(folder, 'work'), { recursive: true })
    } catch (error) {
      // review-runrace2 13: a start that gets no number or folder leaves no AI draft behind.
      await Promise.allSettled([rm(folder, { recursive: true, force: true }), ...(aiDraft ? [removeAiDraft(prepared.asset, target.stageId, runId)] : [])])
      return refuse(errorText(error))
    }
    const view: RunView = {
      ...queuedView({ ...request, target }, runId, number, baseHash, (prepared.inputs ?? []).map(({ stageId, version }) => ({ stageId, version }))),
      ...(companionOf ? { companionOf } : {})
    }
    const l = makeLive({ version: 1, view, request: { ...request, target }, aiDraft, fresh: draftStart?.from === 'document', candidateIds: [], owner }, folder)
    l.prepared = prepared
    if (sheetFrom) view.sheetRunId = sheetFrom.record.view.runId
    // A new stage run of the same stage cuts the ones before it (redo). They are picked in the same step that
    // registers this run, so of two starts that overlap the later one cuts the earlier, never both each other.
    // Runs another process holds are left to it. On 01 a run cuts only its own AI's (M12e: Codex and agy draw side by side).
    const sameDrawer = (o: Live<P, S>): boolean => target.stageId !== '01-design' ||
      (o.record.request.worker.type === 'cli' && request.worker.type === 'cli' && o.record.request.worker.choice.tool === request.worker.choice.tool)
    const superseded = (): Live<P, S>[] =>
      request.task.kind === 'check'
        ? []
        : libraryRuns(root).filter(
            (o) => o !== l && !o.foreign && !ended(o.record.view.state) && o.record.view.task.kind !== 'check' && sameTarget(o.record.view.target, target) && sameDrawer(o) &&
              sideKind(o.record.view.task) === sideKind(request.task)
          )
    let before: Live<P, S>[] = []
    if (task.kind === 'redo' && task.fillFrom && libraryRuns(root).some((o) => isAssetLive(o) && sameTarget(o.record.view.target, target) &&
        (!ended(o.record.view.state) || o.record.view.decision === 'waiting'))) {
      await rm(folder, { recursive: true, force: true })
      if (aiDraft) await removeAiDraft(prepared.asset, target.stageId, runId)
      return refuse('이 동작의 실행이나 받기를 먼저 마쳐 주세요.')
    }
    const waiting = cleaning && request.task.kind === 'redo'
      ? libraryRuns(root).filter((old): old is AssetLive<P, S> =>
          isAssetLive(old) && sameTarget(old.record.view.target, target) && old.record.view.decision === 'waiting')
      : []
    if (waiting.some((old) => old.busy)) {
      await rm(folder, { recursive: true, force: true })
      if (aiDraft) await removeAiDraft(prepared.asset, target.stageId, runId)
      return refuse('이전 정리 결과를 처리하는 중입니다. 처리한 뒤 다시 실행해 주세요')
    }
    for (const old of waiting) old.busy = true
    try {
      try {
        await underClaims(target, async () => {
          // Picked in the same step that lists this run: of two starts that overlap, the later cuts the earlier.
          before = superseded()
          if (opts.bridge.serializePreparedRun) await writeJsonAtomic(join(folder, 'prepared.json'), opts.bridge.serializePreparedRun(prepared))
          await save(l)
          // review-runrace2 4: listed (and so started by the queue) only once its records are saved, so a failed save
          // never removes the folder of a run that is going.
          runs.set(runId, l)
        })
      } catch (error) {
        // review-runrace 9: a run whose record was not saved is not left queued in memory.
        runs.delete(runId)
        await Promise.allSettled([rm(folder, { recursive: true, force: true }), ...(aiDraft ? [removeAiDraft(prepared.asset, target.stageId, runId)] : [])])
        return refuse(errorText(error))
      }
      for (const old of waiting) await decide(old, 'discarded', '정리를 다시 요청해 이전 결과와 선택을 버렸습니다.')
    } finally {
      for (const old of waiting) old.busy = false
    }
    note(l, `실행 ${number}${josa(number, '을', '를')} 대기열에 넣었습니다.`)
    for (const o of before) await cancel(o.record.view.runId, REDO_CANCEL)
    const cut = before.map((o) => o.record.view.number)
    let message = cut.length > 0 ? `실행 ${cut.join(', ')}${josa(cut.at(-1)!, '을', '를')} 끊고 새로 시작합니다` : null
    emit(l)
    pump()
    // 칠한 곳 다시 그리기 keeps the candidate's own size, which agy's picture would not.
    const painted = request.task.kind === 'redo' && request.task.redo.kind === 'painted'
    if (request.withAgy && !companionOf && !painted && target.stageId === '01-design' && request.worker.type === 'cli' && request.worker.choice.tool !== 'agy') {
      const agy = await start({ ...request, target, withAgy: false, worker: { type: 'cli', choice: { tool: 'agy', account: null, model: null, effort: null } } }, runId)
      const said = agy.ok ? `agy에게도 시안을 요청했습니다(실행 ${agy.run?.number ?? '?'}).` : `agy에게는 시안을 요청하지 못했습니다: ${agy.error}`
      message = message ? `${message}. ${said}` : said
    }
    return { ok: true, run: l.record.view, message }
  }

  const startBodySketch = async (
    target: BodySketchRunTarget, task: BodySketchTask, choice?: BodySketchChoice
  ): Promise<RunActResult<RunView<BodySketchRunTarget>>> => {
    if (closing) return refuse('앱을 닫는 중입니다.')
    const worker = { type: 'cli', choice: { tool: 'codex', account: choice?.account ?? null, model: choice?.model ?? null, effort: choice?.effort ?? null } } as const
    const problem = modelProblem(worker.choice.model) ?? modelProblem(worker.choice.effort)
    if (problem) return refuse(problem)
    if (!Number.isInteger(task.count) || task.count < BODY_SKETCH_COUNT.min || task.count > BODY_SKETCH_COUNT.max) {
      return refuse(`후보 수는 ${BODY_SKETCH_COUNT.min}–${BODY_SKETCH_COUNT.max}장입니다`)
    }
    const root = resolve(target.root)
    const { sketchId } = target.bodySketch
    if (!(await readBodySketch(root, sketchId))) return refuse('몸 그림 요청을 찾지 못했습니다')
    await load(root)
    const reason = task.reason?.trim()
    const request: RunStartRequest<BodySketchRunTarget> = {
      target: { root, bodySketch: { sketchId } },
      task: { kind: 'bodySketch', count: task.count, request: task.request, ...(reason ? { reason } : {}) },
      worker,
      seenDraftHash: null
    }
    const runId = newRunId()
    const folder = runFolder(request.target, runId)
    const number = await nextNumber(root)
    mkdirSync(join(folder, 'work'), { recursive: true })
    const l = makeLive({ version: 1, view: queuedView(request, runId, number, null, []), request, aiDraft: null, fresh: false, candidateIds: [], owner }, folder)
    runs.set(runId, l)
    await save(l)
    note(l, `실행 ${number}${josa(number, '을', '를')} 대기열에 넣었습니다.`)
    emit(l)
    pump()
    return { ok: true, run: l.record.view, message: null }
  }

  const startValueRequest = async (
    target: ValueRequestRunTarget, task: ValueCandidatesTask, choice?: ValueRequestChoice
  ): Promise<RunActResult<RunView<ValueRequestRunTarget>>> => {
    if (closing) return refuse('앱을 닫는 중입니다.')
    const worker = { type: 'cli', choice: { tool: 'codex', account: choice?.account ?? null, model: choice?.model ?? null, effort: choice?.effort ?? null } } as const
    const problem = modelProblem(worker.choice.model) ?? modelProblem(worker.choice.effort)
    if (problem) return refuse(problem)
    if (task.count !== VALUE_CANDIDATE_COUNT) return refuse(`값 후보는 ${VALUE_CANDIDATE_COUNT}개씩 받습니다`)
    const root = resolve(target.root)
    const { requestId } = target.valueRequest
    const meta = await readValueRequest(root, requestId)
    if (!meta || meta.assetId !== target.valueRequest.assetId) return refuse('값 요청을 찾지 못했습니다')
    await load(root)
    const reason = task.reason?.trim()
    const request: RunStartRequest<ValueRequestRunTarget> = {
      target: { root, valueRequest: { requestId, assetId: meta.assetId } },
      task: { kind: 'valueCandidates', count: task.count, request: meta.request, ...(reason ? { reason } : {}), ...(task.from ? { from: task.from } : {}) },
      worker,
      seenDraftHash: null
    }
    const runId = newRunId()
    const folder = runFolder(request.target, runId)
    const number = await nextNumber(root)
    mkdirSync(join(folder, 'work'), { recursive: true })
    const l = makeLive({ version: 1, view: queuedView(request, runId, number, null, []), request, aiDraft: null, fresh: false, candidateIds: [], owner }, folder)
    runs.set(runId, l)
    await save(l)
    note(l, `실행 ${number}${josa(number, '을', '를')} 대기열에 넣었습니다.`)
    emit(l)
    pump()
    return { ok: true, run: l.record.view, message: null }
  }

  const retry = async (runId: string, root?: string): Promise<RunActResult<AnyRunView>> => {
    if (root) await load(root)
    const previous = runs.get(runId)?.record
    if (root && previous && resolve(previous.view.target.root) !== resolve(root)) return refuse('이 라이브러리의 실행이 아닙니다.')
    const effectReason = previous && isEffectFrameRun(previous.view) &&
      previous.view.task.kind === 'redo' && previous.view.task.redo.kind === 'reason'
    // Send the saved AI request again after failure or a stopped effect reason request.
    if (!previous || previous.view.worker.type !== 'cli' ||
      (previous.view.state !== 'failed' && !(previous.view.state === 'canceled' && (effectReason || previous.view.sheetRunId)))) {
      return refuse('다시 보낼 멈춘 실행을 찾지 못했습니다.')
    }
    if (retrying.has(runId)) return refuse('이 요청을 이미 다시 보내고 있습니다.')
    const { target: sketch, task: sketchTask } = previous.view
    if (sketchTask.kind === 'blocks') return refuse('덩어리 나누기에서 다시 요청해 주세요.')
    if (isBodySketchTarget(sketch)) {
      // A sketch keeps every run's pictures: retrying adds a run, it cuts nothing.
      if (sketchTask.kind !== 'bodySketch') return refuse('다시 보낼 몸 그림 요청을 찾지 못했습니다.')
      retrying.add(runId)
      try {
        const { account, model, effort } = previous.view.worker.choice
        return await startBodySketch(sketch, sketchTask, { account, model, effort })
      } finally {
        retrying.delete(runId)
      }
    }
    if (isValueRequestTarget(sketch)) {
      // Like a sketch: every run's candidates stay, retrying adds a run.
      if (sketchTask.kind !== 'valueCandidates') return refuse('다시 보낼 값 요청을 찾지 못했습니다.')
      retrying.add(runId)
      try {
        const { account, model, effort } = previous.view.worker.choice
        return await startValueRequest(sketch, sketchTask, { account, model, effort })
      } finally {
        retrying.delete(runId)
      }
    }
    const asset = assetRecord(previous)
    if (!asset) return refuse('다시 보낼 멈춘 실행을 찾지 못했습니다.')
    // A 둘 다 request is one batch (rooted at its first run): the other AI's runs in it do not count as more recent,
    // so each AI can be logged in to and retried in turn.
    const batchOf = (run: AnyRunView): string => run.companionOf ?? run.runId
    const toolOf = (run: AnyRunView): string => run.worker.type === 'cli' ? run.worker.choice.tool : run.worker.type
    // The app's own check, finished beside a failed AI review, is no newer request for that review.
    const ownCheck = (run: AnyRunView): boolean => run.task.kind === 'check' && run.worker.type === 'app'
    const inBatch = libraryRuns(previous.view.target.root).some(({ record }) => record.view.companionOf === previous.view.runId) || !!previous.view.companionOf
    if (libraryRuns(previous.view.target.root).some(({ record }) =>
      !(inBatch && batchOf(record.view) === batchOf(previous.view) && toolOf(record.view) !== toolOf(previous.view)) &&
      sameTarget(record.view.target, previous.view.target) && (!ended(record.view.state) ||
        (record.view.number > previous.view.number && record.view.task.kind === previous.view.task.kind && !ownCheck(record.view)))
    )) return refuse('이 단계에 더 최근 요청이 있습니다. 그 실행을 확인해 주세요.')
    retrying.add(runId)
    try {
      // A retried run asks its own AI again; the other one of a 둘 다 request has its own result.
      const { withAgy: _both, ...again } = asset.request
      if (effectReason) again.worker = previous.view.worker
      if (again.task.kind === 'redo' && isMotionStage(again.target.stageId)) {
        const choice = previous.view.worker.choice
        again.worker = { type: 'cli', choice: { ...choice, effort: runEffort(choice) } }
      }
      const { sheetRunId } = previous.view
      const sheetFrom = sheetRunId ? runs.get(sheetRunId) : undefined
      if (sheetRunId && (!sheetFrom || sheetFrom.record.view.sheetRunId !== sheetRunId ||
        !sameTarget(sheetFrom.record.view.target, previous.view.target))) {
        return refuse('저장한 시트의 원래 실행을 찾지 못했습니다. 그림을 새로 만들어 주세요.')
      }
      return await start({ ...again, target: { ...again.target, rigConfiguration: (isAssetRun(previous.view) ? previous.view.target.rigConfiguration : undefined) ?? 1 } }, inBatch ? batchOf(previous.view) : undefined, sheetFrom)
    } finally {
      retrying.delete(runId)
    }
  }

  /**
   * A run beside the stage's own work: 06's 몸 틀 초안 (M12d) and the 모형's AI 동작 초안 (W55b). A new one cuts only an
   * earlier one of its kind, so a stage run and a side run of the same stage go on together.
   */
  // W56a: a 기본 동작's after-review (poseNote) neither cuts nor is cut by the motion's build runs.
  const sideKind = (task: RunTask): string => task.kind === 'blocks' || task.kind === 'body' || task.kind === 'motionDraft' || task.kind === 'poseNote' ? task.kind : 'stage'

  const sameTarget = (a: AnyRunTarget, b: AnyRunTarget, anyConfiguration = false): boolean => {
    if (resolve(a.root) !== resolve(b.root)) return false
    if (isBodySketchTarget(a) || isBodySketchTarget(b)) {
      return isBodySketchTarget(a) && isBodySketchTarget(b) && a.bodySketch.sketchId === b.bodySketch.sketchId
    }
    if (isValueRequestTarget(a) || isValueRequestTarget(b)) {
      return isValueRequestTarget(a) && isValueRequestTarget(b) && a.valueRequest.requestId === b.valueRequest.requestId
    }
    return a.assetId === b.assetId && a.stageId === b.stageId &&
      (anyConfiguration || (a.rigConfiguration ?? 1) === (b.rigConfiguration ?? 1))
  }

  const methodPython = async (): Promise<string | undefined> => (await opts.bridge.tileWorkspaceOptions?.())?.pythonPath

  /** W175: a method's picture painted on the game's grid, in the run folder. */
  const directMethod = async (l: Live<P, S>, method: MethodRecord): Promise<StageCli> => {
    if (!isAssetLive(l)) throw new Error('실행 대상을 알 수 없습니다.')
    const { view } = l.record
    const asset = await openTarget(view.target)
    const { runs } = registeredRuns(asset, method.id)
    if (!runs.direct) throw new Error('이 그림 방식에는 격자에 그리는 실행이 없습니다.')
    return runs.direct({ ...methodContext(asset, view, l.workDir, method), scope: method.scope, pythonPath: await methodPython() })
  }

  const launch = async (l: Live<P, S>): Promise<void> => {
    await save(l)
    emit(l)
    const { target } = l.record.view
    if (isBodySketchTarget(target)) return launchSketch(l, target)
    if (isValueRequestTarget(target)) return launchValues(l, target)
    if (!isAssetLive(l)) throw new Error('실행 대상을 알 수 없습니다.')
    const { view, request, method } = l.record
    if (request.task.kind === 'blocks' && request.worker.type === 'cli') {
      const prompt = await launchBlockJob(await openTarget(view.target), request.task.job, l.workDir)
      if (l.cancelRequested) return finishCanceled(l)
      const { choice } = request.worker
      return runCli(l, choice, { prompt, cwd: l.workDir, mcpUrl: '', token: '', write: [l.workDir], commands: [],
        design: false, standalone: true, blocks: true, choice }, null)
    }
    const prepared = method ? null : await preparedOf(l)
    if (l.cancelRequested) return finishCanceled(l)
    if (request.worker.type === 'app') {
      if (!prepared) throw new Error('실행할 단계 정보가 없습니다.')
      return runScript(l, prepared)
    }
    let { choice } = request.worker
    if (prepared && request.task.kind === 'stage' && request.task.polish) return launchPolish(l, prepared, choice)
    const { process } = l
    const design = view.target.stageId === '01-design' && request.task.kind !== 'check' && opts.bridge.prepareDesignRun
    const designRun = method?.direct ? null : method?.generation ? { ...method.generation, prompt: method.prompt } : design && prepared ? await design(prepared, l.workDir) : null
    const directDesign = !!(designRun && 'direct' in designRun && designRun.direct)
    const stageCli: StageCli | undefined = method?.direct ? await directMethod(l, method) : directDesign && designRun
      ? { ...designRun, write: true } : prepared ? await opts.bridge.prepareStageCli?.(prepared, l.workDir) : null
    l.pixelAi = stageCli?.alsoNeeds
    if (stageCli?.direct) {
      choice = directChoice(choice)
      l.record.view = { ...l.record.view, worker: { type: 'cli', choice } }
    }
    if (l.cancelRequested) return finishCanceled(l)
    if (view.task.kind === 'redo' && view.task.fillFrom) return completeCli(l, null)
    if (view.sheetRunId) {
      const source = runs.get(view.sheetRunId)
      if (!source) throw new Error('저장한 시트의 원래 실행을 찾지 못했습니다.')
      await copyFile(sheetPath(source), sheetPath(l))
      if (l.cancelRequested) return finishCanceled(l)
      return completeCli(l, null)
    }
    const { task, editorSelection } = request
    const standalone = !!stageCli && !stageCli.withMcp
    if (editorSelection && standalone) throw new Error('이 단계에서는 고른 칸을 다시 요청할 수 없습니다')
    if (method) {
      process.token = issueMethodKey(l, method).token
    } else if (prepared && 'poseRun' in prepared && prepared.poseRun) {
      process.token = opts.keys.issue({
        runId: view.runId, libraryRoot: view.target.root, assets: [], stageId: MANNEQUIN_LIBRARY_KEY,
        permission: 'edit', mannequinDoc: { kind: 'motion', id: prepared.poseRun.base.id, poseRun: prepared.poseRun }
      }).token
    } else if (!standalone && prepared) {
      const cuts = editorSelection ? [editorSelection.frameId]
        : task.kind === 'redo' && task.redo.kind === 'cuts' ? task.redo.frameIds : prepared.editableCuts
      const scope = editorSelection && task.kind === 'redo' && task.redo.kind === 'painted'
        ? { cells: true, finish: null, durations: false, painted: task.redo.cells, layerId: editorSelection.layerId }
        : prepared.scope
      process.token = opts.keys.issue({
        runId: view.runId,
        libraryRoot: view.target.root,
        assets: [view.target.assetId],
        stageId: view.target.stageId,
        permission: l.record.aiDraft || prepared.bodyPlan ? 'edit' : 'read',
        ...(l.record.aiDraft ? { aiDraft: l.record.aiDraft } : {}),
        ...(prepared.bodyPlan ? { bodyPlan: { id: prepared.bodyPlan, assetId: view.target.assetId } } : {}),
        ...(scope ? { scope } : {}),
        ...(cuts ? { cuts } : {}),
        ...(task.kind === 'stage' && task.rig ? { parts: task.rig.parts } : {})
      }).token
    }
    if (designRun) {
      const referenceNotice = 'notice' in designRun ? designRun.notice : undefined
      if (referenceNotice) note(l, referenceNotice)
      l.record.view = { ...l.record.view, progress: {
        ...l.record.view.progress, done: 0, total: designRun.count, ...(referenceNotice && { referenceNotice })
      } }
    }
    const prompt = [stageCli?.prompt ?? method?.prompt ?? designRun?.prompt ?? prepared?.prompt ?? '']
    // Design redraws already get their exact area in painted-mask.png.
    if (task.kind === 'redo' && task.redo.kind === 'painted' && !designRun) {
      prompt.push(await paintedArea(task.redo.cells, l.workDir))
    }
    if (editorSelection) prompt.push(`컷 ID ${editorSelection.frameId}, 레이어 ID ${editorSelection.layerId}를 사용하세요.`)
    const references = prepared && !standalone && !designRun && (choice.tool === 'codex' || choice.tool === 'claude')
      ? await opts.bridge.regionReferenceImages?.(prepared, l.workDir) : undefined
    if (references?.length) prompt.push(references.length === 2
      ? '첫째 첨부는 생김새를 참고할 전체 시안입니다. 둘째 첨부는 고른 칸에 해당하는 원본 부분을 확대한 그림입니다.'
      : '첨부한 전체 시안에서 고른 곳의 생김새를 참고하세요.')
    const command = stageCli?.command ?? designRun?.command
    const spec: LaunchSpec = {
      prompt: prompt.join('\n\n'),
      cwd: l.workDir,
      mcpUrl: standalone ? '' : await opts.mcpUrl(),
      token: process.token ?? '',
      write: designRun || stageCli?.write ? [l.workDir] : [],
      commands: command ? [command] : [],
      design: designRun !== null && !directDesign,
      draws: designRun?.draws ?? designRun?.count ?? stageCli?.draws,
      standalone,
      imagesOnly: stageCli?.imagesOnly,
      textOnly: stageCli?.textOnly,
      direct: stageCli?.direct,
      images: method?.generation?.images ?? stageCli?.images ?? (designRun && 'images' in designRun ? designRun.images : undefined),
      ...(references?.length ? { images: [...references, ...(stageCli?.images ?? [])], attachImages: true } : {}),
      methodRun: !!method,
      choice
    }
    return runCli(l, choice, spec, stageCli ?? null)
  }

  /** M28: a body sketch run: Codex alone, no aixel tools, writing only in its own folder (설계 3절 「실행 자리」). */
  const launchSketch = async (l: Live<P, S>, target: BodySketchRunTarget): Promise<void> => {
    const { task, worker } = l.record.request
    if (task.kind !== 'bodySketch' || worker.type !== 'cli' || worker.choice.tool !== 'codex') throw new Error('몸 그림은 Codex로만 그립니다.')
    const meta = await readBodySketch(target.root, target.bodySketch.sketchId)
    if (!meta) throw new Error('몸 그림 요청을 찾지 못했습니다.')
    const resourceRoot = await opts.bridge.methodResourceRoot?.() ?? process.cwd()
    const prompt = await bodySketchPrompt(resourceRoot, meta, task, l.workDir)
    await writeFileAtomic(join(l.workDir, 'prompt.txt'), `${prompt}\n`)
    if (l.cancelRequested) return finishCanceled(l)
    l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done: 0, total: task.count } }
    return runCli(l, worker.choice, {
      prompt, cwd: l.workDir, mcpUrl: '', token: '', write: [l.workDir], commands: [], design: true,
      draws: task.count * 2, standalone: true, sketch: true, choice: worker.choice
    }, null)
  }

  /** M33c: a value request run: Codex alone, no aixel tools, no pictures, writing only in its own folder. */
  const launchValues = async (l: Live<P, S>, target: ValueRequestRunTarget): Promise<void> => {
    const { task, worker } = l.record.request
    if (task.kind !== 'valueCandidates' || worker.type !== 'cli' || worker.choice.tool !== 'codex') throw new Error('값 후보는 Codex로만 받습니다.')
    const meta = await readValueRequest(target.root, target.valueRequest.requestId)
    if (!meta) throw new Error('값 요청을 찾지 못했습니다.')
    const from = task.from ? await readValueCandidate(target.root, meta, task.from) : null
    if (task.from && !from) throw new Error('다시 요청할 후보를 읽지 못했습니다.')
    const resourceRoot = await opts.bridge.methodResourceRoot?.() ?? process.cwd()
    const prompt = await valueRequestPrompt(resourceRoot, meta, task, l.workDir, from)
    await writeFileAtomic(join(l.workDir, 'prompt.txt'), `${prompt}\n`)
    if (l.cancelRequested) return finishCanceled(l)
    l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done: 0, total: task.count } }
    return runCli(l, worker.choice, {
      prompt, cwd: l.workDir, mcpUrl: '', token: '', write: [l.workDir], commands: [], design: false,
      standalone: true, values: true, choice: worker.choice
    }, null)
  }

  type StageCli = Awaited<ReturnType<NonNullable<StageBridge<P, S>['prepareStageCli']>>>

  /** Starts the CLI with its account and keeps its process (two in a row for a repeated or grouped review). */
  const runCli = async (l: Live<P, S>, choice: RunChoice, spec: LaunchSpec, stageCli: StageCli): Promise<void> => {
    const tool = TOOL_SPECS[choice.tool]
    const { process, output, tool: toolState } = l
    const located = await findTool(choice.tool, opts.toolPaths?.[choice.tool] ?? null)
    if ('problem' in located) return finishFailed(l, located.problem, null, located.code)
    const next = l.pixelAi ? await findTool(l.pixelAi.tool) : null
    if (next && 'problem' in next) return finishFailed(l, next.problem, null, next.code, undefined, l.pixelAi)
    let env = await toolEnv(located.path)
    try {
      env = withAccount(choice.tool, choice.account, env)
    } catch (error) {
      return finishFailed(l, errorText(error), null, 'account-unavailable')
    }
    const accountVariable = ACCOUNT_ENV[choice.tool]
    const accountOverride = accountVariable && env[accountVariable]
    if (accountOverride) l.record.view = { ...l.record.view, accountOverride }
    const problem = tool.prepare(spec, env, toolState)
    if (problem) return finishFailed(l, problem, null)
    if (choice.tool === 'codex' && spec.standalone && spec.imagesOnly && !l.cancelRequested) {
      const abort = new AbortController()
      process.abort = abort
      try {
        spec.disabledMcpServers = await codexReviewServers(located.path, spec.cwd, env, abort.signal)
      } catch (error) {
        if (!l.cancelRequested) return finishFailed(l, errorText(error), null)
      } finally {
        process.abort = null
      }
    }
    const stdin = choice.tool === 'claude' && spec.attachImages
      ? claudeImageTurn(spec.prompt, await Promise.all((spec.images ?? []).map((file) => readFile(file)))) : null
    const groupReviews = stageCli?.reviewGroups?.flatMap((group) => [group, group])
    const answers: (string | null)[] = []
    const { agy } = toolState
    if (l.cancelRequested) return finishCanceled(l)
    let session: string | undefined
    const startProcess = (first?: string | null): void => {
      clearTimeout(process.killTimer ?? undefined)
      process.killTimer = null
      Object.assign(output, { end: null, lastError: null, lastStderr: null, spawnError: null })
      const reviewRetry = stageCli?.reviewRetry
      if (stageCli?.repeatOnce || reviewRetry) {
        const number = reviewRetry ?? (first === undefined ? 1 : 2)
        l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done: reviewRetry || first !== undefined ? 1 : 0, total: 2 } }
        note(l, `${number === 1 ? '첫 번째' : '두 번째'} 그림 검토를 시작합니다.`)
      }
      const group = groupReviews?.[answers.length]
      if (group && groupReviews) {
        l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done: answers.length, total: groupReviews.length } }
        note(l, `부위 그림 검토 ${answers.length + 1}/${groupReviews.length}`)
      }
      const shown = group ? { ...spec, ...group } : spec
      const looking: Looking | null = shown.imagesOnly
        ? { images: (shown.images ?? []).map((file) => resolve(l.workDir, file)), opened: new Set(), failed: new Map() }
        : null
      toolState.looking = looking
      const args = tool.args(shown)
      // A picture agy writes is newer than this (a second's slack for the file system's clock).
      if (agy) agy.since = Date.now() - 1000
      // Planned motions have their own reporting-only limit, even when agy expects one output sheet.
      const fixedLimit = stageCli?.generationLimit === undefined ? spec.draws : undefined
      const limit = fixedLimit ?? stageCli?.generationLimit
      const drawings = generationReader(choice.tool, env, fixedLimit, stageCli?.generationLimit)
      l.codexPictures = drawings.pictures
      const child = spawn(located.path, args, { cwd: l.workDir, env, detached: true, stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
      if (stdin) {
        // A CLI can exit before reading stdin, e.g. if its account has expired.
        child.stdin?.on('error', (error) => { output.lastError = error.message })
        child.stdin?.end(stdin)
      }
      process.child = child
      const showReconnect = (reconnecting: boolean): boolean => {
        if (Boolean(l.record.view.progress.reconnecting) === reconnecting) return false
        l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, reconnecting: reconnecting || undefined } }
        return true
      }
      const reconnect = watchCodexReconnect(({ issue, message }) => {
        if (l.cancelRequested || output.end?.forced) return
        reconnect.clear()
        output.end = { ok: false, message, forced: true, codexIssue: issue }
        if (process.token) void opts.keys.seal(process.token)
        terminate(l)
      }, opts.codexReconnectMs)
      const finish = (): void => {
        if (process.child !== child) return
        if (process.killTimer) signalGroup(child, 'SIGKILL')
        const pending = reconnect.pending()
        if (pending && !output.end) {
          if (pending.issue !== 'reconnectTimeout') output.end = { ok: false, message: pending.message, codexIssue: pending.issue }
          else output.lastError ??= pending.message
        }
        reconnect.clear()
        showReconnect(false)
        if (groupReviews && answers.length < groupReviews.length - 1) {
          void finishProcess(l, choice.tool, drawings.completed, (answer) => {
            answers.push(answer)
            startProcess()
          })
          return
        }
        const repeat = stageCli?.repeatOnce && first === undefined ? async (answer: string | null) => {
          await stageCli.saveFirstReview?.(answer, () => {
            if (l.cancelRequested) throw new Error('취소한 실행의 결과는 받지 않습니다')
          })
          if (l.cancelRequested) return finishCanceled(l)
          startProcess(answer)
        } : stageCli?.followUp && !l.mending ? async (answer: string | null) => {
          note(l, '그린 컷을 재는 중')
          emit(l)
          const prompt = await stageCli.followUp!()
          if (!prompt || !session) return false
          const drawn = join(l.workDir, 'out-first')
          await cp(join(l.workDir, 'out'), drawn, { recursive: true })
          if (l.cancelRequested) return false
          l.mending = { answer, drawn }
          note(l, '어긋난 컷을 고쳐 그리게 합니다.')
          Object.assign(spec, { prompt, resume: session, images: undefined })
          startProcess()
          return true
        } : undefined
        void finishProcess(l, choice.tool, drawings.completed, repeat,
          groupReviews ? JSON.stringify(answers) : first, groupReviews?.length, stageCli?.reviewRetry)
      }
      const generationCommand = (limit ? stageCli?.command : undefined) ?? spec.commands.find(([file]) => file && basename(file) === 'gen.sh')
      const read = createLineReader(choice.tool, generationCommand)
      const effort = runEffort(choice)
      const what = [choice.account && `계정 ${choice.account}`, choice.model && `모델 ${choice.model}`, effort && `깊이 ${effort}`].filter(Boolean).join(' · ')
      note(l, `${RUN_TOOL_LABELS[choice.tool]}를 시작합니다.${what ? ` (${what})` : ''}`)
      if (fixedLimit && choice.tool === 'claude') note(l, claudeLimit)
      emit(l)
      splitLines(child.stdout!, (line) => {
        writeOutput(l, line)
        let changed = false
        const events = read(line)
        if (spec.design && !output.imageModeration && events.some(({ error, end }) => error !== undefined || end?.ok === false) &&
            imageModerationBlocked(line)) output.imageModeration = line
        for (const e of events) {
          const generation = drawings.read(e)
          if (generation) {
            l.observedGeneration = generation
            if (drawings.exceeded && !l.cancelRequested) {
              l.record.view.progress.generationNotice = `요청 ${generation.limit}장 · ${generationWarning(generation)}`
            }
            saveGeneration(l)
          }
          if (e.session) {
            agy?.sessions.add(e.session)
            session ??= e.session
          }
          if (drawings.exceeded && !l.cancelRequested && !output.end?.forced) {
            reconnect.clear()
            const message = generationStop
            output.end = { ok: true, message, forced: true }
            note(l, message)
            if (process.token) void opts.keys.seal(process.token)
            terminate(l)
          }
          if (e.end && !output.end?.forced) {
            output.end = e.end
            if (l.cancelRequested && !l.record.view.lateResultRefused) {
              l.record.view = { ...l.record.view, lateResultRefused: true }
              note(l, '취소한 뒤에 온 결과라 받지 않았습니다.')
            }
          }
          if (e.error) output.lastError = e.error
          if (!l.cancelRequested && !output.end?.forced) {
            reconnect.read(e)
            changed = showReconnect(Boolean(reconnect.pending())) || changed
          }
          if (e.opened && looking) {
            const file = resolve(l.workDir, e.opened)
            looking.opened.add(file)
            looking.failed.delete(file)
          }
          if (e.readFailed) looking?.failed.set(resolve(l.workDir, e.readFailed.path), e.readFailed.error)
          if (e.denied) addRefused(l, `권한 없음: ${e.denied}`)
          if (e.activity) {
            note(l, e.activity)
            changed = true
          }
        }
        if (changed && !ended(l.record.view.state)) emit(l)
      })
      splitLines(child.stderr!, (line) => {
        writeOutput(l, `[stderr] ${line}`)
        const stderr = line.trim()
        if (stderr) output.lastStderr = oneLine(line, 300)
        const refused = choice.tool === 'codex' && pictureRefusedBriefly(stderr) ? drawings.refuse() : undefined
        if (refused) {
          l.observedGeneration = refused
          note(l, '이미지 서버가 바빠 그림 요청 하나를 거절했습니다. 거절된 요청은 그린 장수로 세지 않습니다.')
          saveGeneration(l)
        }
        if (spec.design && !output.imageModeration && imageModerationBlocked(stderr)) output.imageModeration = stderr
        const stop = tool.stopOnStderr
        if (output.end?.forced || !stop?.pattern.test(stderr)) return
        output.end = { ok: false, message: stop.detail, forced: true }
        note(l, stop.activity)
        terminate(l)
      })
      child.on('error', (error: NodeJS.ErrnoException) => {
        output.spawnError = `${located.path}을(를) 실행하지 못했습니다${error.code ? ` (${error.code})` : ''}: ${error.message}`
        if (child.pid === undefined) finish()
      })
      // Anything the CLI left running in its group would keep the pipes open.
      child.on('exit', () => terminate(l))
      child.on('close', finish)
    }
    startProcess()
  }

  const addRefused = (l: Live<P, S>, text: string): void => {
    if (l.record.view.refused.length >= REFUSED_MAX) return
    l.record.view = { ...l.record.view, refused: [...l.record.view.refused, oneLine(text, 200)] }
  }

  /**
   * Issue 59: the failure the run already had when a cancel came, as `finishProcess` reads it: a spawn error, an error
   * end, or an exit with an error code or a signal (after a success report too), unless it stopped at the picture limit.
   */
  const failureBeforeCancel = (l: Live<P, S>): Live<P, S>['failedBeforeCancel'] => {
    const { end, spawnError } = l.output
    const code = l.process.child?.exitCode ?? null
    const signal = l.process.child?.signalCode ?? null
    const failingExit = (signal !== null || (code !== null && code !== 0)) && !(end?.ok && end.forced)
    return spawnError || end?.ok === false || failingExit ? { end, code, signal } : undefined
  }
  /** A cancel wins over the result, unless the run had already failed: then its reason stays. */
  const canceledFirst = (l: Live<P, S>): boolean => l.cancelRequested && !l.failedBeforeCancel

  /** review-runexit 1: writes an unsaved ending to ending.json, trying again a few times, so the next start can close it. */
  const backUpEnding = async (l: Live<P, S>): Promise<void> => {
    for (let tries = 1; ; tries++) {
      try {
        await writeJsonAtomic(join(l.folder, 'ending.json'), l.ending)
        l.saveFailed = 'backed-up'
        return
      } catch (error) {
        if (tries >= ENDING_TRIES) throw error
        await sleep(ENDING_RETRY_MS)
      }
    }
  }

  const terminate = (l: Live<P, S>): void => {
    const child = l.process.child
    if (!child) return
    signalGroup(child, 'SIGTERM')
    l.process.killTimer ??= setTimeout(() => signalGroup(child, 'SIGKILL'), grace)
  }

  const cleanupJudge = (l: Live<P, S>, choice: Omit<RunChoice, 'tool'>, signal: AbortSignal) =>
    codexCleanupJudge(choice, l.workDir, {
      path: opts.toolPaths?.codex, signal, grace,
      started(child, account) {
        l.process.child = child
        if (account) l.record.view = { ...l.record.view, accountOverride: account }
      },
      ended() {
        clearTimeout(l.process.killTimer ?? undefined)
        l.process.killTimer = null
        l.process.child = null
      },
      output: (line) => writeOutput(l, line)
    })

  const launchPolish = async (l: AssetLive<P, S>, prepared: P, choice: RunChoice): Promise<void> => {
    const { view } = l.record
    const run = opts.bridge.polishMotion
    if (!run || !l.record.aiDraft) return finishFailed(l, '다듬을 동작 초안이 없습니다.', null)
    const abort = new AbortController()
    l.process.abort = abort
    const { signal } = abort
    try {
      const url = await opts.mcpUrl()
      const document = await run(prepared, {
        keys: opts.keys, signal, runId: view.runId, folder: l.workDir,
        edit: async ({ token, cwd, prompt, images }) => {
          const edit = pictureRun(choice, cwd, { signal, grace, path: opts.toolPaths?.[choice.tool],
            pixelization: { url, token, timeoutSeconds: pixelize.timeoutSeconds } }, false)
          await edit({ prompt, images })
        },
        progress: (done, total) => {
          note(l, `다듬는 중 ${done}/${total}`)
          l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done, total } }
          emit(l)
        }
      })
      signal.throwIfAborted()
      const store = openAiDraft(prepared.asset, view.target.stageId, view.runId)
      const draft = await store.readDraft()
      await store.replaceDraft(document, `run:${view.runId}`, { inputs: prepared.inputs ?? [], startedFrom: null, runId: view.runId },
        draft, () => signal.throwIfAborted())
      if (l.cancelRequested) return finishCanceled(l)
      await finishDone(l, '다듬은 컷을 비교하고 받아 주세요.', 'waiting')
    } catch (error) {
      if (l.cancelRequested) return finishCanceled(l)
      await finishFailed(l, '동작을 다듬지 못했습니다.', errorText(error), errorCodeFor(error, 'unknown'))
    }
  }

  const runScript = async (l: Live<P, S>, prepared: P): Promise<void> => {
    const run = opts.bridge.runPixelStage
    if (!run) return finishFailed(l, '단계 스크립트를 돌릴 단계 정보가 없습니다', null)
    const abort = new AbortController()
    l.process.abort = abort
    note(l, `단계 스크립트를 시작합니다: ${l.record.request.worker.type === 'app' ? l.record.request.worker.name : ''}`)
    emit(l)
    try {
      const task = l.record.request.task
      const options = {
        signal: abort.signal,
        cleanupJudge: task.kind === 'redo' && task.cleanupAi ? cleanupJudge(l, task.cleanupAi, abort.signal) : undefined,
        cleanupDiagnostic: (error: unknown) => writeOutput(l, `[cleanup] ${errorText(error)}`),
        progress: (line: string, done: number | null, total: number | null) => {
          note(l, line)
          l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done, total } }
          emit(l)
        }
      }
      const result = await run(prepared, l.workDir, options)
      if (l.cancelRequested) return finishCanceled(l, true)
      l.scriptResult = result
      await writeJsonAtomic(join(l.workDir, 'result.json'), result)
      // A check (다시 검사) makes no picture: nothing waits to be accepted.
      if (l.record.request.task.kind === 'check') await finishDone(l, '검사를 다시 했습니다.', 'accepted')
      else if (result.keptDraft) await finishFailed(l, '요청한 변형 수를 채우지 못해 작업본을 그대로 두었습니다.', null, 'variants-short')
      else {
        const review = scriptCleanupReview(result)
        const message = review?.ai.status === 'unavailable' ? 'AI 판단을 받지 못했습니다.'
          : review ? (review.plan.candidates.length ? '확인할 후보가 있습니다.' : '확인할 후보가 없습니다.')
          : '단계 스크립트가 끝났습니다.'
        await finishDone(l, message, 'waiting')
      }
    } catch (error) {
      if (l.cancelRequested) return finishCanceled(l)
      if (l.record.request.task.kind === 'check' && checkSuperseded(errorText(error))) {
        l.record.view = { ...l.record.view, cancelReason: '작업본이 바뀌어 이전 검사를 버렸습니다' }
        return finishCanceled(l)
      }
      await finishFailed(l, '단계 스크립트가 실패했습니다.', errorText(error), errorCodeFor(error, 'unknown'))
    }
  }

  // ---------- ending ----------

  const cutKey = async (l: Live<P, S>): Promise<void> => {
    if (l.process.token) await opts.keys.revoke(l.process.token)
  }

  const publishClosed = (l: Live<P, S>): void => {
    emit(l)
    l.resolveEnded()
    pump()
  }

  const close = async (l: Live<P, S>, patch: Partial<RunView>, line: string): Promise<void> => {
    if (l.process.killTimer) clearTimeout(l.process.killTimer)
    clearTimeout(l.generationRetry)
    l.process.abort = null
    if (l.ending || ended(l.record.view.state)) return
    // The running view keeps its queue slot until the terminal snapshot reaches disk.
    const endedAt = now()
    const progress = {
      ...onDisk(l.record.view.progress, l.observedGeneration), lastLine: oneLine(line, 300), lastLineAt: endedAt
    }
    const terminal: RunRecord = {
      ...l.record, view: { ...l.record.view, stopping: false, ahead: null, endedAt, progress, ...patch }
    }
    l.ending = terminal
    try {
      await save(l, terminal)
    } catch (error) {
      // A restart must distinguish a finished result from an interrupted worker.
      const backedUp = await writeJsonAtomic(join(l.folder, 'ending.json'), terminal).then(() => true, () => false)
      note(l, `종료 기록을 저장하지 못했습니다. ${backedUp ? '다시 열면 저장을 재시도합니다.' : '복구 기록도 저장하지 못했습니다.'} ${errorText(error)}`)
      l.saveFailed = backedUp ? 'backed-up' : 'unsaved'
      l.onSaveFailed?.()
      emit(l)
      return
    }
    l.record = terminal
    l.ending = undefined
    note(l, line, endedAt)
    // A listener may decide immediately. finishProcess publishes after it releases the lock.
    if (!l.busy) publishClosed(l)
  }

  const finishFailed = async (l: Live<P, S>, reason: string, detail: string | null, code: ErrorCode = errorCodeFor(`${reason}\n${detail ?? ''}`, 'unknown', l.record.view.worker.type === 'cli' ? l.record.view.worker.choice.tool : undefined), codexIssue?: RunCodexIssue, stopped?: RunChoice): Promise<void> => {
    if (l.ending || ended(l.record.view.state)) return
    if (canceledFirst(l)) return finishCanceled(l)
    const { end, lastError, lastStderr, imageModeration } = l.output
    const filtered = isAssetLive(l) && l.record.view.target.stageId === '01-design' && l.record.request.task.kind !== 'check' &&
      (!!imageModeration || (code === 'result-missing' && savedImageModerationBlocked(detail ?? '')) ||
        [detail, end?.message, lastError, lastStderr].some((raw) => !!raw && imageModerationBlocked(raw)))
    await cutKey(l)
    await dropAiDraft(l)
    if (canceledFirst(l)) return finishCanceled(l)
    const phase = l.record.view.progress.lastLine
    if (l.record.view.sheetRunId && phase?.startsWith(PLAN_PIXEL_PHASE) && detail) detail = `${phase.slice(PLAN_PIXEL_PHASE.length)} · ${detail}`
    const pixelAi = stopped ?? (phase?.startsWith(PLAN_PIXEL_PHASE) &&
      (TOOL_ERROR_CODES.has(code) || runNeedsLogin({ ...l.record.view, state: 'failed', failure: { reason, detail } })) ? l.pixelAi : undefined)
    await close(l, { state: 'failed', failure: { reason, detail, code, ...(pixelAi && { ai: stoppedAi(pixelAi) }), ...(filtered ? { imageModeration: true } : {}),
      ...(code === 'pose-refused' ? { kind: code } : {}), ...(codexIssue ? { codexIssue } : {}) } }, `종료: 실패 · ${reason}${detail ? ` (${oneLine(detail, 200)})` : ''}`)
  }

  const finishCanceled = async (l: Live<P, S>, late = false): Promise<void> => {
    if (l.ending || ended(l.record.view.state)) return
    await cutKey(l)
    await dropAiDraft(l)
    const lateResultRefused = l.record.view.lateResultRefused || late
    await close(l, { state: 'canceled', lateResultRefused }, `종료: 취소 · ${l.record.view.cancelReason ?? USER_CANCEL} · 작업본은 그대로입니다`)
  }

  const finishDone = async (l: Live<P, S>, message: string | null, decision: 'waiting' | 'accepted'): Promise<void> => {
    const { progress } = l.record.view
    const { done, total } = progress
    if (isAssetLive(l) && l.record.view.target.stageId === '01-design' && total && done !== null &&
        (done < total || l.output.end?.forced)) {
      const reason = message?.trim() || '도구가 나머지 시안을 저장하지 않았고 이유를 남기지 않았습니다.'
      progress.designNotice = `요청 ${total}장 중 ${done}장 · ${oneLine(reason, 300)}`
    }
    await close(l, { state: 'done', message, decision }, `종료: 끝남${message ? ` · ${oneLine(message, 200)}` : ''}`)
  }

  const finishWithoutCandidates = async (
    l: Live<P, S>, tool: RunTool, kind: '시안' | '몸 그림' | '그림 후보' | '값 후보', answer: string | null, generations = 0
  ): Promise<void> => {
    const values = kind === '값 후보'
    const out = join(l.workDir, 'out')
    const files = await exists(out) ? await readdir(out, { withFileTypes: true }) : []
    const extension = values ? '.json' : '.png'
    const written = files.some((file) => file.isFile() && extname(file.name).toLowerCase() === extension)
    const label = RUN_TOOL_LABELS[tool]
    const missingCandidate = `등록할 ${kind}${kind.endsWith('후보') ? '가' : '이'} 없습니다.`
    let reason = values ? `${label}의 값 후보 파일이 없습니다.` : `${label}의 그림 생성이 확인되지 않았습니다.`
    if (written) reason = `${label} 실행에 ${values ? '값 파일' : '그림 파일'}이 남았지만 ${missingCandidate}`
    else if (!values && generations > 0) {
      reason = `${label}의 그림 생성 ${tool === 'claude' ? '명령은' : '도구는'} 완료됐지만 ${missingCandidate}`
    }
    const missing = `실행 폴더의 out에 등록할 후보 파일(${values ? 'JSON' : 'PNG'})이 없습니다.`
    await finishFailed(l, reason, oneLine(answer?.trim() || missing, 350), 'result-missing')
  }

  /** M28: the sketch's pictures stay in the run folder; the screen reads them as candidates (no AI draft to take). */
  const finishSketch = async (l: Live<P, S>, tool: RunTool, answer: string | null, generations: number): Promise<void> => {
    const { task } = l.record.request
    const made = task.kind === 'bodySketch' ? await sketchOutputCount(join(l.workDir, 'out'), task.count) : 0
    if (made === 0) return finishWithoutCandidates(l, tool, '몸 그림', answer, generations)
    if (l.cancelRequested) return finishCanceled(l)
    if (task.kind === 'bodySketch' && made < task.count) {
      const { progress } = l.record.view
      const reason = progress.generationNotice ?? oneLine(answer?.trim() || '도구가 나머지 그림을 저장하지 않았습니다.', 300)
      progress.generationNotice = `몸 그림 후보 ${task.count}개 중 ${made}개 · ${reason}`
    }
    l.record.candidateIds = Array.from({ length: made }, (_, i) => candidateId(l.record.view.runId, i + 1))
    l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done: made } }
    await finishDone(l, answer, 'accepted')
  }

  /** M33c: the candidates stay in the run folder; the value editor reads them (no AI draft to take). */
  const finishValues = async (l: Live<P, S>, tool: RunTool, answer: string | null): Promise<void> => {
    const { task } = l.record.request
    const made = task.kind === 'valueCandidates' ? await valueOutputCount(join(l.workDir, 'out'), task.count) : 0
    if (made === 0) return finishWithoutCandidates(l, tool, '값 후보', answer)
    if (l.cancelRequested) return finishCanceled(l)
    l.record.candidateIds = Array.from({ length: made }, (_, i) => valueCandidateId(l.record.view.runId, i + 1))
    l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done: made } }
    await finishDone(l, answer, 'accepted')
  }

  const issueMethodKey = (l: AssetLive<P, S>, method: MethodRecord) => {
    const { runId, target } = l.record.view
    return opts.keys.issue({
      runId, libraryRoot: target.root, assets: [target.assetId], stageId: target.stageId,
      permission: method.permission, methodId: method.id, methodScope: method.scope,
      ...(l.record.aiDraft ? { aiDraft: l.record.aiDraft } : {})
    })
  }

  const unreadableDesign = (l: Live<P, S>) => l.output.end?.ok && l.output.end.forced
    ? (file: string) => note(l, `중단 뒤 out/${file}을 읽을 수 없어 시안 후보에서 뺐습니다. 파일은 그대로 남겼습니다.`)
    : undefined

  const finishMethod = async (l: AssetLive<P, S>, method: MethodRecord, answer: string | null, tool: RunTool, generations: number) => {
    const { view } = l.record
    const { runId, target } = view
    const asset = await openTarget(target)
    const { runs } = registeredRuns(asset, method.id)
    await withMethodRunLock(asset, target.stageId, async () => {
      if (l.cancelRequested) return finishCanceled(l)
      const key = issueMethodKey(l, method)
      l.process.token = key.token
      const isLive = () => !l.cancelRequested && opts.keys.isLive(key.token)
      const guard = async () => {
        if (!isLive()) throw new Error('취소한 실행의 결과는 받지 않습니다.')
        if (!method.review || method.generation) await assertCurrentMethodRun(asset, target.stageId, runId)
        await verifyMethodInputs(asset, target.stageId, method)
        if (!isLive()) throw new Error('취소한 실행의 결과는 받지 않습니다.')
      }
      await guard()
      const complete = await runs.complete?.({
        ...methodContext(asset, view, l.workDir, method), scope: method.scope, pythonPath: await methodPython(),
        onUnreadableDesign: unreadableDesign(l),
        async beforePublish() {
          await guard()
          if (!isLive()) throw new Error('취소한 실행의 결과는 받지 않습니다.')
          l.publishing = true
        },
        tool: { key, isLive, track: (work) => opts.keys.track(key.token, work) }
      })
      await cutKey(l)
      if (l.cancelRequested) return finishCanceled(l)
      if (method.review) await dropAiDraft(l)
      method.completion = complete?.detail
      l.record.candidateIds = complete?.candidateIds ?? []
      if (method.generation) view.progress.done = complete?.candidateIds?.length ?? method.generation.count
      if (target.stageId === '01-design' && complete?.candidateIds?.length === 0) {
        return finishWithoutCandidates(l, tool, '시안', answer, generations)
      }
      await finishDone(l, [complete?.message, method.warning, answer].filter(Boolean).join('\n') || null, l.record.aiDraft ? 'waiting' : 'accepted')
    })
  }

  const completeCli = async (l: AssetLive<P, S>, answer: string | null, first?: string | null, reviewCount?: number, reviewRetry?: 1 | 2): Promise<void> => {
    const { view } = l.record
    const guard = (): void => {
      if (l.cancelRequested) throw new Error('취소한 실행의 결과는 받지 않습니다')
    }
    const notes: string[] = []
    // Work after the CLI answered (the shared pixel step) stops with the run and says its phase as it goes.
    const abort = new AbortController()
    l.process.abort = abort
    const document = l.prepared && await opts.bridge.completeStageCli?.(
      l.prepared, l.workDir, answer, guard, first, view.runId, (note) => notes.push(note),
      { signal: abort.signal, progress: (line) => { note(l, line); emit(l) } }
    )
    if (l.cancelRequested) return await finishCanceled(l)
    if (document) {
      if (!l.record.aiDraft || !l.prepared) throw new Error('그림을 넣을 AI 작업본이 없습니다')
      const store = openAiDraft(l.prepared.asset, view.target.stageId, view.runId)
      const draft = await store.readDraft()
      // The run's copy has no origin of its own (createAiDraft); accepting takes its cells or document, not the origin.
      await store.replaceDraft(document, `run:${view.runId}`, draft.origin ?? { inputs: [], startedFrom: null, runId: view.runId }, draft, guard)
    }
    // A cancellation can arrive during the last write, after replaceDraft's final guard.
    if (l.cancelRequested) return await finishCanceled(l)
    if (first !== undefined || reviewRetry) {
      l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done: reviewCount ?? 2 } }
    }
    const summary = reviewCount ? '부위마다 그림을 따로 두 번 검토했습니다.'
      : reviewRetry ? '다시 받은 답변으로 두 번의 그림 검토를 마쳤습니다.'
      : first === undefined ? answer : view.target.stageId === '06-poses'
      ? [first && `첫 번째 검토\n${first}`, answer && `두 번째 검토\n${answer}`].filter(Boolean).join('\n\n')
      : '그림을 따로 두 번 검토했습니다.'
    await finishDone(l, notes.length ? [summary, ...notes].filter(Boolean).join('\n') : summary, l.record.aiDraft ? 'waiting' : 'accepted')
  }

  const finishProcess = async (
    l: Live<P, S>, toolId: RunTool, generations: number, repeat?: (answer: string | null) => void | Promise<void | boolean>, first?: string | null, reviewCount?: number, reviewRetry?: 1 | 2
  ): Promise<void> => {
    if (l.ending || ended(l.record.view.state) || l.busy) return
    l.busy = true
    try {
      if (canceledFirst(l)) return await finishCanceled(l)
      if (l.record.method && l.process.token) await opts.keys.seal(l.process.token)
      await cutKey(l)
      const { child } = l.process
      const { spawnError, lastError, lastStderr } = l.output
      const { looking } = l.tool
      // review-runexit 2: a failure seen before the cancel is read as it was then, not as a late report overwrote it.
      const before = l.failedBeforeCancel
      const end = before ? before.end : l.output.end
      const code = before ? before.code : child?.exitCode ?? null
      const signal = before ? before.signal : child?.signalCode ?? null
      if (l.mending && (spawnError || !end?.ok || code !== 0)) {
        // The first drawing is whole: a failed correction does not throw it away.
        const { answer, drawn } = l.mending
        await rm(join(l.workDir, 'out'), { recursive: true, force: true })
        await cp(drawn, join(l.workDir, 'out'), { recursive: true })
        note(l, '고쳐 그리기가 멈춰 처음 그린 컷을 씁니다.')
        if (!isAssetLive(l)) return
        return await (l.record.method ? finishMethod(l, l.record.method, answer, toolId, generations) : completeCli(l, answer))
      }
      if (spawnError) return await finishFailed(l, '프로그램을 실행하지 못했습니다.', spawnError, errorCodeFor(spawnError, 'tool-missing', toolId))
      if (end?.codexIssue) return await finishFailed(l, CODEX_FAILURES[end.codexIssue],
        withReadErrors(end.message ?? lastError, looking), end.codexIssue === 'reconnectTimeout' ? 'timeout' : 'unknown', end.codexIssue)
      if (end?.ok === false) return await finishFailed(l, 'AI가 일을 끝내지 못하고 멈췄습니다.', withReadErrors(end.message ?? lastError, looking))
      const generationStopped = end?.ok && end.forced
      if (code !== 0 && !generationStopped) {
        // W74 wfix 26: the person reads that the AI program stopped on an error; the code stays for whoever looks further.
        const how = signal ? `신호 ${signal}` : `끝 코드 ${code ?? '없음'}`
        return await finishFailed(l, `AI 프로그램이 오류로 멈췄습니다(${how}).`, withReadErrors(lastError ?? lastStderr, looking))
      }
      if (!end) return await finishFailed(l, '프로그램이 끝 보고 없이 끝났습니다.', withReadErrors(lastStderr, looking), errorCodeFor(lastStderr, 'result-missing', toolId))
      const generation = l.observedGeneration
      let answer = end.message
      if (generationStopped && generation) {
        const preserved = await l.codexPictures?.recover(l.workDir, generation.limit)
        if (l.cancelRequested) return await finishCanceled(l)
        answer = [generationWarning(generation), preserved?.notice].filter(Boolean).join(' · ')
        l.record.view.progress.generationNotice = `요청 ${generation.limit}장 · ${answer}`
      }
      const tool = TOOL_SPECS[toolId]
      const blind = looking && (unseenReason(answer) ?? tool.unopened?.(looking))
      if (blind) return await finishFailed(l, '검토 모델이 그림을 보지 못해 판단하지 않았습니다.', withReadErrors(blind, looking))
      if (tool.collectOutput) {
        const collected = await tool.collectOutput(l.tool, l.workDir)
        if (l.cancelRequested) return await finishCanceled(l)
        if (collected === 0 && (!generationStopped || !isAssetLive(l) || l.record.view.target.stageId === '01-design')) {
          const target = l.record.view.target
          const kind = !isLibraryTarget(target) && target.stageId === '01-design' ? '시안' : '그림 후보'
          return await finishWithoutCandidates(l, toolId, kind, answer)
        }
        if (collected !== null) note(l, `agy 그림 ${collected}장을 가져왔습니다.`)
      }
      if (repeat) {
        if (l.cancelRequested) return await finishCanceled(l)
        if (await repeat(answer) !== false) return
        if (l.cancelRequested) return await finishCanceled(l)
      }
      const { target } = l.record.view
      if (isBodySketchTarget(target)) return await finishSketch(l, toolId, answer, generations)
      if (isValueRequestTarget(target)) return await finishValues(l, toolId, answer)
      if (!isAssetLive(l)) throw new Error('실행 대상을 알 수 없습니다.')
      const { view, request } = l.record
      // A partial set of directions or parts cannot be accepted. Keep the numbered files in the run.
      if (generationStopped && generation && view.target.stageId !== '01-design') {
        if (!await completePictures(join(l.workDir, 'out'), generation.limit)) {
          const reason = `요청한 ${generation.limit}장을 다 받지 못했습니다. 다시 요청해 주세요.`
          return await finishFailed(l, reason, answer, 'result-missing')
        }
      }
      if (request.task.kind === 'blocks') {
        const asset = await openTarget(view.target)
        const transfer = await finishBlockJob(asset, request.task.job, view.runId, l.workDir, await opts.bridge.tileWorkspaceOptions?.())
        if (transfer) await finishTransfer(asset, request.task.job, view.runId, transfer.job, transfer.transfers, () => l.cancelRequested)
        if (l.cancelRequested) return await finishCanceled(l)
        return await finishDone(l, '덩어리 결과를 준비했습니다.', 'accepted')
      }
      if (l.record.method) return await finishMethod(l, l.record.method, answer, toolId, generations)
      if (view.target.stageId === '01-design' && request.task.kind !== 'check' && opts.bridge.readDesignOutputs && opts.bridge.appendDesignCandidates && l.prepared) {
        let outputs = await opts.bridge.readDesignOutputs(l.prepared, l.workDir, unreadableDesign(l))
        let restored = 0
        if (outputs.length === 0 && !generationStopped && l.codexPictures) {
          restored = await l.codexPictures.restoreDesigns(l.workDir, generation?.limit ?? l.record.view.progress.total ?? 1,
            [RESTORED, answer].filter(Boolean).join('\n'))
          if (l.cancelRequested) return await finishCanceled(l)
          if (restored) outputs = await opts.bridge.readDesignOutputs(l.prepared, l.workDir, unreadableDesign(l))
        }
        const fromCandidate = request.task.kind === 'redo' ? request.task.design?.fromCandidate ?? undefined : undefined
        if (outputs.length === 0) return await finishWithoutCandidates(l, toolId, '시안', answer || lastError, generations)
        const prepared = l.prepared
        const verifyStageInputs = opts.bridge.verifyStageInputs
        const append = opts.bridge.appendDesignCandidates
        const add = (files: typeof outputs) => append(
          view.target,
          files.map((o) => {
            const from = o.fromCandidate ?? fromCandidate
            return { file: o.file, runId: view.runId, tool: toolId, ...(from ? { fromCandidate: from } : {}), ...(o.band && { band: o.band }), ...(o.materials && { materials: o.materials }), ...(o.note ? { note: o.note } : {}), ...(o.inputs ? { inputs: o.inputs } : {}) }
          }),
          () => {
            if (l.cancelRequested) throw new Error('취소한 실행의 시안은 받지 않습니다')
          },
          verifyStageInputs && (() => verifyStageInputs(prepared))
        )
        const added: Awaited<ReturnType<typeof append>> = []
        if (!restored) added.push(...await add(outputs))
        // A picture the AI left out can break a candidate rule (a filled background). The others still come in.
        else for (const output of outputs) {
          try {
            added.push(...await add([output]))
          } catch (error) {
            if (l.cancelRequested) throw error
            note(l, `되살린 그림 ${basename(output.file)}을 후보에서 뺐습니다. ${errorText(error)}`)
          }
        }
        if (added.length === 0) return await finishWithoutCandidates(l, toolId, '시안', answer, generations)
        l.record.candidateIds = added.map((c) => c.id)
        l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done: added.length, ...(restored && { designNotice: RESTORED }) } }
        return await finishDone(l, restored ? [RESTORED, answer].filter(Boolean).join('\n') : answer, 'accepted')
      }
      if (!(view.task.kind === 'redo' && view.task.fillFrom) && l.prepared && 'planned' in l.prepared && l.prepared.planned && await exists(sheetPath(l))) {
        l.record.view.sheetRunId = view.runId
        await save(l)
      }
      if (l.cancelRequested) return await finishCanceled(l)
      await completeCli(l, answer, first, reviewCount, reviewRetry)
    } catch (error) {
      if (l.cancelRequested) await finishCanceled(l)
      else if (error instanceof PictureRecoveryError || error instanceof MotionReviewReadError) await finishFailed(l, error.message, null, 'result-missing')
      else if (error instanceof MissingFinishValuesError) await finishFailed(l, error.reason, error.message)
      else if (error instanceof PoseRefusedError) await finishFailed(l, error.reason, error.note, 'pose-refused')
      else {
        const code = errorCodeFor(error, 'unknown', toolId)
        if (code === 'painted-size') await finishFailed(l, PAINTED_SIZE_ERROR, null, code)
        else await finishFailed(l, '실행 결과를 정리하지 못했습니다.', errorText(error), code)
      }
    } finally {
      l.busy = false
      if (ended(l.record.view.state)) publishClosed(l)
    }
  }

  // ---------- cancel ----------

  const cancel = async (runId: string, reason = USER_CANCEL, onQuit = false): Promise<RunActResult<AnyRunView>> => {
    const l = runs.get(runId)
    if (!l) return refuse('없는 실행입니다')
    const { state } = l.record.view
    if (ended(state)) return refuse('이미 끝난 실행입니다', l.record.view)
    if (l.ending || l.publishing) return refuse('이미 실행 결과를 등록하는 중입니다.', l.record.view)
    if (l.foreign) return refuse(`다른 프로그램(프로세스 ${l.record.owner?.pid ?? '?'})에서 도는 실행이라 여기서 끊을 수 없습니다`, l.record.view)
    // review-runexit 3: a second cancel (the app quitting) does not judge again what the first cancel's stop caused.
    const failed = l.cancelRequested ? undefined : failureBeforeCancel(l)
    if (failed) {
      l.failedBeforeCancel = failed
      note(l, '취소하기 전에 이미 실패로 끝난 실행이라 실패 이유를 남깁니다.')
    }
    l.cancelRequested = true
    if (state === 'queued') {
      l.record.view = { ...l.record.view, cancelReason: reason }
      await finishCanceled(l)
      return { ok: true, run: l.record.view, message: `실행 ${l.record.view.number}${josa(l.record.view.number, '을', '를')} 취소했습니다 · 작업본은 그대로입니다` }
    }
    l.record.view = { ...l.record.view, stopping: true, cancelReason: reason }
    emit(l)
    // The key goes first: from here on the run writes nothing, and a save under way finishes before this resolves.
    if (l.record.view.task.kind === 'stage' && l.record.view.task.polish) l.process.abort?.abort()
    const keyCut = cutKey(l)
    if (onQuit) {
      // Revocation has already cut access. Signal now even if an admitted save is still draining.
      l.process.abort?.abort()
      terminate(l)
    }
    await keyCut
    if (onQuit && ended(l.record.view.state)) return { ok: true, run: l.record.view, message: '실행을 취소했습니다' }
    // Issue 73: a failed write of the stopping state does not stop the cancel; its ending is written (or backed up) when it closes.
    await save(l).catch((error: unknown) => note(l, `취소 기록을 저장하지 못했습니다. ${errorText(error)}`))
    if (!onQuit) {
      l.process.abort?.abort()
      if (termDelay > 0) {
        note(l, `열쇠를 끊었습니다. ${Math.round(termDelay / 1000)}초 뒤 프로그램을 끝냅니다.`)
        await Promise.race([l.ended, sleep(termDelay)])
      }
      terminate(l)
    }
    const backedUp = new Promise<void>((resolve) => {
      const before = l.onSaveFailed
      l.onSaveFailed = () => {
        before?.()
        resolve()
      }
    })
    if (!l.process.child && !l.process.abort) await finishCanceled(l)
    await Promise.race([l.ended, backedUp, sleep(grace + 3000)])
    if (l.record.view.state === 'failed') return { ok: true, run: l.record.view, message: `실행 ${l.record.view.number}${josa(l.record.view.number, '은', '는')} 취소 전에 실패로 끝났습니다 · ${l.record.view.failure?.reason ?? ''}` }
    return { ok: true, run: l.record.view, message: `실행 ${l.record.view.number}${josa(l.record.view.number, '을', '를')} 취소했습니다 · 작업본은 그대로입니다` }
  }

  // ---------- result, accept, discard ----------

  /** The decision is saved before the AI draft goes, so a stop in between leaves a decided run, never a lost copy. */
  const decide = async (l: AssetLive<P, S>, decision: 'accepted' | 'discarded', message: string): Promise<RunActResult> => {
    l.record.view = { ...l.record.view, decision, message: l.record.view.message }
    note(l, message)
    await save(l)
    if (l.record.aiDraft) {
      await dropAiDraft(l)
      await save(l)
    }
    emit(l)
    return { ok: true, run: l.record.view, message }
  }

  const assertCurrentEffectFrameRun = (view: RunView): void => {
    if (!isEffectFrameRun(view)) return
    if (libraryRuns(view.target.root).some(({ record: { view: other } }) =>
      other.number > view.number && isEffectFrameRun(other) && sameTarget(view.target, other.target))) {
      throw new Error('이 단계에 더 최근 요청이 있습니다. 그 실행을 확인해 주세요.')
    }
  }

  const results = createRunResults<P, S, AssetLive<P, S>>(opts.bridge, {
    openTarget, savedPreparation, preparedOf, assertCurrentEffectFrameRun, decide, refuse
  })

  const result = async (runId: string, cleanupHistory = false): Promise<RunResult | null> => {
    const l = runs.get(runId)
    // A body sketch run has no result to take: its pictures are the sketch's candidates.
    if (!l || l.record.view.state !== 'done' || !isAssetLive(l)) return null
    return results.read(l, runId, cleanupHistory)
  }

  const repairTile = async (request: RunTileRepairRequest): Promise<RunTileRepairResult> => {
    const l = runs.get(request.runId)
    if (!l || !isAssetLive(l) || l.record.view.state !== 'done' || l.record.view.decision !== 'waiting') {
      return { ok: false, error: '손질할 후보가 없습니다.' }
    }
    if (l.busy) return { ok: false, error: '이 실행의 결과를 처리하는 중입니다.' }
    l.busy = true
    try {
      return { ok: true, result: await results.repairTile(l, request) }
    } catch (error) {
      return { ok: false, error: errorText(error) }
    } finally {
      l.busy = false
    }
  }

  const previewCleanup = async (request: RunCleanupPreviewRequest): Promise<RunCleanupPreviewResult> => {
    const l = runs.get(request.runId)
    if (!l || !isAssetLive(l) || l.record.view.state !== 'done' || l.record.view.decision !== 'waiting') {
      return { ok: false, error: '정리 선택을 바꿀 수 있는 실행이 없습니다.' }
    }
    if (l.busy) return { ok: false, error: '이 실행의 결과를 처리하는 중입니다.' }
    l.busy = true
    try {
      const script = await results.readScriptResult(l)
      const review = script && scriptCleanupReview(script)
      const run = opts.bridge.runPixelStage
      if (!review || !run) return { ok: false, error: '이 실행에는 정리 후보가 없습니다.' }
      const options = {
        signal: new AbortController().signal,
        progress: () => undefined,
        cleanupPreview: { review, request }
      }
      const next = await run(await preparedOf(l), l.workDir, options)
      const result = await results.read({ ...l, scriptResult: next }, request.runId)
      if (!result) throw new Error('정리 미리보기를 읽지 못했습니다.')
      await writeJsonAtomic(join(l.workDir, 'result.json'), next)
      l.scriptResult = next
      emit(l)
      return { ok: true, result }
    } catch (error) {
      return { ok: false, error: errorText(error) }
    } finally {
      l.busy = false
    }
  }

  const accept = async (request: RunAcceptRequest): Promise<RunActResult> => {
    const l = runs.get(request.runId)
    if (!l || !isAssetLive(l)) return refuse('없는 실행입니다')
    const { view } = l.record
    if (view.state !== 'done' || view.decision !== 'waiting') return refuse('받아들일 결과가 없는 실행입니다', view)
    if (l.busy) return refuse('이 실행의 결과를 처리하는 중입니다', view)
    l.busy = true
    try {
      return await results.accept(l, view, request)
    } catch (error) {
      // Kept in the run's record with the result still waiting: the person's draft stays, the result can be
      // looked at again or the stage run again (the stage says which in its message).
      note(l, `받아들이지 못했습니다: ${errorText(error)}`)
      if (!l.record.method) await save(l).catch(() => undefined)
      emit(l)
      return refuse(errorText(error), l.record.view)
    } finally {
      l.busy = false
    }
  }

  const discard = async (runId: string): Promise<RunActResult> => {
    const l = runs.get(runId)
    if (!l || !isAssetLive(l)) return refuse('없는 실행입니다')
    const { view } = l.record
    if (view.state !== 'done' || view.decision !== 'waiting') return refuse('버릴 결과가 없는 실행입니다', view)
    if (l.busy) return refuse('이 실행의 결과를 처리하는 중입니다', view)
    l.busy = true
    try {
      return await results.discard(l, view)
    } catch (error) {
      return refuse(errorText(error), l.record.view)
    } finally {
      l.busy = false
    }
  }

  // ---------- views ----------

  const queue = async (root: string): Promise<RunQueueView> => {
    await load(root)
    const mine = libraryRuns(root)
    const byNumber = (a: Live<P, S>, b: Live<P, S>): number => b.record.view.number - a.record.view.number
    const assetRuns = mine.map((l) => l.record.view).filter(isAssetRun)
    const designs = assetRuns.filter((run) => run.target.stageId === '01-design')
    const lib = designs.length ? await openLibrary(root) : null
    const active = new Map(await Promise.all(lib ? [...new Set(designs.map(run => run.target.assetId))].map(async id =>
      [id, await openAsset(lib, id).then(asset => rigConfigurationNumber(asset.meta), () => null)] as const) : []))
    const latestDesign = new Map<string, RunView>()
    for (const run of designs) {
      const id = run.target.assetId
      if ((run.target.rigConfiguration ?? 1) !== active.get(id)) continue
      if (run.number > (latestDesign.get(id)?.number ?? 0)) latestDesign.set(id, run)
    }
    const designFailures = Object.fromEntries([...latestDesign].flatMap(([id, run]) =>
      run.state === 'failed' && run.endedAt ? [[id, run.endedAt]] : []))
    const results = assetRuns.filter((run) => run.state === 'done' && run.worker.type === 'cli')
    const blockAssets = new Map(results.filter((r) => r.task.kind === 'blocks' && !r.task.transfer)
      .map(({ target }) => [target.assetId, target]))
    // An asset may have been removed or its candidate may be unreadable. Keep the other results available.
    const candidates = new Set(await Promise.all([...blockAssets.values()].map((target) => pendingBlockRun(target).catch(() => null))))
    return {
      limit: limits.cli + limits.app,
      running: mine.filter((l) => l.record.view.state === 'running').map((l) => l.record.view),
      waiting: mine
        .filter((l) => l.record.view.state === 'queued')
        .sort(startOrder)
        .map((l) => l.record.view),
      designFailures,
      pending: results.filter((run) => run.decision === 'waiting' || candidates.has(run.runId))
        .sort((a, b) => b.number - a.number),
      recent: mine
        .filter((l) => ended(l.record.view.state))
        .sort(byNumber)
        .slice(0, RECENT)
        .map((l) => l.record.view)
    }
  }

  // In this process a claim is going exactly while its work is (`claiming`, through the owner). Another process's claim
  // counts while that process lives and keeps renewing it; one not renewed within the lease was left behind (a start
  // that goes on after that checks its stage again before it writes, `underClaims`).
  const startsGoing = async (claims: readonly RunClaim[]): Promise<boolean> => {
    for (const claim of claims) {
      const by = parseOwner(claim.owner)
      if (!by) continue
      if (by.pid !== process.pid && Date.now() - Date.parse(claim.at) > CLAIM_LEASE_MS) continue
      if (await ownerAlive(by, claim.runId)) return true
    }
    return false
  }

  const redoFitWarnings = async (target: RunTarget, draftHash: string): Promise<string[]> => {
    if (!isMotionStage(target.stageId) || !opts.bridge.motionFitWarnings) return []
    const root = resolve(target.root)
    await load(root)
    const asset = await openTarget(target)
    const last = libraryRuns(root).filter((l) => isAssetLive(l) && sameTarget(l.record.view.target, { ...target, root, rigConfiguration: rigConfigurationNumber(asset.meta) }) &&
      l.record.view.state === 'done' && drawnJob(l.record.view.task) !== null)
      .sort((a, b) => b.record.view.number - a.record.view.number)[0]
    const view = last?.record.view
    if (!view || (view.decision !== 'waiting' && view.decision !== 'discarded') || view.baseHash !== draftHash) return []
    return opts.bridge.motionFitWarnings(new StageStore<PixelDocument>(asset, target.stageId), view.runId)
  }

  const assetRuns = async (root: string, assetId: string): Promise<RunView[]> => {
    await load(root)
    const active = await openAsset(await openLibrary(root), assetId).then(asset => rigConfigurationNumber(asset.meta), () => 1)
    return libraryRuns(root)
      .map((l) => l.record.view)
      .filter((view): view is RunView => isAssetRun(view) && view.target.assetId === assetId && (view.target.rigConfiguration ?? 1) === active)
      .sort((a, b) => b.number - a.number)
  }

  const batchRuns = async (root: string, runIds: string[]): Promise<RunView[]> => {
    await load(root)
    const ids = new Set(runIds)
    return libraryRuns(root)
      .map(({ record }) => record.view)
      .filter((view): view is RunView => isAssetRun(view) && ids.has(view.companionOf ?? view.runId))
  }

  const sketchRuns = async (root: string, sketchId: string): Promise<RunView<BodySketchRunTarget>[]> => {
    await load(root)
    return libraryRuns(root)
      .map((l) => l.record.view)
      .filter((view): view is RunView<BodySketchRunTarget> => isBodySketchTarget(view.target) && view.target.bodySketch.sketchId === sketchId)
      .sort((a, b) => b.number - a.number)
  }

  const valueRuns = async (root: string, requestId: string): Promise<RunView<ValueRequestRunTarget>[]> => {
    await load(root)
    return libraryRuns(root)
      .map((l) => l.record.view)
      .filter((view): view is RunView<ValueRequestRunTarget> => isValueRequestTarget(view.target) && view.target.valueRequest.requestId === requestId)
      .sort((a, b) => b.number - a.number)
  }

  const log = async (runId: string): Promise<RunLog | null> => {
    const l = runs.get(runId)
    if (!l) return null
    let lines = l.output.lines
    if (lines.length === 0) {
      try {
        lines = (await readFile(join(l.folder, 'activity.log'), 'utf8'))
          .split('\n')
          .filter(Boolean)
          .map((row) => ({ at: row.slice(0, row.indexOf('\t')), text: row.slice(row.indexOf('\t') + 1) }))
          .slice(-MEMORY_LINES)
      } catch {
        lines = []
      }
    }
    const outputFile = join(l.folder, 'output.log')
    return { runId, lines: [...lines], outputFile: (await exists(outputFile)) ? outputFile : null }
  }

  return {
    start,
    startsGoing,
    withStageClaim: (target, work) => holdClaim({ ...target, root: resolve(target.root) }, `work-${newRunId()}`, work),
    redoFitWarnings,
    retry,
    cancel,
    result,
    previewCleanup,
    repairTile,
    accept,
    discard,
    queue,
    assetRuns,
    batchRuns,
    sketchRuns,
    startBodySketch,
    startValueRequest,
    valueRuns,
    log,
    get: (runId) => runs.get(runId)?.record.view ?? null,
    active: (target) => {
      const mine = [...runs.values()]
        .map((l) => l.record.view)
        .filter((view): view is RunView => isAssetRun(view) && view.task.kind !== 'check' && view.task.kind !== 'poseNote' && sameTarget(view.target, target, true))
        .sort((a, b) => b.number - a.number)
      const going = mine.find((view) => !ended(view.state))
      if (going) return going
      const drawing = mine.find(isEffectFrameRun)
      if (drawing) return drawing.state === 'done' && drawing.decision === 'waiting' ? drawing : null
      return mine.find((view) => view.state === 'done' && view.decision === 'waiting') ?? null
    },
    settled: async (runId) => {
      const l = runs.get(runId)
      if (!l) return null
      await l.ended
      return l.record.view
    },
    noteRefused(runId, tool, message) {
      const l = runs.get(runId)
      if (!l || l.ending || ended(l.record.view.state)) return
      addRefused(l, `${tool}: ${message.split('\n')[0]}`)
      void save(l).catch(() => undefined)
      emit(l)
    },
    noteLateCall(runId) {
      const l = runs.get(runId)
      if (!l || l.ending || l.record.view.state === 'done' || l.record.view.lateResultRefused) return
      if (!l.cancelRequested) return
      l.record.view = { ...l.record.view, lateResultRefused: true }
      note(l, '끊은 열쇠로 온 도구 호출을 받지 않았습니다.')
      void save(l).catch(() => undefined)
      emit(l)
    },
    stopAll(reason) {
      closing = true
      const active = [...runs.values()].filter((l) => !l.foreign && !ended(l.record.view.state))
      // review-runrace 8: starts and other claimed work still going; a start lists no run once closing (`underClaims`).
      const holding = [...claiming.values(), ...starting].map((going) => going.catch(() => undefined))
      if (!active.length && !holding.length) return undefined
      return Promise.allSettled([...holding, ...active.map(async (l) => {
        if (!l.publishing && !l.ending) await cancel(l.record.view.runId, reason, true)
        else if (!l.saveFailed) await Promise.race([l.ended, new Promise<void>(resolve => { l.onSaveFailed = resolve })])
        // review-runexit 1: an ending neither run.json nor ending.json took is backed up again before the app may go.
        if (l.saveFailed === 'unsaved') await backUpEnding(l)
      })])
        .then((results) => {
          for (const result of results) if (result.status === 'rejected') throw result.reason
        })
    }
  }
}
