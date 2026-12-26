import { MANNEQUIN_STAGE } from '../../../shared/mannequin'
import type { MotionDoc } from '../../../shared/mannequinMotion'
import type { PoseSession } from '../../../shared/motionPose'
import type { RunWorker } from '../../../shared/runs'

/** 자세 잡기 runs whose end is not told yet, by pose copy: the screen can be left and opened again meanwhile (W133). */
export const asking = new Map<string, { runId: string; hash: string }>()

export async function askPose(asset: { root: string; assetId: string }, session: PoseSession, worker: RunWorker, prompt: string): Promise<string> {
  const view = session.view!
  const doc = view.document as MotionDoc
  const { name } = session.copies.find((copy) => copy.id === view.id)!
  const result = await window.aixelRuns.startRun({
    target: { ...asset, stageId: MANNEQUIN_STAGE }, worker, seenDraftHash: null,
    task: { kind: 'motionDraft', name, request: prompt || name, cuts: doc.cuts.length, loop: doc.loop, poseId: view.id }
  })
  if (!result.ok) throw new Error(result.error)
  asking.set(view.id, { runId: result.run.runId, hash: view.hash })
  return result.run.runId
}
