/** Runs each direction through the queue and takes its first build. The press lives in main across screens. */
import { BrowserWindow } from 'electron'
import { notePickStop, readPick, replanPick, resumePick, startPick } from '../core/stages/motionPick'
import { buildPastPoseReview } from '../core/stages/motionRuns'
import { openMotion } from '../core/stages/motions'
import { DRAWN_FIT_STOP, MOTIONS_IPC, TEMPLATE_BUILD, type MotionView, type PickJob, type PickReplan, type PickRequest, type PickStep } from '../shared/motions'
import type { RunTask, RunView, RunWorker } from '../shared/runs'
import type { StageTarget } from '../shared/stages'
import { runService } from './runner/service'

type AssetTarget = { root: string; assetId: string }
type PythonOptions = { resourceRoot: string; pythonPath?: string }

/** W56a: the after-review run (poseNote) a press started on each motion stage, by stage key. */
const noteRuns = new Map<string, string>()
const stageKey = (target: AssetTarget, stageId: string): string => `${target.root}\n${target.assetId}\n${stageId}`

/**
 * W56a: the 자세 검토 of a 기본 동작 whose cuts were just taken, started and not waited on. It only notes (on the
 * motion screen and beside 「지음」); a run that cannot start or fails stops nothing.
 */
export async function startPoseNote(target: AssetTarget, stageId: string, worker: RunWorker): Promise<void> {
  if (worker.type !== 'cli') return
  const stageTarget = { ...target, stageId }
  const view = await openMotion(stageTarget).catch(() => null)
  if (!view?.model?.template || view.picture === 'drawn' || !view.draftHash) return
  const started = await runService().start({ target: stageTarget, task: { kind: 'poseNote' }, worker, seenDraftHash: view.draftHash })
  if (started.ok) noteRuns.set(stageKey(target, stageId), started.run.runId)
}

/** Presses going on now, by asset and name. */
export type BuildPress = { stopped: boolean; runId?: string; phase?: string; stageId?: string; drawn?: boolean }
type Press = BuildPress & { startedAt: string; phase: string }
const going = new Map<string, Press>()
const keyOf = (target: AssetTarget, name: string): string => `${target.root}\n${target.assetId}\n${name.toLowerCase()}`

export function notifyMotionActions(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.webContents.isDestroyed()) window.webContents.send(MOTIONS_IPC.actionsChanged)
  }
}

export function pickGoing(target: AssetTarget, name: string): boolean {
  return going.has(keyOf(target, name))
}

/** The press's steps with the queue's state of each (queued, running) on top of what the files say. */
export function withRuns<J extends PickJob & { steps?: PickStep[] }>(target: AssetTarget, job: J): J & { running: boolean; progress?: { startedAt: string; phase: string } } {
  const runs = runService()
  const press = going.get(keyOf(target, job.name))
  let phase = press?.phase ?? ''
  const steps = job.steps?.map((step): PickStep => {
    const run = runs.active({ ...target, stageId: step.stageId })
    if (run?.task.kind === 'redo') {
      const state = run.state === 'done' && run.decision === 'waiting' ? 'waiting' : run.state
      if (state === 'queued' || state === 'running' || state === 'waiting') {
        const frameId = run.task.redo.kind === 'cuts' ? run.task.redo.frameIds[0] : undefined
        return { ...step, redo: { state, frameId } }
      }
    }
    if (run?.task.kind === 'stage' && (run.state === 'queued' || run.state === 'running')) {
      const drawing = run.task.drawCuts
      const poses = press?.stageId === step.stageId && press.drawn
      const text = run.state === 'queued'
        ? drawing ? '컷 그리기 대기 중' : poses ? '자세 그림 짓기 대기 중' : run.worker.type === 'app' ? '실행 대기 중' : '자세 검토 대기 중'
        : drawing ? '컷 그리는 중' : poses ? '자세 그림 짓는 중' : run.worker.type === 'app' ? '기본 동작이라 바로 짓습니다' : '자세 검토와 짓기 중'
      const counts = run.progress
      const amount = counts.done !== null && counts.total !== null ? `(${counts.done}/${counts.total}컷)`
        : drawing ? `(${drawing.cuts.length}컷)` : ''
      if (press?.stageId === step.stageId) phase = text + amount
      return { ...step, state: run.state, text }
    }
    const note = noteRuns.get(stageKey(target, step.stageId))
    const noteState = note ? runs.get(note)?.state : undefined
    if (step.state === 'built' && (noteState === 'queued' || noteState === 'running')) return { ...step, text: noteState === 'queued' ? '자세 검토 대기 중' : '자세 검토 중' }
    return step
  })
  return { ...job, ...(steps && { steps }), running: pickGoing(target, job.name), ...(press && { progress: { startedAt: press.startedAt, phase } }) }
}

