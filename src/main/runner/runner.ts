// The run queue (plan 4-6). One run = one AI draft: at start the stage draft the person was looking at is copied
// (`src/core/aiDraft.ts`), the CLI gets a one-time key bound to that copy, and when it ends the person takes the
// result in or throws it away. CLI runs and in-app jobs (Python stage scripts) share the queue and the cancel
// rules. Cancel and redo cut the old run's key; whatever it sends later is refused and only noted.
// No Electron here: the CLI (`aixel run`) and the unit tests drive it with fake programs.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import type {
  RunAcceptRequest,
  RunActResult,
  RunLog,
  RunLogLine,
  RunQueueView,
  RunResult,
  RunRigSnapshot,
  RunStartRequest,
  RunState,
  RunTarget,
  RunView
} from '../../shared/runs'
import { isMotionStage } from '../../shared/motions'
import { DIRECTIONS_STAGE, RIG_STAGES, partsStageDirection } from '../../shared/rig'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { josa } from '../../shared/korean'
import { modelProblem, RUN_TOOL_LABELS, RUN_TOOLS } from '../../shared/runs'
import { compareRun, createAiDraft, openAiDraft, outsidePainted, previewDataUrl, readAiBase, removeAiDraft, takeRun } from '../../core/aiDraft'
import { assertCurrentMethodRun, setMethodRun, withMethodRunLock } from '../../core/ai/methodAccess'
import type { KeyRing } from '../../core/ai/keys'
import type { BlobStore } from '../../core/blobs'
import type { EditChange } from '../../core/edits'
import { openAsset, type AssetHandle } from '../../core/asset'
import { exists, readJson, writeFileAtomic, writeJsonAtomic } from '../../core/fsx'
import { hashJson } from '../../core/hash'
import { libraryPaths, openLibrary } from '../../core/library'
import type { PixelDocument } from '../../core/methods/pixel/document'
import { findRigLayer, rigScope, scopeProblem } from '../../core/methods/pixel/rigChanges'
import { documentHash, StageStore } from '../../core/stage'
import { takeUnderlay } from '../../core/underlay'
import { PREVIEW_KINDS, renderFrame } from '../../core/methods/pixel/render'
import { encodePng } from '../../core/png'
import { body, directionPictures, FRAME_SHEET_STAGES, frameSheet, sheetPreview } from '../../core/stages/pictures'
import { withStageLock } from '../../core/stageLock'
import { createLineReader, oneLine, type LineEvent } from './activity'
import { agyArgs, agyBrain, collectAgyPictures } from './agy'
import { ACCOUNT_ENV, findTool, toolEnv, withAccount } from './executable'
import { claudeArgs, claudeRuleProblem, codexArgs, COMMAND_TIMEOUT_MS, KEY_ENV, unseenReason, type LaunchSpec } from './launch'
import { acceptMethod, assertWaiting, methodContext, methodResult, prepareMethod, registeredRuns, verifyMethodInputs, type MethodRecord } from './methodRun'
import { newOwner, ownerAlive, parseOwner, type RunOwner } from './owner'
import { paintedArea, type PreparedRun, type ScriptResult, type StageBridge } from './stageBridge'

function comparesJoints(stageId: string): boolean {
  return RIG_STAGES.some((id) => id === stageId) || partsStageDirection(stageId) !== null
}

function rigSnapshot(doc: PixelDocument): RunRigSnapshot {
  const layer = findRigLayer(doc)
  const skeleton = layer?.skeleton
  return {
    width: doc.width,
    height: doc.height,
    bones: skeleton?.bones.map(({ id, parent, pivot }) => ({ id, parent, pivot })) ?? [],
    ikEnds: Object.entries(skeleton?.ik ?? {}).map(([id, { bones, end }]) => ({ id, boneId: bones[1], point: end })),
    tips: skeleton?.tips ?? {},
    partCount: layer?.parts.length ?? 0
  }
}

export interface RunnerOptions<P extends PreparedRun, S extends ScriptResult> {
  bridge: StageBridge<P, S>
  keys: KeyRing
  /** The AI tool server's URL (`http://127.0.0.1:<port>/mcp`), opened on first use. */
  mcpUrl(): Promise<string>
  /** How many runs go at once. */
  limit?: number
  /** After SIGTERM, how long a canceled run's process group gets before SIGKILL. */
  stopGraceMs?: number
  /**
   * Cancel cuts the key at once; the process gets SIGTERM after this long (default 0). Only the late-result check
   * (`aixel run --cut-delay`) sets it, so a real CLI keeps calling with its cut key for a while.
   */
  termDelayMs?: number
  /** Program paths chosen in settings (or a fake program in tests); empty: found on PATH. */
  toolPaths?: Partial<Record<(typeof RUN_TOOLS)[number], string>>
  onChanged?(run: RunView): void
}

export interface Runner {
  start(request: RunStartRequest): Promise<RunActResult>
  retry(runId: string): Promise<RunActResult>
  cancel(runId: string, reason?: string): Promise<RunActResult>
  result(runId: string): Promise<RunResult | null>
  accept(request: RunAcceptRequest): Promise<RunActResult>
  discard(runId: string): Promise<RunActResult>
  queue(root: string): Promise<RunQueueView>
  assetRuns(root: string, assetId: string): Promise<RunView[]>
  log(runId: string): Promise<RunLog | null>
  get(runId: string): RunView | null
  /** The stage's queued or running run, else its newest result waiting for the person (not `check` runs). */
  active(target: RunTarget): RunView | null
  /** Resolves when the run has ended (or at once when it already has). */
  settled(runId: string): Promise<RunView | null>
  /** A tool call of the run's live key was refused (from the AI tool server). */
  noteRefused(runId: string, tool: string, message: string): void
  /** A cut key of the run was used again (from the key ring). */
  noteLateCall(runId: string): void
  stopAll(reason: string): Promise<void>
}

const RECORD_VERSION = 1
const OUTPUT_MAX = 10 * 1024 * 1024
const LINE_MAX = 64 * 1024
const MEMORY_LINES = 500
const RECENT = 30
const REFUSED_MAX = 30
const LOST = '앱이 꺼져 실행이 끝난 것을 확인하지 못했습니다.'
const REDO_CANCEL = '다시 요청으로 끊음'
const USER_CANCEL = '사람이 취소함'

/** run.json: the view the screens read, plus what the runner needs to go on after a restart. */
interface RunRecord {
  version: 1
  view: RunView
  request: RunStartRequest
  /** The AI draft's stage store id, while it exists. */
  aiDraft: string | null
  /** The AI draft started from a given document (처음부터 다시): the result replaces the draft, no cell merge. */
  fresh: boolean
  method?: MethodRecord
  candidateIds: string[]
  /** The process and runner running it (null in records made before owners were kept). */
  owner: RunOwner | null
}

interface Live<P, S> {
  record: RunRecord
  /** Queued or running in another process or runner: shown, never launched or stopped from here. */
  foreign: boolean
  folder: string
  workDir: string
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
    end: LineEvent['end'] | null
    lastError: string | null
    lastStderr: string | null
    spawnError: string | null
  }
  tool: {
    looking: Looking | null
    /** agy: its conversations, when it started, how many pictures to copy and where from (agy keeps them itself). */
    agy?: { sessions: Set<string>; since: number; count: number; exact: boolean; brain: string; login: boolean }
  }
  cancelRequested: boolean
  publishing?: boolean
  methodSave?: Promise<void>
  scriptResult: S | null
  busy: boolean
  ended: Promise<void>
  resolveEnded: () => void
}

