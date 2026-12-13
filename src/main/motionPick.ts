/** Runs each direction through the queue and takes its first build. The press lives in main across screens. */
import { notePickStop, readPick, resumePick, startPick } from '../core/stages/motionPick'
import { openMotion } from '../core/stages/motions'
import { TEMPLATE_BUILD, type MotionView, type PickJob, type PickRequest, type PickStep } from '../shared/motions'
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
type Press = { stopped: boolean; stageId?: string; runId?: string; drawn?: boolean }
const going = new Map<string, Press>()
const keyOf = (target: AssetTarget, name: string): string => `${target.root}\n${target.assetId}\n${name.toLowerCase()}`

export function pickGoing(target: AssetTarget, name: string): boolean {
  return going.has(keyOf(target, name))
}

/** The press's steps with the queue's state of each (queued, running) on top of what the files say. */
export function withRuns<J extends PickJob & { steps?: PickStep[] }>(target: AssetTarget, job: J): J & { running: boolean } {
  const runs = runService()
  const press = going.get(keyOf(target, job.name))
  const steps = job.steps?.map((step) => {
    const run = runs.active({ ...target, stageId: step.stageId })
    if (run && (run.state === 'queued' || run.state === 'running')) {
      const drawing = run.task.kind === 'stage' && run.task.drawCuts
      const poses = press?.stageId === step.stageId && press.drawn
      const text = drawing ? '컷 그리는 중' : poses ? '자세 그림 짓는 중'
        : run.worker.type === 'app' ? '기본 동작이라 바로 짓습니다'
          : run.state === 'queued' ? '자세 검토 대기 중' : '자세 검토와 짓기 중'
      return { ...step, state: run.state, text }
    }
    const note = noteRuns.get(stageKey(target, step.stageId))
    const noteState = note ? runs.get(note)?.state : undefined
    if (step.state === 'built' && (noteState === 'queued' || noteState === 'running')) return { ...step, text: '자세 검토 중' }
    return step
  })
  return { ...job, ...(steps && { steps }), running: pickGoing(target, job.name) }
}

const PERSON_STOP = '사람이 멈춤'

export async function stopPickMotion(target: AssetTarget, name: string): Promise<void> {
  const press = going.get(keyOf(target, name))
  if (!press || press.stopped) return
  press.stopped = true
  if (press.runId) await runService().cancel(press.runId, PERSON_STOP)
}

type Stopped = { text: string; runId?: string }

async function takeBuild(
  target: StageTarget, view: MotionView, task: RunTask, worker: RunWorker, press?: Press, existing?: RunView
): Promise<Stopped | null> {
  if (press?.stopped) return { text: PERSON_STOP }
  const runs = runService()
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
    const result = await runs.result(ended.runId)
    if (press?.stopped) {
      await runs.discard(ended.runId)
      return { text: PERSON_STOP }
    }
    if (!result) return { text: '실행 결과를 읽지 못했습니다', runId: ended.runId }
    const taken = await runs.accept({ runId: ended.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] })
    return taken.ok ? null : { text: taken.error, runId: ended.runId }
  } finally {
    if (press) delete press.runId
  }
}

/** Builds pose pictures if needed, then takes the first drawings for the cuts that are still empty. */
export async function buildDrawnMotion(
  target: StageTarget, view: MotionView, worker: RunWorker, skipCutCleanup: boolean, press?: Press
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
  if (!why) return null
  const status = view.frames.some(({ drawn }) => drawn?.state === 'drawn') ? '일부 컷 비어 있음' : '자세 그림만 지음'
  return { ...why, text: `${status} · 컷 그리기 멈춤: ${why.text}` }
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

async function go(target: AssetTarget, name: string, worker: RunWorker, press: Press): Promise<void> {
  const record = (stageId: string | null, text: string, runId?: string) =>
    notePickStop(target, name, { stageId, text, at: new Date().toISOString(), ...(runId && { runId }) })
  try {
    await notePickStop(target, name, null)
    const job = await readPick(target, name)
    for (const step of job?.steps ?? []) {
      if (press.stopped) return
      if (step.state === 'built') continue
      press.stageId = step.stageId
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
function run(target: AssetTarget, name: string, worker: RunWorker, started: () => Promise<{ job: PickJob; resumed: boolean }>): Promise<{ job: PickJob; resumed: boolean }> {
  const key = keyOf(target, name.trim().normalize('NFC'))
  if (going.has(key)) throw new Error('이 동작을 짓는 중입니다. 끝날 때까지 기다려 주세요')
  const press: Press = { stopped: false }
  going.set(key, press)
  const answer = started()
  void answer.then(({ job }) => go(target, job.name, worker, press))
    .catch(() => undefined)
    .finally(() => going.delete(key))
  return answer
}

/** 「이 캐릭터에 짓기」: starts a press (or goes on with the one of that name) and returns at once. */
export function pickMotion(target: AssetTarget, request: PickRequest, worker: RunWorker, options: PythonOptions): Promise<{ job: PickJob; resumed: boolean }> {
  return run(target, request.name, worker, () => startPick(target, request, options))
}

/** 「이어서 짓기」 (리뷰 1): goes on with the press `name` as it was started. */
export function resumePickMotion(target: AssetTarget, name: string, worker: RunWorker, options: PythonOptions): Promise<{ job: PickJob; resumed: boolean }> {
  return run(target, name, worker, () => resumePick(target, name, options))
}