export const PERSON_STOP = '사람이 멈춤'

export async function stopPickMotion(target: AssetTarget, name: string): Promise<void> {
  return stopBuild(going.get(keyOf(target, name)))
}

export async function stopBuild(press: BuildPress | undefined): Promise<void> {
  if (!press || press.stopped) return
  press.stopped = true
  if (press.runId) await runService().cancel(press.runId, PERSON_STOP)
}

type Stopped = { text: string; runId?: string }

export async function takeBuild(
  target: StageTarget, view: MotionView, task: RunTask, worker: RunWorker, press?: BuildPress, existing?: RunView
): Promise<Stopped | null> {
  if (press?.stopped) return { text: PERSON_STOP }
  const runs = runService()
  if (press) {
    const draw = task.kind === 'stage' && task.drawCuts
    press.phase = draw ? `컷 그리는 중(${draw.cuts.length}컷)` : press.drawn && worker.type === 'app'
      ? '자세 그림 짓는 중' : worker.type === 'app' ? '기본 동작 짓는 중' : '자세 검토와 짓기 중'
  }
  let run = existing
  if (!run) {
    const started = await runs.start({ target, task, worker, seenDraftHash: view.draftHash })
    if (!started.ok) return { text: started.error }
    run = started.run
  }
  if (press) press.runId = run.runId
  try {
    // A stop can arrive while start is preparing the run.
    if (press?.stopped) await runs.cancel(run.runId, PERSON_STOP)
    const ended = run.state === 'done' ? run : await runs.settled(run.runId)
    if (press?.stopped) {
      if (ended?.state === 'done' && ended.decision === 'waiting') await runs.discard(ended.runId)
      return { text: PERSON_STOP }
    }
    if (!ended || ended.state !== 'done') {
      const text = ended?.failure ? [ended.failure.reason, ended.failure.detail].filter(Boolean).join(' · ')
        : ended?.cancelReason ?? '실행이 끝나지 않았습니다'
      return { text, runId: run.runId }
    }
    if (ended.decision !== 'waiting') return null
    const ownDrawing = task.kind === 'stage' && !!task.drawCuts && !existing
    let readError: string | undefined
    const result = await runs.result(ended.runId).catch((error: unknown) => {
      if (!ownDrawing) throw error
      readError = error instanceof Error ? error.message : String(error)
      return null
    })
    if (press?.stopped) {
      await runs.discard(ended.runId)
      return { text: PERSON_STOP }
    }
    if (ownDrawing && result?.drawnFitWarnings?.length) {
      return { text: DRAWN_FIT_STOP, runId: ended.runId }
    }
    const taken = result && await runs.accept({ runId: ended.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] })
    if (taken?.ok) return null
    const text = taken?.error ?? readError ?? '실행 결과를 읽지 못했습니다.'
    if (ownDrawing) {
      const again = press?.stageId ? '「이어서 짓기」로 빈 컷만 다시 보냅니다.' : '빈 컷을 다시 그려 주세요.'
      const discarded = await runs.discard(ended.runId)
      if (discarded.ok) return { text: `${text} 결과를 버렸습니다. ${again}` }
      return { text: `${text} 이 방향을 열어 실행 결과에서 「버리기」를 눌러 주세요. ${again}`, runId: ended.runId }
    }
    return { text, runId: ended.runId }
  } finally {
    if (press) delete press.runId
  }
}

