/**
 * W60m (audit-w60k 상 4) 「옛 기준 동작 N개 새 기준으로 다시 짓기」: every confirmed motion built on an older 기준 그림
 * is moved to the newest one (「새 기준 고르기」), built (「계획 승인하고 컷 만들기」) and taken (「받아들이기」), one after
 * another through the app's run queue, as 「이 캐릭터에 짓기」 does. The picture review and the confirm stay with the
 * person, motion by motion. The press runs in the main process, so leaving the screen does not stop it.
 */
import { rebaseAnyMotion } from '../core/stages/modelMotion'
import { oldBaseMotions, openMotion } from '../core/stages/motions'
import { stageAsset } from '../core/stages/character'
import { TEMPLATE_BUILD, type MotionRebuildState } from '../shared/motions'
import { RUN_TOOL_LABELS, type RunView, type RunWorker } from '../shared/runs'
import { buildDrawnMotion, startPoseNote } from './motionPick'
import { runService } from './runner/service'

type AssetTarget = { root: string; assetId: string }
type PythonOptions = { resourceRoot: string; pythonPath?: string }

const HOLD_BUILD: RunWorker = { type: 'app', job: 'script', name: '한 장 움직이기' }
type Rebuild = { startedAt: string; current?: { stageId: string; name: string; drawn: boolean } }
const going = new Map<string, Rebuild>()
/** Where the last press stopped (or null when it went through), by asset. Kept while the app is open. */
const ended = new Map<string, { at: string; stop: string | null }>()
const keyOf = (target: AssetTarget): string => `${target.root}\n${target.assetId}`

function rebuildPhase(run: RunView | null, drawn: boolean): string {
  if (!run || (run.state !== 'queued' && run.state !== 'running')) return '동작 짓기 준비 중'
  const waiting = run.state === 'queued'
  if (run.worker.type === 'app') {
    if (drawn) return waiting ? '자세 그림 짓기 대기 중' : '자세 그림 짓는 중'
    return waiting ? '동작 짓기 대기 중' : '동작 짓는 중'
  }
  const tool = RUN_TOOL_LABELS[run.worker.choice.tool]
  if (run.task.kind === 'stage' && run.task.drawCuts) return `${waiting ? '컷 그리기 대기 중' : '컷 그리는 중'}(${tool})`
  if (drawn) return `${waiting ? '자세 검토 대기 중' : '자세 검토 중'}(${tool})`
  return `${waiting ? '자세 검토와 짓기 대기 중' : '자세 검토와 짓기 중'}(${tool})`
}

export function rebuildState(target: AssetTarget): MotionRebuildState | undefined {
  const key = keyOf(target)
  const rebuild = going.get(key)
  const last = ended.get(key)
  if (!rebuild) return last && { going: false, ...last }
  const { current, startedAt } = rebuild
  const run = current ? runService().active({ ...target, stageId: current.stageId }) : null
  return { going: true, at: null, stop: null, progress: {
    startedAt, phase: rebuildPhase(run, current?.drawn ?? false),
    ...(current && { stageId: current.stageId, name: current.name })
  } }
}

export async function rebuildableOldMotions(target: AssetTarget) {
  const motions = await oldBaseMotions(await stageAsset(target))
  return Promise.all(motions.map(async (motion) => {
    if (!motion.rebuilt) return motion
    const view = await openMotion({ ...target, stageId: motion.stageId })
    const missing = view.picture === 'drawn' && view.frames.some(({ drawn }) => drawn?.state === 'missing')
    return missing ? { ...motion, rebuilt: false } : motion
  }))
}

