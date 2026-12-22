import type { MotionGroup, MotionGroupResult, MotionView } from '../../shared/motions'
import { DIRECTION_WORDS } from '../../shared/rig'
import type { RunActResult, RunStartRequest, RunView, RunWorker } from '../../shared/runs'
import type { StageTarget } from '../../shared/stages'
import { hashJson } from '../hash'
import type { PixelDocument } from '../methods/pixel/document'
import { StageStore } from '../stage'
import { isPoseCopy, poseContext } from './motionPose'
import { readPolish } from './motionPolishState'
import { motionContext, motionStageId, openMotion, prepareMotionVersion, readMotion } from './motions'
import { graphLock } from './state'

type Runs = { assetRuns(root: string, assetId: string): Promise<RunView[]> }

async function snapshot(target: StageTarget, runs: Runs) {
  const { asset, stage } = await motionContext(target)
  const settings = await readMotion(stage)
  const name = settings.of ?? settings.request.name
  if (!settings.model) throw new Error('자세에서 다듬은 동작을 열어 주세요.')
  const session = await poseContext(asset, settings.model.motionId)
  if (!session.copies.some(c => isPoseCopy(settings, c))) throw new Error('등록한 자세 판을 다시 확인해 주세요.')
  const active = await runs.assetRuns(target.root, target.assetId)
  const waiting: MotionGroup['waiting'] = []
  const ready: MotionGroup['ready'] = []
  const entries: { stage: StageStore<PixelDocument>; view: MotionView }[] = []
  for (const [i, direction] of session.directions.entries()) {
    if (direction.flip || direction.kept) continue
    const { dir } = direction
    const label = i ? `${name}-${dir}` : name
    const stageId = motionStageId(asset.meta.motions[label])
    const busy = active.some(r => r.target.stageId === stageId && (r.state === 'queued' || r.state === 'running' ||
      r.task.kind === 'stage' && r.task.polish && r.decision === 'waiting'))
    if (busy || !direction.registered || !direction.ready) {
      waiting.push(dir)
      continue
    }
    const store = new StageStore<PixelDocument>(asset, stageId)
    const state = await readPolish(store)
    if (!state || !await store.hasDraft() || state.plan.cuts.some(c => !state.received[c.id])) {
      waiting.push(dir)
      continue
    }
    const view = await openMotion({ ...target, stageId })
    if (view.confirmedSame) continue
    if (!view.draftHash || !view.polish) throw new Error('다듬은 작업본을 다시 열어 주세요.')
    entries.push({ stage: store, view })
    ready.push({
      dir, stageId, name: label, draftHash: view.draftHash, nextVersion: (view.version ?? 0) + 1,
      issues: view.pictureIssueCount, canConfirm: view.canConfirm || view.canConfirmWithIssues,
      reviewed: !!view.review, reviewNo: view.reviewNo, producers: view.producers ?? []
    })
  }
  const hash = hashJson([ready, waiting, entries.map(({ view }) => [view.model?.version, view.polish?.poseStamp, view.review])])
  return { group: { hash, waiting, ready }, entries }
}

export async function motionGroup(target: StageTarget, runs: Runs): Promise<MotionGroup> {
  return (await snapshot(target, runs)).group
}

function checkGroup(group: MotionGroup, hash: string) {
  if (group.hash !== hash) throw new Error('동작이나 검토 결과가 바뀌었습니다. 방향별 그림을 다시 확인해 주세요.')
  if (!group.ready.length) throw new Error('다듬은 방향을 먼저 받아 주세요.')
}

export async function reviewMotionGroup(target: StageTarget, hash: string, worker: RunWorker,
  runs: Runs & { start(request: RunStartRequest): Promise<RunActResult> }): Promise<MotionGroupResult> {
  const group = await motionGroup(target, runs)
  checkGroup(group, hash)
  if (worker.type !== 'cli' || worker.choice.tool === 'agy') {
    throw new Error('그림을 만든 쪽과 다른 검토 모델을 골라 주세요.')
  }
  const tool = worker.choice.tool
  const eligible = group.ready.filter(d => !d.reviewed && !d.producers.includes(tool))
  if (!eligible.length) throw new Error('이 모델이 독립 검토할 수 있는 방향이 없습니다.')
  const result: MotionGroupResult = { completed: [], failed: [] }
  for (const { dir, stageId, draftHash } of eligible) {
    const run = await runs.start({ target: { ...target, stageId }, task: { kind: 'check', question: '' }, worker, seenDraftHash: draftHash })
    if (run.ok) result.completed.push(dir)
    else result.failed.push({ dir, error: run.error })
  }
  return result
}

export async function confirmMotionGroup(target: StageTarget, hash: string, leaveIssues: boolean, reason: string, runs: Runs) {
  const { asset } = await motionContext(target)
  return graphLock(asset, async () => {
    const { group, entries } = await snapshot(target, runs)
    checkGroup(group, hash)
    // Hold every destination until all preflight checks and writes finish.
    async function publish(i: number): Promise<MotionGroupResult> {
      if (i < entries.length) return entries[i].stage.withLock(() => publish(i + 1))
      const versions = []
      for (const [index, { stage, view }] of entries.entries()) {
        const { dir, draftHash } = group.ready[index]
        try {
          versions.push(await prepareMotionVersion(stage, view, draftHash, leaveIssues && view.pictureIssueCount > 0, reason))
        } catch (error) {
          throw new Error(`${DIRECTION_WORDS[dir]} 방향 · ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      const result: MotionGroupResult = { completed: [], failed: [] }
      for (const [index, { stage }] of entries.entries()) {
        const { dir } = group.ready[index]
        try {
          await stage.publishVersionInLock(versions[index])
          result.completed.push(dir)
        } catch (error) {
          result.failed.push({ dir, error: error instanceof Error ? error.message : String(error) })
        }
      }
      return result
    }
    return publish(0)
  })
}