/** Builds pose pictures if needed, then takes the first drawings for the cuts that are still empty. */
export async function buildDrawnMotion(
  target: StageTarget, view: MotionView, worker: RunWorker, skipCutCleanup: boolean, press?: BuildPress
): Promise<Stopped | null> {
  if (runService().active(target)) return { text: '먼저 이 동작의 실행을 마치고 결과를 받아들이거나 버려 주세요.' }
  if (!view.draftHash || view.sourceVersion !== view.selectedSourceVersion) {
    if (view.model?.blocks.length) return { text: `계획 검사에서 막힘: ${view.model.blocks.join(' / ')}` }
    const why = await takeBuild(target, view, { kind: 'stage', skipCutCleanup }, view.model?.template ? TEMPLATE_BUILD : worker, press)
    if (why || press?.stopped) return why
    view = await openMotion(target)
  }
  const cuts = view.frames.filter(({ drawn }) => drawn?.state === 'missing').map(({ id }) => id)
  if (!cuts.length || press?.stopped) return null
  const why = await takeBuild(target, view, { kind: 'stage', drawCuts: { cuts } }, worker, press)
  if (why) return { ...why, text: `컷 그리기 멈춤: ${why.text}` }
  if (press?.stopped) return null
  const left = (await openMotion(target)).frames.filter(({ drawn }) => drawn?.state === 'missing').length
  const again = press?.stageId ? '「이어서 짓기」로 빈 컷만 다시 보냅니다.' : '빈 컷을 다시 그려 주세요.'
  return left ? { text: `빈 컷 ${left}개가 남았습니다. ${again}` } : null
}

async function buildOne(target: StageTarget, worker: RunWorker, skipCutCleanup: boolean, press: Press): Promise<Stopped | null> {
  const view = await openMotion(target)
  press.drawn = view.picture === 'drawn'
  if (press.drawn) return buildDrawnMotion(target, view, worker, skipCutCleanup, press)
  const existing = runService().active(target) ?? undefined
  if (!existing && view.model?.blocks.length) return { text: `계획 검사에서 막힘: ${view.model.blocks.join(' / ')}` }
  const builder = view.model?.template ? TEMPLATE_BUILD : worker
  const why = await takeBuild(target, view, { kind: 'stage', skipCutCleanup }, builder, press, existing)
  if (!why && !press.stopped && builder.type === 'app') await startPoseNote(target, target.stageId, worker).catch(() => undefined)
  return why
}

async function go(target: AssetTarget, name: string, worker: RunWorker, press: Press, replanStageId?: string): Promise<void> {
  const record = (stageId: string | null, text: string, runId?: string) =>
    notePickStop(target, name, { stageId, text, at: new Date().toISOString(), ...(runId && { runId }) })
  try {
    await notePickStop(target, name, null)
    const job = await readPick(target, name)
    const steps = job?.steps ?? []
    const replanned = steps.find(({ stageId }) => stageId === replanStageId)
    const boundary = (replanned ? [replanned] : steps).find((step) => step.loop)
    if (boundary && !press.stopped) return await record(boundary.stageId, `${boundary.label} · ${boundary.text}`)
    for (const step of replanned ? [replanned, ...steps.filter(({ stageId }) => stageId !== replanStageId)] : steps) {
      if (press.stopped) return
      if (step.state === 'built') continue
      press.stageId = step.stageId
      press.phase = '동작 짓기 준비 중'
      if (step.state === 'stopped' && !step.retry) return await record(step.stageId, `${step.label} · ${step.text}`)
      const why = await buildOne({ ...target, stageId: step.stageId }, worker, job?.skipCutCleanup === true, press)
      if (press.stopped) return
      if (!why) continue
      const now = (await readPick(target, name))?.steps.find(({ stageId }) => stageId === step.stageId)
      if (now?.state === 'stopped' && !now.retry) return await record(step.stageId, `${step.label} · ${now.text}`)
      return await record(step.stageId, `${step.label} · ${why.text}`, why.runId)
    }
  } catch (error) {
    if (!press.stopped) await record(press.stageId ?? null, error instanceof Error ? error.message : String(error))
  } finally {
    if (press.stopped) await notePickStop(target, name, {
      stageId: press.stageId ?? null, text: PERSON_STOP, at: new Date().toISOString(), person: true
    })
  }
}