/** One motion: the new 기준, its cuts built and taken. Returns why it stopped, or null when its cuts are in. */
async function rebuildOne(target: AssetTarget, rebuild: Rebuild, stageId: string, label: string, worker: RunWorker, options: PythonOptions): Promise<string | null> {
  const runs = runService()
  const stageTarget = { ...target, stageId }
  // 리뷰 1: looked at again just before, as the person may have changed it while the press built the motions before.
  const still = (await rebuildableOldMotions(target)).find((motion) => motion.stageId === stageId)
  if (!still) return `${label} · 그사이 옛 기준 그대로 쓰기를 골랐거나 새 기준으로 확정해서 건너뛰었습니다`
  if (still.rebuilt) return null
  // A run the person started is theirs to look at and take: the press neither waits on it nor takes its result.
  if (runs.active(stageTarget)) return `${label} · 다른 실행이 걸려 있어 건너뛰었습니다. 그 실행을 마친 뒤 다시 눌러 주세요`
  const current = { stageId, name: label, drawn: false }
  rebuild.current = current
  let view = await openMotion(stageTarget)
  if (view.selectedSourceVersion !== view.latestSourceVersion) view = await rebaseAnyMotion(stageTarget, options)
  current.drawn = view.picture === 'drawn'
  if (current.drawn) {
    const why = await buildDrawnMotion(stageTarget, view, worker, false)
    if (why) return `${label} · ${why.text}`
    const after = await openMotion(stageTarget)
    if (after.frames.some(({ drawn }) => drawn?.state === 'missing')) return `${label} · 일부 컷 비어 있음`
    return null
  }
  // Already built on the newest 기준: it waits on the person's review and confirm.
  if (view.draftHash && view.sourceVersion === view.latestSourceVersion) return null
  if (view.plan.kind === 'draw') return `${label} · 컷마다 새로 그린 동작은 동작 화면에서 하나씩 다시 받아 주세요`
  if (view.model?.blocks.length) return `${label} · 계획 검사에서 막힘: ${view.model.blocks.join(' / ')}`
  const builder = view.plan.kind === 'hold' ? HOLD_BUILD : view.model?.template ? TEMPLATE_BUILD : worker
  const started = await runs.start({ target: stageTarget, task: { kind: 'stage' }, worker: builder, seenDraftHash: view.draftHash })
  if (!started.ok) return `${label} · ${started.error}`
  const run = started.run
  const done = run.state === 'done' ? run : await runs.settled(run.runId)
  if (!done || done.state !== 'done') {
    const why = done?.failure ? [done.failure.reason, done.failure.detail].filter(Boolean).join(' · ') : done?.cancelReason ?? '실행이 끝나지 않았습니다'
    return `${label} · ${why}`
  }
  if (done.decision !== 'waiting') return null
  const result = await runs.result(done.runId)
  if (!result) return `${label} · 실행 결과를 읽지 못했습니다`
  const taken = await runs.accept({ runId: done.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] })
  if (!taken.ok) return `${label} · ${taken.error}`
  // W56a: a 기본 동작's 자세 검토 runs after its cuts are taken and only notes.
  if (done.worker.type === 'app' && done.worker.name === TEMPLATE_BUILD.name) await startPoseNote(target, stageId, worker).catch(() => undefined)
  return null
}

async function go(target: AssetTarget, rebuild: Rebuild, worker: RunWorker, options: PythonOptions): Promise<string | null> {
  const motions = (await rebuildableOldMotions(target)).filter(({ rebuilt }) => !rebuilt)
  const left: string[] = []
  for (const { stageId, label } of motions) {
    // 리뷰 5: one motion failing is written down and the press goes on with the next.
    const why = await rebuildOne(target, rebuild, stageId, label, worker, options)
      .catch((error: unknown) => `${label} · ${error instanceof Error ? error.message : String(error)}`)
    delete rebuild.current
    if (why) left.push(why)
  }
  return left.length ? left.join('\n') : null
}

/** Starts the press and returns at once; a press on the same character going on is not started twice. */
export async function rebuildOldMotions(target: AssetTarget, worker: RunWorker, options: PythonOptions): Promise<void> {
  const key = keyOf(target)
  if (going.has(key)) throw new Error('옛 기준 동작을 다시 짓는 중입니다. 끝날 때까지 기다려 주세요')
  const rebuild: Rebuild = { startedAt: new Date().toISOString() }
  going.set(key, rebuild)
  ended.delete(key)
  void go(target, rebuild, worker, options)
    .then((stop) => ended.set(key, { at: new Date().toISOString(), stop }),
      (error: unknown) => ended.set(key, { at: new Date().toISOString(), stop: error instanceof Error ? error.message : String(error) }))
    .finally(() => going.delete(key))
}
