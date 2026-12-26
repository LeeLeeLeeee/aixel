import { bodyPlanFor, holdsPoses, plainBody, sameBody, samePlan } from '../../shared/bodyPlan'
import { MANNEQUIN_STAGE, poseValueProblem, type MannequinFit } from '../../shared/mannequin'
import type { AssetHandle } from '../asset'
import { parsePixelDocument, type PixelDocument } from '../methods/pixel/document'
import { findRigLayer, rigGuideHash } from '../methods/pixel/rigChanges'
import { mannequinLayer } from '../methods/pixel/mannequin'
import { documentHash, StageStore, type DraftFile, type DraftOrigin, type InputRef, type PoseDraftInputs } from '../stage'
import { JOINTS, PARTS, TOUCH } from './character'
import { readPinned, versionRef } from './state'

export function samePoseInput(a: InputRef | undefined, b: InputRef): boolean {
  return a?.assetId === b.assetId && a.stageId === b.stageId && a.version === b.version && a.hash === b.hash
}

/** Bundle publication leaves pose provenance on the draft and replaces its inputs with confirmed version pins. */
export { POSE_TASK_CONFIRM_WHY } from '../../shared/characterTasks'

export const PART_GUIDE_RULE = 1
export const POSE_GUIDE_RECUT = '울타리로 다시 자르기'

/** The 모형 a pose calculation used, by its shape: which parts can curl does not count (W232). */
export function poseModelHash(document: PixelDocument): string {
  const found = mannequinLayer(document)
  if (!found) return documentHash(document)
  const { template, templateVersion, chinRow, ...fit } = found.layer.mannequin
  const plain = plainBody({ template, templateVersion })
  if (chinRow === undefined && samePlan(plain, { template, templateVersion })) return documentHash(document)
  const layer = { ...found.layer, mannequin: { ...fit, ...plain } }
  return documentHash({ ...document, layers: document.layers.map((old, i) => i === found.index ? layer : old) })
}

/**
 * W232: a confirmed 모형 with the parts its 작업본 lets curl now. 「벤드」 leaves the shape alone, so a pose
 * follows it at once and the confirmed 관절 and 부위 stay.
 */
export async function curlingNow(asset: AssetHandle, fit: MannequinFit): Promise<MannequinFit> {
  const draft = await readPoseDraft(asset, MANNEQUIN_STAGE)
  const now = draft ? mannequinLayer(draft.document)?.layer.mannequin : undefined
  if (!now || !sameBody(now, fit) || (holdsPoses(now, fit) && holdsPoses(fit, now))) return fit
  const { template, templateVersion } = now
  const plan = bodyPlanFor(now)
  return { ...fit, template, templateVersion, rest: Object.fromEntries(Object.entries(fit.rest).filter(([key]) => poseValueProblem(plan, key, 0) === null)) }
}

export function poseGuideHash(document: PixelDocument | undefined): string | null {
  const layer = document && findRigLayer(document)
  return layer ? rigGuideHash(layer) : null
}

export function poseGuidesChanged(document: PixelDocument | undefined, provenance?: { appliedGuideHash?: string | null }): boolean {
  return poseGuideHash(document) !== (provenance?.appliedGuideHash ?? null)
}

export function activePoseInputs(stageId: string, origin: DraftOrigin | undefined): PoseDraftInputs | undefined {
  if (!origin?.pose || origin.startedFrom?.stageId !== stageId) return origin?.pose
  const confirmedInput = stageId === JOINTS ? MANNEQUIN_STAGE : stageId === PARTS ? JOINTS : TOUCH
  return origin.inputs.some(({ stageId: id }) => id === confirmedInput) ? undefined : origin.pose
}

/**
 * W132: a 자세 확인 draft its own stage may not confirm. The 모형 may be confirmed alone until the character has 부위,
 * so 방향 그림 and motions need none; with 부위 the three stay together.
 */
export async function confirmsWithPose(asset: AssetHandle, stageId: string, origin: DraftOrigin | undefined): Promise<boolean> {
  if (!activePoseInputs(stageId, origin)) return false
  return stageId !== MANNEQUIN_STAGE || (await new StageStore(asset, PARTS).listVersions()).length > 0
}

export async function readPoseDraft(asset: AssetHandle, stageId: string): Promise<DraftFile<PixelDocument> | null> {
  const stage = new StageStore<PixelDocument>(asset, stageId)
  return await stage.hasDraft() ? stage.readDraft() : null
}

export async function readPoseTouch(asset: AssetHandle, pose: PoseDraftInputs) {
  if (pose.touch.stageId !== TOUCH) throw new Error('자세 확인의 손질 판을 찾을 수 없습니다.')
  return readPinned(asset, pose.touch).catch((error: unknown) => {
    throw new Error('자세 확인에서 쓴 손질 판을 읽을 수 없습니다.', { cause: error })
  })
}

/** Resolves the drafts recorded by a pose calculation. Other consumers still follow confirmed version inputs. */
export async function resolveStageSource(asset: AssetHandle, stageId: string, pose: PoseDraftInputs) {
  const touch = await readPoseTouch(asset, pose)
  const ref = versionRef(asset, touch)
  const checkDraft = async (id: string, label: string) => {
    const expected = pose.drafts.find(({ stageId }) => stageId === id)
    const draft = await readPoseDraft(asset, id)
    if (!expected || !draft || draft.origin?.pending || (id === MANNEQUIN_STAGE ? poseModelHash : documentHash)(draft.document) !== expected.hash) {
      throw new Error(`${label} 작업본이 바뀌었습니다. 자세 확인에서 다시 계산해 주세요.`)
    }
    return draft
  }
  const model = stageId === JOINTS || stageId === PARTS ? await checkDraft(MANNEQUIN_STAGE, '모형') : null
  if (model && !samePoseInput(model.origin?.inputs.find(({ stageId }) => stageId === TOUCH), ref)) {
    throw new Error('모형을 자세 확인에서 쓸 손질 판에 먼저 맞춰 주세요.')
  }
  const joints = stageId === PARTS ? await checkDraft(JOINTS, '관절') : null
  if (joints) {
    const jointPose = joints.origin?.pose
    const modelRef = jointPose?.drafts.find(({ stageId }) => stageId === MANNEQUIN_STAGE)
    if (!model || !samePoseInput(jointPose?.touch, ref) || modelRef?.hash !== poseModelHash(model.document)) {
      throw new Error('관절이 현재 모형과 손질 그림을 사용하지 않습니다. 관절부터 다시 계산해 주세요.')
    }
  }
  return { touch, model, joints }
}

export async function resolvePoseRigInputs(asset: AssetHandle, stageId: string, pose: PoseDraftInputs) {
  const { touch, model, joints } = await resolveStageSource(asset, stageId, pose)
  const fit = model && mannequinLayer(model.document)?.layer.mannequin
  if (model && !fit) throw new Error('모형 작업본에 모형이 없습니다.')
  return { setup: touch.document, model: fit ?? null, joints: joints?.document ?? null }
}

export async function readPoseBaseline(asset: AssetHandle, pose: Pick<PoseDraftInputs, 'baseline'> | undefined): Promise<PixelDocument | null> {
  if (!pose?.baseline) return null
  return parsePixelDocument(JSON.parse((await asset.blobs.get({ hash: pose.baseline, ext: 'json' })).toString('utf8')))
}