/** Runs a press's directions in the background once `started` has written it. */
function run<T extends { job: PickJob; resumed: boolean } | null>(target: AssetTarget, name: string, worker: RunWorker,
  started: (press: Press) => Promise<T>, phase = '동작 짓기 준비 중', replanStageId?: string
): Promise<T> {
  const normalized = name.trim().normalize('NFC')
  const key = keyOf(target, normalized)
  if (going.has(key)) throw new Error('이 동작을 짓는 중입니다. 끝날 때까지 기다려 주세요')
  const press: Press = { stopped: false, startedAt: new Date().toISOString(), phase }
  going.set(key, press)
  notifyMotionActions()
  const answer = (async () => {
    const job = await readPick(target, normalized)
    if (job?.stages.some(({ stageId }) => runService().active({ ...target, stageId })?.task.kind === 'redo')) {
      throw new Error('컷 재요청을 마치고 결과를 받거나 버린 뒤 이어서 만들어 주세요.')
    }
    return started(press)
  })()
  void answer.then((result) => result && go(target, result.job.name, worker, press, replanStageId))
    .catch(() => undefined)
    .finally(() => {
      going.delete(key)
      notifyMotionActions()
    })
  return answer
}

/** 「이 캐릭터에 짓기」: starts a press (or goes on with the one of that name) and returns at once. */
export function pickMotion(target: AssetTarget, request: PickRequest, worker: RunWorker, options: PythonOptions): Promise<{ job: PickJob; resumed: boolean }> {
  return run(target, request.name, worker, () => startPick(target, request, options))
}

/** 「이어서 짓기」 (리뷰 1): goes on with the press `name` as it was started. */
export function resumePickMotion(target: AssetTarget, name: string, worker: RunWorker, options: PythonOptions,
  replan?: PickReplan, confirmLoss: Parameters<typeof replanPick>[4] = async () => false
): Promise<{ job: PickJob; resumed: boolean } | null> {
  return run(target, name, worker, async () => {
    if (replan && !await replanPick(target, name, replan, options, confirmLoss)) return null
    return resumePick(target, name, options)
  }, undefined, replan?.stageId)
}

/** After a person's override, a pick continues from the missing cuts in that direction. */
export async function buildPastMotionReview(
  target: StageTarget, input: Parameters<typeof buildPastPoseReview>[1], options: PythonOptions, onProgress?: (phase: string) => void
): Promise<MotionView> {
  const view = await openMotion(target)
  const job = view.picture === 'drawn' ? await readPick(target, view.direction?.of ?? view.name) : null
  if (job?.stages.some(({ stageId }) => stageId === target.stageId)) {
    const worker = runService().get(input.runId)?.worker
    const drawingWorker: RunWorker = worker?.type === 'cli' ? worker : {
      type: 'cli', choice: { tool: view.poseRejected?.tool ?? 'codex', account: null, model: null, effort: null }
    }
    // review-runrace2 3: this build writes into the stage too (pose-overrides, check records): it holds a claim, so a
    // discard in any window waits for it.
    await runService().withStageClaim(target, () => run(target, job.name, drawingWorker, async (press) => {
      await buildPastPoseReview(target, input, options, (phase) => {
        press.phase = phase
        onProgress?.(phase)
      })
      return resumePick(target, job.name, options)
    }, '자세 그림 짓는 중'))
  } else {
    // review-runrace 1: the build writes into the motion's stage; it holds a claim so 「초안 버리기」 waits for it.
    await runService().withStageClaim(target, () => buildPastPoseReview(target, input, options, onProgress))
  }
  return openMotion(target)
}
