import type { MotionDoc } from '../../../shared/mannequinMotion'
import type { PoseSession } from '../../../shared/motionPose'
import type { MotionView } from '../../../shared/motions'
import { DIRECTION_WORDS } from '../../../shared/rig'
import type { PolishJob, RunView, RunWorker } from '../../../shared/runs'
import type { StageTarget } from '../../../shared/stages'
import { isEnded } from '../../stage/words'
import { saveTool } from '../../common/RunChoice'

export function partialPolish(runs: RunView[], stageId: string, view: MotionView | null) {
  const last = runs.find(r => r.target.stageId === stageId && r.task.kind === 'stage' && r.task.polish)
  if (!last || (last.state !== 'failed' && last.state !== 'canceled') || last.task.kind !== 'stage' || !last.task.polish) return
  if (!last.progress.done || last.baseHash !== view?.draftHash) return
  return { job: { ...last.task.polish, resume: last.runId }, remaining: last.task.polish.cuts.length - last.progress.done }
}

export function pendingCuts(view: MotionView, all: string[], overwriteHand = false) {
  if (!view.polish) return all
  const selected = view.polish.frames.filter(f => (!f.received || f.stale) && (!f.hand || overwriteHand))
  const keys = new Set(selected.filter(f => f.key).map(f => f.id))
  return selected.filter(f => f.keysPending.every(id => keys.has(id))).map(f => f.id)
}

export async function startPolish(target: StageTarget, worker: RunWorker, view: MotionView, polish: PolishJob) {
  if (worker.type === 'cli') saveTool(worker.choice.tool)
  const result = await window.aixelRuns.startRun({ target, worker, seenDraftHash: view.draftHash, task: { kind: 'stage', polish } })
  if (!result.ok) throw new Error(result.error)
}

export async function polishDirections(asset: Omit<StageTarget, 'stageId'>, session: PoseSession, worker: RunWorker) {
  const all = (session.view!.document as MotionDoc).cuts.map(c => c.id)
  const runs = await window.aixelRuns.assetRuns(asset.root, asset.assetId)
  const errors = await Promise.all(session.directions.map(async ({ dir, stageId, ready }) => {
    if (!stageId || !ready) return
    try {
      const target = { ...asset, stageId }
      const view = await window.aixelMotions.open(target)
      if (partialPolish(runs, stageId, view)) return dir + ' · 다듬기 화면에서 이어서 다듬기를 눌러 주세요.'
      const cuts = pendingCuts(view, all)
      if (cuts.length) await startPolish(target, worker, view, { cuts })
    } catch (error) {
      return dir + ' · ' + (error instanceof Error ? error.message : String(error))
    }
  }))
  return errors.filter(Boolean).join(' · ')
}

/** W126: asks one sheet for each direction without a picture, except where one is being drawn or waits to be taken. */
export async function drawDirections(asset: Omit<StageTarget, 'stageId'>, directions: PoseSession['directions'], worker: RunWorker) {
  const runs = await window.aixelRuns.assetRuns(asset.root, asset.assetId)
  if (worker.type === 'cli') saveTool(worker.choice.tool)
  const errors = await Promise.all(directions.map(async ({ dir, stageId, redrawn, drawn }) => {
    if (!stageId || !redrawn || drawn || runs.some((r) => r.target.stageId === stageId && (!isEnded(r) || r.decision === 'waiting'))) return
    const result = await window.aixelRuns.startRun({ target: { ...asset, stageId }, worker, seenDraftHash: null, task: { kind: 'stage' } })
    return result.ok ? undefined : `${DIRECTION_WORDS[dir]} · ${result.error}`
  }))
  return errors.filter(Boolean).join(' · ')
}
