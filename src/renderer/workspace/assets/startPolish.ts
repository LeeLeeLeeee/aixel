import type { MotionDoc } from '../../../shared/mannequinMotion'
import type { PoseSession } from '../../../shared/motionPose'
import type { MotionView } from '../../../shared/motions'
import type { PolishJob, RunWorker } from '../../../shared/runs'
import type { StageTarget } from '../../../shared/stages'
import { saveTool } from '../../common/RunChoice'

export function pendingCuts(view: MotionView, all: string[], overwriteHand = false) {
  return view.polish?.frames.filter(f => (!f.received || f.stale) && (!f.hand || overwriteHand)).map(f => f.id) ?? all
}

export async function startPolish(target: StageTarget, worker: RunWorker, view: MotionView, polish: PolishJob) {
  if (worker.type === 'cli') saveTool(worker.choice.tool)
  const result = await window.aixelRuns.startRun({ target, worker, seenDraftHash: view.draftHash, task: { kind: 'stage', polish } })
  if (!result.ok) throw new Error(result.error)
}

export async function polishDirections(asset: Omit<StageTarget, 'stageId'>, session: PoseSession, worker: RunWorker) {
  const all = (session.view!.document as MotionDoc).cuts.map(c => c.id)
  const errors = await Promise.all(session.directions.map(async ({ dir, stageId, ready }) => {
    if (!stageId || !ready) return
    try {
      const target = { ...asset, stageId }
      const view = await window.aixelMotions.open(target)
      const cuts = pendingCuts(view, all)
      if (cuts.length) await startPolish(target, worker, view, { cuts })
    } catch (error) {
      return dir + ' · ' + (error instanceof Error ? error.message : String(error))
    }
  }))
  return errors.filter(Boolean).join(' · ')
}