/**
 * Why a picture-only review did not see its pictures, or null: it said so (both CLIs), or Claude never opened
 * one of them with Read (Claude -p has no attachments; Codex gets them with -i).
 */
function notSeen(looking: Looking, worker: RunRecord['request']['worker'], answer: string | null): string | null {
  const said = unseenReason(answer)
  if (said) return said
  if (worker.type !== 'cli' || worker.choice.tool !== 'claude') return null
  const missed = looking.images.filter((file) => !looking.opened.has(file))
  if (!missed.length) return null
  return `열지 않은 그림 ${missed.length}장: ${missed.map((file) => basename(file)).join(', ')}`
}

interface Looking {
  images: string[]
  opened: Set<string>
  /** Read errors by path, cleared when a later Read opens the file. */
  failed: Map<string, string>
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

const now = (): string => new Date().toISOString()
const newRunId = (): string => `${now().replace(/[-:.TZ]/g, '').slice(0, 14)}-${randomUUID().slice(0, 8)}`
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const ended = (state: RunState): boolean => state === 'done' || state === 'failed' || state === 'canceled'

async function stageDraftHash(asset: AssetHandle, stageId: string): Promise<string | null> {
  const stage = new StageStore<PixelDocument>(asset, stageId)
  return (await stage.hasDraft()) ? documentHash((await stage.readDraft()).document) : null
}

function runFolder(root: string, assetId: string, runId: string): string {
  return join(libraryPaths.asset(root, assetId), 'runs', runId)
}

/** Kills a process group: SIGTERM, SIGKILL after the grace. */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return
  try {
    process.kill(-child.pid, signal)
  } catch {
    try {
      child.kill(signal)
    } catch {
      /* already gone */
    }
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

/** Cells in one recorded change (pixel `cells` changes; other kinds count none). */
function changedCells(change: EditChange): number {
  if (change.type !== 'cells' || !('cells' in change) || !Array.isArray(change.cells)) return 0
  return change.cells.length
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

function canTakeUnderlay(record: RunRecord): boolean {
  const { view } = record
  if (record.method || !record.aiDraft || record.fresh || view.worker.type !== 'cli') return false
  if (view.target.stageId === DIRECTIONS_STAGE || view.target.stageId === MANNEQUIN_STAGE) return false
  if (isMotionStage(view.target.stageId) && !record.request.editorSelection) return false
  return view.task.kind === 'redo' && (view.task.redo.kind === 'reason' || view.task.redo.kind === 'painted')
}

export function createRunner<P extends PreparedRun, S extends ScriptResult>(opts: RunnerOptions<P, S>): Runner {
  const limit = opts.limit ?? 2
  const grace = opts.stopGraceMs ?? 5000
  const termDelay = opts.termDelayMs ?? 0
  const runs = new Map<string, Live<P, S>>()
  const retrying = new Set<string>()
  /** Per library: the read of its run records under way (one at a time). */
  const loading = new Map<string, Promise<void>>()
  const owner = newOwner((runId) => {
    const l = runs.get(runId)
    return l !== undefined && !l.foreign && !ended(l.record.view.state)
  })

  const emit = (l: Live<P, S>): void => {
    opts.onChanged?.({ ...l.record.view, progress: { ...l.record.view.progress }, refused: [...l.record.view.refused] })
    opts.bridge.notifyStageChanged?.(l.record.view.target)
  }
  const save = (l: Live<P, S>): Promise<void> => {
    const file = join(l.folder, 'run.json')
    if (!l.record.method) return writeJsonAtomic(file, l.record)
    // Queue writes so a progress update cannot rename over the terminal record.
    const data = JSON.stringify(l.record, null, 2) + '\n'
    const pending = (l.methodSave ?? Promise.resolve()).catch(() => undefined).then(() => writeFileAtomic(file, data))
    l.methodSave = pending
    return pending
  }

  const note = (l: Live<P, S>, text: string): void => {
    const line = { at: now(), text: oneLine(text, 300) }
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

  const makeLive = (record: RunRecord, folder: string): Live<P, S> => {
    let resolveEnded = (): void => undefined
    const endedPromise = new Promise<void>((r) => {
      resolveEnded = r
    })
    const l: Live<P, S> = {
      record,
      foreign: false,
      folder,
      workDir: join(folder, 'work'),
      prepared: null,
      process: { token: null, child: null, abort: null, killTimer: null },
      output: { lines: [], bytes: 0, end: null, lastError: null, lastStderr: null, spawnError: null },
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
      if (!(await exists(assets))) return
      for (const assetId of await readdir(assets)) {
        const dir = join(assets, assetId, 'runs')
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
          const l = known ?? makeLive(record, folder)
          l.record = record
          runs.set(runId, l)
          if (ended(record.view.state)) {
            l.foreign = false
            l.resolveEnded()
            if (!known) await settleDecision(l)
            continue
          }
          l.foreign = record.owner !== null && (await ownerAlive(record.owner, runId))
          if (!l.foreign) await closeLost(l)
        }
      }
    })
    const settled = reading.catch(() => undefined)
    loading.set(key, settled)
    return reading
  }

  const closeLost = async (l: Live<P, S>): Promise<void> => {
    await dropAiDraft(l)
    l.record.view = { ...l.record.view, state: 'failed', stopping: false, ahead: null, endedAt: now(), failure: { reason: LOST, detail: null } }
    await save(l)
    l.resolveEnded()
  }

  /** Whether the stage already holds this run's result: its draft came from the run, or an edit is the run's. */
  const takenIntoStage = async (l: Live<P, S>): Promise<boolean> => {
    const { target, runId } = l.record.view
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
      if (view.decision === 'waiting' && (await takenIntoStage(l))) {
        l.record.view = { ...view, decision: 'accepted' }
        note(l, '앱이 꺼지기 전에 작업본에 넣은 결과라 받아들인 것으로 기록합니다.')
      } else if (view.decision === 'waiting' || !l.record.aiDraft) return
      await dropAiDraft(l)
      await save(l)
    }
    try {
      if (!l.record.method) return await recover()
      const { target, state } = l.record.view
      if (state !== 'done') return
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
    if (!draftId) return
    const { target, runId } = l.record.view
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

  const queued = (): Live<P, S>[] =>
    [...runs.values()].filter((l) => !l.foreign && l.record.view.state === 'queued').sort((a, b) => a.record.view.queuedAt.localeCompare(b.record.view.queuedAt))

  /** Keeps `ahead` right for every waiting run. */
  const renumberQueue = (): void => {
    queued().forEach((l, i) => {
      if (l.record.view.ahead === i) return
      l.record.view = { ...l.record.view, ahead: i }
      void save(l).catch(() => undefined)
      emit(l)
    })
  }

  const pump = (): void => {
    let running = [...runs.values()].filter((l) => !l.foreign && l.record.view.state === 'running').length
    for (const l of queued()) {
      if (running >= limit) break
      running++
      l.record.view = { ...l.record.view, state: 'running', ahead: null, startedAt: now() }
      note(l, '실행을 시작합니다.')
      void launch(l).catch((error: unknown) => finishFailed(l, '실행을 시작하지 못했습니다.', errorText(error)))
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

  const preparedOf = async (l: Live<P, S>): Promise<P> => (await savedPreparation(l)) ?? (l.prepared = await opts.bridge.prepare(l.record.request))

  // ---------- starting ----------

  const refuse = (error: string, run: RunView | null = null): RunActResult => ({ ok: false, error, run })

  const startProblem = (request: RunStartRequest): string | null => {
    const { worker, task } = request
    if (request.editorSelection && (worker.type !== 'cli' || task.kind !== 'redo' || task.redo.kind !== 'painted')) return '고른 칸을 다시 요청해 주세요'
    if (task.kind === 'redo' && task.redo.kind === 'cuts' && !((isMotionStage(request.target.stageId) || ['06-poses', '04-frames'].includes(request.target.stageId)) && opts.bridge.prepareStageCli)) return '정한 컷만 다시는 동작, 06 자세, 04 프레임에서 쓸 수 있습니다'
    if (task.kind === 'redo' && task.redo.kind === 'painted' && task.redo.cells.length === 0) return '칠한 곳이 없어 다시 요청할 수 없습니다'
    if (worker.type === 'app') {
      if (!opts.bridge.runPixelStage) return '단계 스크립트를 돌릴 단계 정보가 없습니다'
      return null
    }
    if (!RUN_TOOLS.includes(worker.choice.tool)) return `모르는 프로그램입니다: ${String(worker.choice.tool)}`
    // M12e: agy only draws new pictures (01 시안, 07 방향, a motion's sheet); it has no aixel tools to change cells.
    const drawing = ['01-design', DIRECTIONS_STAGE, '04-frames', '06-poses'].includes(request.target.stageId) || isMotionStage(request.target.stageId)
    if (worker.choice.tool === 'agy' && (!drawing || task.kind === 'check' || task.kind === 'method')) return 'agy는 그림을 새로 그리는 요청(01 시안, 07 방향, 동작과 프레임 그림)에만 쓸 수 있습니다'
    return modelProblem(worker.choice.model) ?? modelProblem(worker.choice.effort)
  }

  const queuedView = (request: RunStartRequest, runId: string, number: number, baseHash: string | null, inputs: NonNullable<RunView['inputs']>, warning?: string): RunView => {
    return {
      runId,
      number,
      target: request.target,
      task: request.task,
      worker: request.worker,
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

  const openTarget = async (target: RunTarget) => openAsset(await openLibrary(target.root), target.assetId)

  const startMethod = async (request: RunStartRequest): Promise<RunActResult> => {
    const { target } = request
    const { root, assetId, stageId } = target
    const runId = newRunId()
    const folder = runFolder(root, assetId, runId)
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
        await save(l)
        if (publishes) await setMethodRun(opened, stageId, runId)
        runs.set(runId, l)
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

  const start = async (request: RunStartRequest, companionOf?: string): Promise<RunActResult> => {
    const problem = startProblem(request)
    if (problem) return refuse(problem)
    const root = resolve(request.target.root)
    await load(root)
    const target: RunTarget = { ...request.target, root }
    if (request.worker.type === 'cli' && request.task.kind === 'method') return startMethod({ ...request, target })
    let prepared: P
    try {
      prepared = await opts.bridge.prepare({ ...request, target })
    } catch (error) {
      return refuse(errorText(error))
    }
    if (prepared.workerOverride) request = { ...request, worker: prepared.workerOverride }
    const sourceRun = prepared.draft?.origin?.runId
    const producer = sourceRun ? runs.get(sourceRun)?.record.view : undefined
    if ((target.stageId === DIRECTIONS_STAGE || target.stageId === '06-parts') && request.task.kind === 'check' && request.worker.type === 'cli' &&
        producer?.worker.type === 'cli' && producer.worker.choice.tool === request.worker.choice.tool) {
      return refuse(`그림을 작업한 ${RUN_TOOL_LABELS[request.worker.choice.tool]} 대신 다른 모델을 골라 주세요`)
    }
    const runId = newRunId()
    const folder = runFolder(root, target.assetId, runId)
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
      baseHash = await createAiDraft(prepared.asset, target.stageId, runId, doc)
      aiDraft = openAiDraft(prepared.asset, target.stageId, runId).stageId
    }
    const number = await nextNumber(root)
    const view: RunView = {
      ...queuedView({ ...request, target }, runId, number, baseHash, (prepared.inputs ?? []).map(({ stageId, version }) => ({ stageId, version }))),
      ...(companionOf ? { companionOf } : {})
    }
    mkdirSync(join(folder, 'work'), { recursive: true })
    const l = makeLive({ version: 1, view, request: { ...request, target }, aiDraft, fresh: draftStart?.from === 'document', candidateIds: [], owner }, folder)
    l.prepared = prepared
    // A new stage run of the same stage cuts the ones before it (redo). They are picked in the same step that
    // registers this run, so of two starts that overlap the later one cuts the earlier, never both each other.
    // Runs another process holds are left to it. On 01 a run cuts only its own AI's (M12e: Codex and agy draw side by side).
    const sameDrawer = (o: Live<P, S>): boolean => target.stageId !== '01-design' ||
      (o.record.request.worker.type === 'cli' && request.worker.type === 'cli' && o.record.request.worker.choice.tool === request.worker.choice.tool)
    const before =
      request.task.kind === 'check'
        ? []
        : libraryRuns(root).filter(
            (o) => !o.foreign && !ended(o.record.view.state) && o.record.view.task.kind !== 'check' && sameTarget(o.record.view.target, target) && sameDrawer(o) &&
              (o.record.view.task.kind === 'body') === (request.task.kind === 'body')
          )
    runs.set(runId, l)
    if (opts.bridge.serializePreparedRun) await writeJsonAtomic(join(folder, 'prepared.json'), opts.bridge.serializePreparedRun(prepared))
    await save(l)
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

  const retry = async (runId: string): Promise<RunActResult> => {
    const previous = runs.get(runId)?.record
    // Any stopped AI run is sent again as it was: after a login, or after its cause was fixed.
    if (!previous || previous.view.state !== 'failed' || previous.view.worker.type !== 'cli') return refuse('다시 보낼 멈춘 실행을 찾지 못했습니다.')
    if (retrying.has(runId)) return refuse('이 요청을 이미 다시 보내고 있습니다.')
    // A 둘 다 request is one batch (rooted at its first run): the other AI's runs in it do not count as more recent,
    // so each AI can be logged in to and retried in turn.
    const batchOf = (run: RunView): string => run.companionOf ?? run.runId
    const toolOf = (run: RunView): string => run.worker.type === 'cli' ? run.worker.choice.tool : run.worker.type
    const inBatch = libraryRuns(previous.view.target.root).some(({ record }) => record.view.companionOf === previous.view.runId) || !!previous.view.companionOf
    if (libraryRuns(previous.view.target.root).some(({ record }) =>
      !(inBatch && batchOf(record.view) === batchOf(previous.view) && toolOf(record.view) !== toolOf(previous.view)) &&
      sameTarget(record.view.target, previous.view.target) && (!ended(record.view.state) ||
        (record.view.number > previous.view.number && record.view.task.kind === previous.view.task.kind))
    )) return refuse('이 단계에 더 최근 요청이 있습니다. 그 실행을 확인해 주세요.')
    retrying.add(runId)
    try {
      // A retried run asks its own AI again; the other one of a 둘 다 request has its own result.
      const { withAgy: _both, ...again } = previous.request
      return await start(again, inBatch ? batchOf(previous.view) : undefined)
    } finally {
      retrying.delete(runId)
    }
  }

  const sameTarget = (a: RunTarget, b: RunTarget): boolean => resolve(a.root) === resolve(b.root) && a.assetId === b.assetId && a.stageId === b.stageId

  const launch = async (l: Live<P, S>): Promise<void> => {
    await save(l)
    emit(l)
    const { view, request, method } = l.record
    const prepared = method ? null : await preparedOf(l)
    if (l.cancelRequested) return finishCanceled(l)
    if (request.worker.type === 'app') {
      if (!prepared) throw new Error('실행할 단계 정보가 없습니다.')
      return runScript(l, prepared)
    }
    const choice = request.worker.choice
    const design = view.target.stageId === '01-design' && request.task.kind !== 'check' && opts.bridge.prepareDesignRun
    const designRun = method?.generation ? { ...method.generation, prompt: method.prompt } : design && prepared ? await design(prepared, l.workDir) : null
    const stageCli = prepared ? await opts.bridge.prepareStageCli?.(prepared, l.workDir) : null
    if (l.cancelRequested) return finishCanceled(l)
    const { task, editorSelection } = request
    const standalone = !!stageCli && !stageCli.withMcp
    if (editorSelection && standalone) throw new Error('이 단계에서는 고른 칸을 다시 요청할 수 없습니다')
    if (method) {
      l.process.token = issueMethodKey(l, method).token
    } else if (!standalone && prepared) {
      const cuts = editorSelection ? [editorSelection.frameId]
        : task.kind === 'redo' && task.redo.kind === 'cuts' ? task.redo.frameIds : prepared.editableCuts
      const scope = editorSelection && task.kind === 'redo' && task.redo.kind === 'painted'
        ? { cells: true, finish: null, durations: false, painted: task.redo.cells, layerId: editorSelection.layerId }
        : prepared.scope
      l.process.token = opts.keys.issue({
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
    if (designRun) l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done: 0, total: designRun.count } }
    const located = await findTool(choice.tool, opts.toolPaths?.[choice.tool] ?? null)
    if ('problem' in located) return finishFailed(l, located.problem, null)
    let env = await toolEnv(located.path)
    try {
      env = withAccount(choice.tool, choice.account, env)
    } catch (error) {
      return finishFailed(l, errorText(error), null)
    }
    const accountVariable = ACCOUNT_ENV[choice.tool]
    const accountOverride = accountVariable && env[accountVariable]
    if (accountOverride) l.record.view = { ...l.record.view, accountOverride }
    const prompt = [method?.prompt ?? stageCli?.prompt ?? designRun?.prompt ?? prepared?.prompt ?? '']
    // Design redraws already get their exact area in painted-mask.png.
    if (task.kind === 'redo' && task.redo.kind === 'painted' && !designRun) {
      prompt.push(await paintedArea(task.redo.cells, l.workDir))
    }
    if (editorSelection) prompt.push(`컷 ID ${editorSelection.frameId}, 레이어 ID ${editorSelection.layerId}를 사용하세요.`)
    const spec: LaunchSpec = {
      prompt: prompt.join('\n\n'),
      cwd: l.workDir,
      mcpUrl: standalone ? '' : await opts.mcpUrl(),
      token: l.process.token ?? '',
      write: designRun || stageCli?.write ? [l.workDir] : [],
      commands: choice.tool === 'claude' ? [stageCli?.command ?? designRun?.command].filter((command) => command !== undefined) : [],
      design: designRun !== null,
      standalone,
      imagesOnly: stageCli?.imagesOnly,
      images: method?.generation?.images ?? stageCli?.images,
      methodRun: !!method,
      choice
    }
    if (spec.commands.length > 0) {
      env.BASH_DEFAULT_TIMEOUT_MS = String(COMMAND_TIMEOUT_MS)
      env.BASH_MAX_TIMEOUT_MS = String(COMMAND_TIMEOUT_MS)
    }
    if (choice.tool === 'claude') {
      const ruleProblem = claudeRuleProblem(spec)
      if (ruleProblem) return finishFailed(l, ruleProblem, null)
    }
    const groupReviews = stageCli?.reviewGroups?.flatMap((group) => [group, group])
    const answers: (string | null)[] = []
    if (choice.tool === 'agy') {
      const count = designRun?.count ?? stageCli?.draws
      if (!count) return finishFailed(l, 'agy는 그림을 새로 그리는 요청에만 쓸 수 있습니다. 이 요청은 도구로 칸을 고치거나 그림을 검토하니 Codex나 Claude를 골라 주세요.', null)
      l.tool.agy = { sessions: new Set(), since: Date.now(), count, exact: !designRun, brain: agyBrain(env), login: false }
    }
    const toolArgs = choice.tool === 'claude' ? claudeArgs : choice.tool === 'agy' ? agyArgs : codexArgs
    if (choice.tool === 'codex' && l.process.token) env[KEY_ENV] = l.process.token
    if (l.cancelRequested) return finishCanceled(l)
    const startProcess = (first?: string | null): void => {
      if (l.process.killTimer) clearTimeout(l.process.killTimer)
      l.process.killTimer = null
      l.output.end = null
      l.output.lastError = null
      l.output.lastStderr = null
      l.output.spawnError = null
      if (stageCli?.repeatOnce) {
        l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done: first === undefined ? 0 : 1, total: 2 } }
        note(l, first === undefined ? '첫 번째 그림 검토를 시작합니다.' : '두 번째 그림 검토를 시작합니다.')
      }
      const group = groupReviews?.[answers.length]
      if (group && groupReviews) {
        l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done: answers.length, total: groupReviews.length } }
        note(l, `부위 그림 검토 ${answers.length + 1}/${groupReviews.length}`)
      }
      const shown = group ? { ...spec, ...group } : spec
      l.tool.looking = shown.imagesOnly ? { images: (shown.images ?? []).map((file) => resolve(l.workDir, file)), opened: new Set(), failed: new Map() } : null
      const args = toolArgs(shown)
      // A picture agy writes is newer than this (a second's slack for the file system's clock).
      if (l.tool.agy) l.tool.agy.since = Date.now() - 1000
      const child = spawn(located.path, args, { cwd: l.workDir, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      l.process.child = child
      const finish = (): void => {
        if (l.process.child !== child) return
        if (groupReviews && answers.length < groupReviews.length - 1) {
          void finishProcess(l, (answer) => {
            answers.push(answer)
            startProcess()
          })
          return
        }
        void finishProcess(l, stageCli?.repeatOnce && first === undefined ? startProcess : undefined,
          groupReviews ? JSON.stringify(answers) : first, groupReviews?.length)
      }
      const read = createLineReader(choice.tool)
      const what = [choice.account && `계정 ${choice.account}`, choice.model && `모델 ${choice.model}`, choice.effort && `깊이 ${choice.effort}`].filter(Boolean).join(' · ')
      note(l, `${RUN_TOOL_LABELS[choice.tool]}를 시작합니다.${what ? ` (${what})` : ''}`)
      emit(l)
      splitLines(child.stdout!, (line) => {
        writeOutput(l, line)
        let changed = false
        for (const e of read(line)) {
          if (e.session) l.tool.agy?.sessions.add(e.session)
          if (e.end && !l.tool.agy?.login) {
            l.output.end = e.end
            if (l.cancelRequested && !l.record.view.lateResultRefused) {
              l.record.view = { ...l.record.view, lateResultRefused: true }
              note(l, '취소한 뒤에 온 결과라 받지 않았습니다.')
            }
          }
          if (e.error) l.output.lastError = e.error
          if (e.opened && l.tool.looking) {
            const file = resolve(l.workDir, e.opened)
            l.tool.looking.opened.add(file)
            l.tool.looking.failed.delete(file)
          }
          if (e.readFailed) l.tool.looking?.failed.set(resolve(l.workDir, e.readFailed.path), e.readFailed.error)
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
        if (line.trim()) l.output.lastStderr = oneLine(line, 300)
        // agy without a login waits a minute for a browser login no one does here: stop it and say so.
        if (l.tool.agy && !l.tool.agy.login && /^Authentication required/i.test(line.trim())) {
          l.tool.agy.login = true
          l.output.end = { ok: false, message: 'agy 로그인이 필요합니다 (Authentication required).' }
          note(l, 'agy 로그인이 필요해 멈춥니다.')
          terminate(l)
        }
      })
      child.on('error', (error: NodeJS.ErrnoException) => {
        l.output.spawnError = `${located.path}을(를) 실행하지 못했습니다${error.code ? ` (${error.code})` : ''}: ${error.message}`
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

  const terminate = (l: Live<P, S>): void => {
    const child = l.process.child
    if (!child) return
    signalGroup(child, 'SIGTERM')
    l.process.killTimer ??= setTimeout(() => signalGroup(child, 'SIGKILL'), grace)
  }

  const runScript = async (l: Live<P, S>, prepared: P): Promise<void> => {
    const run = opts.bridge.runPixelStage
    if (!run) return finishFailed(l, '단계 스크립트를 돌릴 단계 정보가 없습니다', null)
    const abort = new AbortController()
    l.process.abort = abort
    note(l, `단계 스크립트를 시작합니다: ${l.record.request.worker.type === 'app' ? l.record.request.worker.name : ''}`)
    emit(l)
    try {
      const result = await run(prepared, l.workDir, {
        signal: abort.signal,
        progress: (line, done, total) => {
          note(l, line)
          l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done, total } }
          emit(l)
        }
      })
      if (l.cancelRequested) return finishCanceled(l, true)
      l.scriptResult = result
      await writeJsonAtomic(join(l.workDir, 'result.json'), result)
      // A check (다시 검사) makes no picture: nothing waits to be accepted.
      if (l.record.request.task.kind === 'check') await finishDone(l, '검사를 다시 했습니다.', 'accepted')
      else if (result.keptDraft) await finishFailed(l, '요청한 변형 수를 채우지 못해 작업본을 그대로 두었습니다.', null)
      else await finishDone(l, '단계 스크립트가 끝났습니다.', 'waiting')
    } catch (error) {
      if (l.cancelRequested) return finishCanceled(l)
      await finishFailed(l, '단계 스크립트가 실패했습니다.', errorText(error))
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
    l.record.view = { ...l.record.view, stopping: false, ahead: null, endedAt: now(), ...patch }
    note(l, line)
    await save(l)
    if (!(l.record.method && l.busy)) publishClosed(l)
  }

  const finishFailed = async (l: Live<P, S>, reason: string, detail: string | null): Promise<void> => {
    if (ended(l.record.view.state)) return
    if (l.cancelRequested) return finishCanceled(l)
    await cutKey(l)
    await dropAiDraft(l)
    await close(l, { state: 'failed', failure: { reason, detail } }, `종료: 실패 · ${reason}${detail ? ` (${oneLine(detail, 200)})` : ''}`)
  }

  const finishCanceled = async (l: Live<P, S>, late = false): Promise<void> => {
    if (ended(l.record.view.state)) return
    await cutKey(l)
    await dropAiDraft(l)
    const lateResultRefused = l.record.view.lateResultRefused || late
    await close(l, { state: 'canceled', lateResultRefused }, `종료: 취소 · ${l.record.view.cancelReason ?? USER_CANCEL} · 작업본은 그대로입니다`)
  }

  const finishDone = async (l: Live<P, S>, message: string | null, decision: 'waiting' | 'accepted'): Promise<void> => {
    await close(l, { state: 'done', message, decision }, `종료: 끝남${message ? ` · ${oneLine(message, 200)}` : ''}`)
  }

  const issueMethodKey = (l: Live<P, S>, method: MethodRecord) => {
    const { runId, target } = l.record.view
    return opts.keys.issue({
      runId, libraryRoot: target.root, assets: [target.assetId], stageId: target.stageId,
      permission: method.permission, methodId: method.id, methodScope: method.scope,
      ...(l.record.aiDraft ? { aiDraft: l.record.aiDraft } : {})
    })
  }

  const finishMethod = async (l: Live<P, S>, method: MethodRecord, answer: string | null) => {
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
        ...methodContext(asset, view, l.workDir, method), scope: method.scope,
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
      await finishDone(l, [complete?.message, method.warning, answer].filter(Boolean).join('\n') || null, l.record.aiDraft ? 'waiting' : 'accepted')
    })
  }

  const finishProcess = async (
    l: Live<P, S>, repeat?: (answer: string | null) => void, first?: string | null, reviewCount?: number
  ): Promise<void> => {
    if (ended(l.record.view.state) || l.busy) return
    l.busy = true
    try {
      if (l.cancelRequested) return await finishCanceled(l)
      if (l.record.method && l.process.token) await opts.keys.seal(l.process.token)
      await cutKey(l)
      const code = l.process.child?.exitCode ?? null
      const signal = l.process.child?.signalCode ?? null
      if (l.output.spawnError) return await finishFailed(l, '프로그램을 실행하지 못했습니다.', l.output.spawnError)
      if (l.output.end?.ok === false) return await finishFailed(l, 'AI가 일을 끝내지 못하고 멈췄습니다.', withReadErrors(l.output.end.message ?? l.output.lastError, l.tool.looking))
      if (code !== 0) {
        const how = signal ? `신호 ${signal}로 끝났습니다` : `끝 코드 ${code ?? '없음'}로 끝났습니다`
        return await finishFailed(l, `프로그램이 ${how}.`, withReadErrors(l.output.lastError ?? l.output.lastStderr, l.tool.looking))
      }
      if (!l.output.end) return await finishFailed(l, '프로그램이 끝 보고 없이 끝났습니다.', withReadErrors(l.output.lastStderr, l.tool.looking))
      const blind = l.tool.looking && notSeen(l.tool.looking, l.record.request.worker, l.output.end.message)
      if (blind) return await finishFailed(l, '검토 모델이 그림을 보지 못해 판단하지 않았습니다.', withReadErrors(blind, l.tool.looking))
      if (l.tool.agy) {
        const copied = await collectAgyPictures(l.tool.agy.brain, l.tool.agy.sessions, l.tool.agy.since, join(l.workDir, 'out'), l.tool.agy.count, l.tool.agy.exact)
        if (l.cancelRequested) return await finishCanceled(l)
        if (copied === 0) return await finishFailed(l, 'agy가 그림을 만들지 않고 끝났습니다.', oneLine(l.output.end.message || '받은 그림이 없습니다.', 350))
        note(l, `agy 그림 ${copied}장을 가져왔습니다.`)
      }
      if (repeat) {
        if (l.cancelRequested) return await finishCanceled(l)
        repeat(l.output.end.message)
        return
      }
      const { view, request } = l.record
      if (l.record.method) return await finishMethod(l, l.record.method, l.output.end.message)
      if (view.target.stageId === '01-design' && request.task.kind !== 'check' && opts.bridge.readDesignOutputs && opts.bridge.appendDesignCandidates && l.prepared) {
        const outputs = await opts.bridge.readDesignOutputs(l.prepared, l.workDir)
        const fromCandidate = request.task.kind === 'redo' ? request.task.design?.fromCandidate ?? undefined : undefined
        const tool = request.worker.type === 'cli' ? request.worker.choice.tool : undefined
        if (outputs.length === 0) {
          const missing = '실행 폴더의 out에 시안 PNG가 없습니다.'
          if (tool === 'codex') {
            const detail = l.output.end.message || l.output.lastError || missing
            return await finishFailed(l, 'Codex가 그림을 만들지 않고 끝났습니다.', oneLine(detail, 350))
          }
          return await finishFailed(l, '실행 결과를 정리하지 못했습니다.', missing)
        }
        const prepared = l.prepared
        const verifyDesignInputs = opts.bridge.verifyDesignInputs
        const added = await opts.bridge.appendDesignCandidates(
          view.target,
          outputs.map((o) => {
            const from = o.fromCandidate ?? fromCandidate
            return { file: o.file, runId: view.runId, ...(tool ? { tool } : {}), ...(from ? { fromCandidate: from } : {}), ...(o.note ? { note: o.note } : {}), ...(o.inputs ? { inputs: o.inputs } : {}) }
          }),
          () => {
            if (l.cancelRequested) throw new Error('취소한 실행의 시안은 받지 않습니다')
          },
          verifyDesignInputs && (() => verifyDesignInputs(prepared))
        )
        l.record.candidateIds = added.map((c) => c.id)
        l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done: added.length } }
        return await finishDone(l, l.output.end.message, 'accepted')
      }
      const guard = (): void => {
        if (l.cancelRequested) throw new Error('취소한 실행의 결과는 받지 않습니다')
      }
      const notes: string[] = []
      const document = l.prepared && await opts.bridge.completeStageCli?.(
        l.prepared, l.workDir, l.output.end.message, guard, first, view.runId, (note) => notes.push(note)
      )
      if (l.cancelRequested) return await finishCanceled(l)
      if (document) {
        if (!l.record.aiDraft || !l.prepared) throw new Error('그림을 넣을 AI 작업본이 없습니다')
        const store = openAiDraft(l.prepared.asset, view.target.stageId, view.runId)
        const draft = await store.readDraft()
        // The run's copy has no origin of its own (createAiDraft); accepting takes its cells or document, not the origin.
        await store.replaceDraft(document, `run:${view.runId}`, draft.origin ?? { inputs: [], startedFrom: null, runId: view.runId }, draft, guard)
      }
      if (first !== undefined) {
        l.record.view = { ...l.record.view, progress: { ...l.record.view.progress, done: reviewCount ?? 2 } }
      }
      const summary = reviewCount ? '부위마다 그림을 따로 두 번 검토했습니다.'
        : first === undefined ? l.output.end.message : view.target.stageId === '06-poses'
        ? [first && `첫 번째 검토\n${first}`, l.output.end.message && `두 번째 검토\n${l.output.end.message}`].filter(Boolean).join('\n\n')
        : '그림을 따로 두 번 검토했습니다.'
      await finishDone(l, notes.length ? [summary, ...notes].filter(Boolean).join('\n') : summary, l.record.aiDraft ? 'waiting' : 'accepted')
    } catch (error) {
      if (l.cancelRequested) await finishCanceled(l)
      else await finishFailed(l, '실행 결과를 정리하지 못했습니다.', errorText(error))
    } finally {
      l.busy = false
      if (l.record.method && ended(l.record.view.state)) publishClosed(l)
    }
  }

  // ---------- cancel ----------

  const cancel = async (runId: string, reason = USER_CANCEL): Promise<RunActResult> => {
    const l = runs.get(runId)
    if (!l) return refuse('없는 실행입니다')
    const { state } = l.record.view
    if (ended(state)) return refuse('이미 끝난 실행입니다', l.record.view)
    if (l.publishing) return refuse('이미 실행 결과를 등록하는 중입니다.', l.record.view)
    if (l.foreign) return refuse(`다른 프로그램(프로세스 ${l.record.owner?.pid ?? '?'})에서 도는 실행이라 여기서 끊을 수 없습니다`, l.record.view)
    l.cancelRequested = true
    if (state === 'queued') {
      l.record.view = { ...l.record.view, cancelReason: reason }
      await finishCanceled(l)
      return { ok: true, run: l.record.view, message: `실행 ${l.record.view.number}${josa(l.record.view.number, '을', '를')} 취소했습니다 · 작업본은 그대로입니다` }
    }
    l.record.view = { ...l.record.view, stopping: true, cancelReason: reason }
    emit(l)
    // The key goes first: from here on the run writes nothing, and a save under way finishes before this resolves.
    await cutKey(l)
    await save(l)
    l.process.abort?.abort()
    if (termDelay > 0) note(l, `열쇠를 끊었습니다. ${Math.round(termDelay / 1000)}초 뒤 프로그램을 끝냅니다.`)
    if (termDelay > 0) await Promise.race([l.ended, sleep(termDelay)])
    if (l.process.child) terminate(l)
    else if (!l.process.abort) await finishCanceled(l)
    await Promise.race([l.ended, sleep(grace + 3000)])
    return { ok: true, run: l.record.view, message: `실행 ${l.record.view.number}${josa(l.record.view.number, '을', '를')} 취소했습니다 · 작업본은 그대로입니다` }
  }

  // ---------- result, accept, discard ----------

  const result = async (runId: string): Promise<RunResult | null> => {
    const l = runs.get(runId)
    if (!l || l.record.view.state !== 'done') return null
    const { view } = l.record
    const asset = await openTarget(view.target)
    if (l.record.method) return methodResult(asset, view, l.record.method, l.workDir, l.record.aiDraft, l.record.candidateIds)
    const ctx = { blobs: asset.blobs }
    const sheet = FRAME_SHEET_STAGES.includes(view.target.stageId)
    const frameId = l.record.request.editorSelection?.frameId
    const preview: typeof previewDataUrl = frameId
      ? (doc, ctx) => previewDataUrl(doc, ctx, frameId)
      : (isMotionStage(view.target.stageId) && opts.bridge.motionPreview) || (sheet ? sheetPreview : previewDataUrl)
    const stage = new StageStore<PixelDocument>(asset, view.target.stageId)
    const mineDraft = (await stage.hasDraft()) ? await stage.readDraft() : null
    const empty: RunResult = {
      runId,
      canTakeUnderlay: view.decision === 'waiting' && canTakeUnderlay(l.record) &&
        (mineDraft?.document.layers?.some((layer) => layer.kind === 'pixel' || layer.kind === 'rig-part') ?? false),
      aiHash: '',
      draftHash: mineDraft ? documentHash(mineDraft.document) : '',
      aiCells: [],
      mineCount: 0,
      overlaps: [],
      outsidePainted: [],
      candidateIds: [...l.record.candidateIds],
      edits: [],
      beforePreview: null,
      afterPreview: null
    }
    if (view.decision !== 'waiting') return empty
    if (view.worker.type === 'app') return scriptResult(l, empty, mineDraft?.document ?? null, ctx, preview)
    if (!l.record.aiDraft) return empty
    const aiStore = openAiDraft(asset, view.target.stageId, runId)
    const aiDraft = await aiStore.readDraft()
    const base = await readAiBase(asset, view.target.stageId, runId)
    // A fresh start replaces the draft: only the AI's cells against its start are shown, nothing to pick.
    const mine = l.record.fresh ? base : (mineDraft?.document ?? base)
    const cmp = await compareRun(base, aiDraft.document, mine, ctx)
    const edits = await Promise.all(
      aiDraft.history.done.map(async (id) => {
        const bundle = await aiStore.readEdit(id)
        return { id, reason: bundle.reason, cells: bundle.changes.reduce((n, c) => n + changedCells(c), 0) }
      })
    )
    const painted = view.task.kind === 'redo' && view.task.redo.kind === 'painted' ? view.task.redo.cells : null
    return {
      ...empty,
      aiHash: documentHash(aiDraft.document),
      aiCells: cmp.aiCells,
      mineCount: cmp.mineCount,
      overlaps: cmp.overlaps,
      // Every cell the AI changed counts, also those the person changed too (overlaps).
      outsidePainted: painted ? outsidePainted([...cmp.aiCells, ...cmp.overlaps], painted) : [],
      edits,
      rig: cmp.rig.changed ? { summary: cmp.rig.summary, blocked: cmp.rig.blocked } : null,
      ...(cmp.finish ? { finish: cmp.finish } : {}),
      beforePreview: await preview(isMotionStage(view.target.stageId) && !frameId ? mineDraft?.document ?? base : base, ctx),
      afterPreview: await preview(aiDraft.document, ctx),
      ...(comparesJoints(view.target.stageId) ? { jointComparison: { before: rigSnapshot(base), after: rigSnapshot(aiDraft.document) } } : {}),
      directionPictures: view.target.stageId === DIRECTIONS_STAGE ? await directionPictures(asset, aiDraft.document, await runSetup(asset, view)) : null,
      ...sheet ? { frameSheet: frameSheet(aiDraft.document) } : {}
    }
  }

  /** The 06 (or 04) version a 07 run drew its directions from, or null for records from before pinned inputs. */
  const runSetup = async (asset: AssetHandle, view: RunView): Promise<PixelDocument | null> => {
    const pinned = view.inputs?.[0]
    if (!pinned) return null
    return (await new StageStore<PixelDocument>(asset, pinned.stageId).readVersion(pinned.version)).document
  }

  const readScriptResult = async (l: Live<P, S>): Promise<S> => {
    if (l.scriptResult) return l.scriptResult
    if (!opts.bridge.parseScriptResult) throw new Error('앱을 다시 켜서 이 스크립트 결과를 읽을 수 없습니다. 다시 돌려 주세요')
    l.scriptResult = opts.bridge.parseScriptResult(JSON.parse(await readFile(join(l.workDir, 'result.json'), 'utf8')) as unknown)
    return l.scriptResult
  }

  const scriptResult = async (l: Live<P, S>, empty: RunResult, mine: PixelDocument | null, ctx: { blobs: BlobStore }, preview: typeof previewDataUrl): Promise<RunResult> => {
    const script = await readScriptResult(l)
    if (script.methodScript) {
      if (!opts.bridge.scriptPreview) throw new Error('그림 결과를 표시할 수 없습니다.')
      return { ...empty, aiHash: documentHash(script.document), ...await opts.bridge.scriptPreview(await preparedOf(l), script) }
    }
    const out = script.document
    const joints = comparesJoints(l.record.view.target.stageId)
    const prepared = joints ? await savedPreparation(l) : null
    const before = joints ? prepared?.baseDocument ?? prepared?.draft?.document ?? null : mine
    const cmp = before ? await compareRun(before, out, before, ctx) : null
    return {
      ...empty,
      aiHash: documentHash(out),
      aiCells: cmp && cmp.problems.length === 0 ? cmp.aiCells : [],
      ...(cmp?.finish ? { finish: cmp.finish } : {}),
      beforePreview: before ? await preview(before, ctx) : null,
      afterPreview: await preview(out, ctx),
      ...(joints ? { jointComparison: { before: before ? rigSnapshot(before) : null, after: rigSnapshot(out) } } : {}),
      ...FRAME_SHEET_STAGES.includes(l.record.view.target.stageId) ? { frameSheet: frameSheet(out) } : {}
    }
  }

  /** The decision is saved before the AI draft goes, so a stop in between leaves a decided run, never a lost copy. */
  const decide = async (l: Live<P, S>, decision: 'accepted' | 'discarded', message: string): Promise<RunActResult> => {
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

  const accept = async (request: RunAcceptRequest): Promise<RunActResult> => {
    const l = runs.get(request.runId)
    if (!l) return refuse('없는 실행입니다')
    const { view } = l.record
    if (view.state !== 'done' || view.decision !== 'waiting') return refuse('받아들일 결과가 없는 실행입니다', view)
    if (l.busy) return refuse('이 실행의 결과를 처리하는 중입니다', view)
    l.busy = true
    try {
      if (request.destination === 'underlay' && !canTakeUnderlay(l.record)) return refuse('이 실행의 결과는 밑바탕으로 받을 수 없습니다', view)
      if (l.record.method) {
        const { method, aiDraft } = l.record
        if (!aiDraft) return refuse('받아들일 AI 작업본이 없습니다.', view)
        const asset = await openTarget(view.target)
        return await withMethodRunLock(asset, view.target.stageId, async () => {
          const taken = await acceptMethod(asset, view, method, l.workDir, aiDraft, request, join(l.folder, 'run.json'))
          return decide(l, 'accepted', taken?.bundle ? `실행 ${view.number}의 결과를 작업본에 넣었습니다` : `실행 ${view.number}: 넣을 편집이 없어 작업본은 그대로입니다`)
        })
      }
      const prepared = await preparedOf(l)
      const guard = (): void => {
        if (l.record.view.decision !== 'waiting') throw new Error('이미 받아들였거나 버린 실행입니다')
      }
      const asset = await openAsset(await openLibrary(view.target.root), view.target.assetId)
      if (view.worker.type === 'app') {
        const res = await readScriptResult(l)
        if (documentHash(res.document) !== request.aiHash) return refuse('결과가 바뀌었습니다. 다시 보고 받아들여 주세요', view)
        if (!opts.bridge.acceptPixelStage) return refuse('단계 스크립트 결과를 넣을 단계 정보가 없습니다', view)
        await opts.bridge.acceptPixelStage(prepared, res, view.runId, guard)
        return await decide(l, 'accepted', `실행 ${view.number}의 결과를 작업본에 넣었습니다`)
      }
      const aiStore = openAiDraft(asset, view.target.stageId, view.runId)
      const aiDraft = await aiStore.readDraft()
      if (documentHash(aiDraft.document) !== request.aiHash) return refuse('AI 작업본이 결과를 본 뒤 바뀌었습니다. 다시 보고 받아들여 주세요', view)
      if (request.destination === 'underlay') {
        const selection = l.record.request.editorSelection
        const source = selection ? '고른 곳만 다시'
          : view.task.kind === 'redo' && view.task.redo.kind === 'painted' ? '칠한 곳만 다시' : 'AI에게 다시 요청'
        const ctx = { blobs: asset.blobs }
        const frameId = selection?.frameId ?? aiDraft.document.frames[0].id
        const png = encodePng(await renderFrame(aiDraft.document, ctx, frameId, PREVIEW_KINDS, true))
        await opts.bridge.withStageAcceptance(prepared, view.runId, () => takeUnderlay({
          stage: new StageStore<PixelDocument>(asset, view.target.stageId), ctx, png, frameId, draftHash: request.draftHash,
          source: `${source} · ${view.number}번`, runId: view.runId, guard
        }), guard)
        return await decide(l, 'accepted', `실행 ${view.number}의 그림을 밑바탕으로 받았습니다`)
      }
      if (l.record.fresh) {
        if (!opts.bridge.acceptFreshDocument) return refuse('새로 시작한 결과를 작업본에 넣을 단계 정보가 없습니다', view)
        if (((await stageDraftHash(asset, view.target.stageId)) ?? '') !== request.draftHash) return refuse('결과를 본 뒤 작업본이 바뀌었습니다. 결과를 다시 보고 받아들여 주세요', view)
        await opts.bridge.acceptFreshDocument(prepared, aiDraft.document, view.runId, guard)
        return await decide(l, 'accepted', `실행 ${view.number}의 새 작업본을 받아들였습니다`)
      }
      const base = await readAiBase(asset, view.target.stageId, view.runId)
      if (view.task.kind === 'stage' && view.task.rig) {
        const ai = aiDraft.document
        const problem = scopeProblem(base, rigScope(base, ai), { parts: view.task.rig.parts })
        if (problem) throw new Error(problem)
        const ordinary = ({ layers, ...doc }: PixelDocument) => ({ ...doc, layers: layers.filter(({ kind }) => kind !== 'rig-part') })
        if (hashJson(ordinary(base)) !== hashJson(ordinary(ai))) throw new Error('부위 작업에서 다른 레이어나 문서 설정이 바뀌었습니다')
        const [before, after] = await Promise.all([body(asset, base), body(asset, ai)])
        if (!Buffer.from(before.data).equals(after.data)) throw new Error('부위 작업에서 기준 자세의 합친 그림이 바뀌었습니다')
      }
      const reasons = await Promise.all(aiDraft.history.done.map(async (id) => (await aiStore.readEdit(id)).reason))
      const reason = oneLine(`실행 ${view.number} 받아들임: ${[...new Set(reasons)].join(' / ') || '고친 칸'}`, 400)
      const taken = await opts.bridge.withStageAcceptance(
        prepared,
        view.runId,
        () =>
          takeRun({
            stage: new StageStore<PixelDocument>(asset, view.target.stageId),
            base,
            ai: aiDraft.document,
            ctx: { blobs: asset.blobs },
            runId: view.runId,
            draftHash: request.draftHash,
            picks: request.picks,
            reason,
            guard,
            cellsOnly: request.cellsOnly === true
          }),
        guard
      )
      const skipped = taken.skipped > 0 ? ` · 팔레트에 없는 색이라 ${taken.skipped}칸은 넣지 않음` : ''
      const values = [taken.rig ? '리그 편집' : '', taken.finish ? '마무리 값' : ''].filter(Boolean).join('과 ')
      const accepted = !taken.bundle ? `실행 ${view.number}: 넣을 편집이 없어 작업본은 그대로입니다${skipped}`
        : taken.taken > 0 && values ? `실행 ${view.number}의 결과를 받아들였습니다(${taken.taken}칸과 ${values})`
          : taken.taken > 0 ? `실행 ${view.number}의 ${request.cellsOnly ? '칸만' : '결과를'} 받아들였습니다(${taken.taken}칸)${skipped}`
            : `실행 ${view.number}의 ${values}을 받아들였습니다` // 「편집」, 「값」 both take 을.
      return await decide(l, 'accepted', accepted)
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
    if (!l) return refuse('없는 실행입니다')
    const { view } = l.record
    if (view.state !== 'done' || view.decision !== 'waiting') return refuse('버릴 결과가 없는 실행입니다', view)
    if (l.busy) return refuse('이 실행의 결과를 처리하는 중입니다', view)
    l.busy = true
    try {
      if (l.record.method) {
        const asset = await openTarget(view.target)
        return await withMethodRunLock(asset, view.target.stageId, async () => {
          await assertWaiting(join(l.folder, 'run.json'))
          return decide(l, 'discarded', `실행 ${view.number}의 결과를 버렸습니다 · 작업본은 그대로입니다`)
        })
      }
      return await decide(l, 'discarded', `실행 ${view.number}의 결과를 버렸습니다 · 작업본은 그대로입니다`)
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
    return {
      limit,
      running: mine.filter((l) => l.record.view.state === 'running').map((l) => l.record.view),
      waiting: mine
        .filter((l) => l.record.view.state === 'queued')
        .sort((a, b) => a.record.view.queuedAt.localeCompare(b.record.view.queuedAt))
        .map((l) => l.record.view),
      recent: mine
        .filter((l) => ended(l.record.view.state))
        .sort(byNumber)
        .slice(0, RECENT)
        .map((l) => l.record.view)
    }
  }

  const assetRuns = async (root: string, assetId: string): Promise<RunView[]> => {
    await load(root)
    return libraryRuns(root)
      .filter((l) => l.record.view.target.assetId === assetId)
      .sort((a, b) => b.record.view.number - a.record.view.number)
      .map((l) => l.record.view)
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
    retry,
    cancel,
    result,
    accept,
    discard,
    queue,
    assetRuns,
    log,
    get: (runId) => runs.get(runId)?.record.view ?? null,
    active: (target) => {
      const mine = [...runs.values()]
        .filter((l) => l.record.view.task.kind !== 'check' && sameTarget(l.record.view.target, target))
        .sort((a, b) => b.record.view.number - a.record.view.number)
      const going = mine.find((l) => !ended(l.record.view.state))
      const waiting = mine.find((l) => l.record.view.state === 'done' && l.record.view.decision === 'waiting')
      return (going ?? waiting)?.record.view ?? null
    },
    settled: async (runId) => {
      const l = runs.get(runId)
      if (!l) return null
      await l.ended
      return l.record.view
    },
    noteRefused(runId, tool, message) {
      const l = runs.get(runId)
      if (!l || ended(l.record.view.state)) return
      addRefused(l, `${tool}: ${message.split('\n')[0]}`)
      void save(l).catch(() => undefined)
      emit(l)
    },
    noteLateCall(runId) {
      const l = runs.get(runId)
      if (!l || l.record.view.state === 'done' || l.record.view.lateResultRefused) return
      if (!l.cancelRequested) return
      l.record.view = { ...l.record.view, lateResultRefused: true }
      note(l, '끊은 열쇠로 온 도구 호출을 받지 않았습니다.')
      void save(l).catch(() => undefined)
      emit(l)
    },
    async stopAll(reason) {
      await Promise.all([...runs.values()].filter((l) => !l.foreign && !ended(l.record.view.state)).map((l) => cancel(l.record.view.runId, reason)))
    }
  }
}
