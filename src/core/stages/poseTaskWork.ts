import { configurationRoot } from '../asset'
import type { ErrorAttempt } from '../errorStore'
import { framePng } from '../kinds/run'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { CharacterTaskTarget, ConfirmTaskRequest, PoseKeepPreview, PosePrepareRequest, PoseRecutAsk, PoseRecutDecision, PoseTaskView, RestoreTaskRequest } from '../../shared/characterTasks'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { samePlan } from '../../shared/bodyPlan'
import type { GuideProblem } from '../../shared/partGuides'
import { PART_CUT_RULE } from '../../shared/rig'
import type { StageView } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import { BlobStore, type BlobRef } from '../blobs'
import { readCheckSettings } from '../checkSettings'
import { exists, readJson, writeJsonAtomic, type WriteHooks } from '../fsx'
import { hashJson } from '../hash'
import { refuseHeld } from '../migrationHold'
import { parsePixelDocument, type PixelDocument } from '../methods/pixel/document'
import { rigSlotIds } from '../methods/pixel/rigFolderIo'
import { mannequinLayer } from '../methods/pixel/mannequin'
import { documentHash, StageStore, type DraftFile, type DraftOrigin, type InputRef, type PoseDraftInputs, type VersionFile } from '../stage'
import { withStageLocks } from '../stageLock'
import { bodyBaseDirection, JOINTS, PARTS, TOUCH, stageAsset, stageContextOf } from './character'
import { hasPoseTask } from './characterTaskKinds'
import { stageGraph } from './kinds'
import { partColorIds, partColorPreview, preview } from './pictures'
import { handEdits, markKept } from './rigChain'
import { calculateRigStage, modelFit, rigLayer, withRigWorkFolder, type RigCalculationOptions } from './rigStages'
import { confirmNote, draftStart, graphLock, inputDraft, readPinned, saveStageArtifacts, stageArtifactsOf, versionRef, viewStage } from './state'
import { stageVersionMatch } from './stageStatus'
import { commitTaskVersions, type CommitHooks, type TaskStageDraft } from './taskCommit'
import { activePoseInputs, PART_GUIDE_RULE, POSE_GUIDE_RECUT, POSE_TASK_CONFIRM_WHY, poseGuideHash, poseGuidesChanged, poseModelHash,
  readPoseBaseline, readPoseDraft, resolveStageSource, samePoseInput } from './taskInputs'
import { calculatePoseJoints, calculatePoseParts } from './taskPose'

export const poseStages = [MANNEQUIN_STAGE, JOINTS, PARTS] as const
type PoseStage = typeof poseStages[number]
type Options = Partial<RigCalculationOptions>
const changed = '자세 확인의 그림이나 편집 기록이 바뀌었습니다. 작업본을 다시 확인해 주세요.'
const pending = '실행 결과를 처리한 뒤 자세 확인을 계속해 주세요.'
const cannotKeepSize = '손질 그림의 크기가 달라 모형과 관절 좌표를 옮길 수 없습니다. 이전 작업본을 보관한 채 처음부터 시작할 수 있습니다.'

type GuideAttempt = { kind: 'stopped'; problems: GuideProblem[] } | { kind: 'failed'; error: string }

export interface PoseGuideView {
  guideHash: string | null
  guideAction: typeof POSE_GUIDE_RECUT | '울타리 고치기' | null
  guideStatus: '울타리 바뀜' | '울타리 적용됨' | '멈춤' | '자르지 못함' | null
  guideError: string | null
}

interface PoseChoices {
  previous?: InputRef
  previousUsed?: InputRef
  mode?: { touch: InputRef; kind: 'keep' | 'fresh' }
  initialModel?: string
  recut?: { snapshot: string; ask: PoseRecutAsk }
  guideAttempt?: { snapshot: string; result: GuideAttempt; partsDraftCreatedAt?: string }
}
const choicesPath = (asset: AssetHandle) => join(configurationRoot(asset), '.pose-choices.json')
const store = (asset: AssetHandle, id: string) => new StageStore<PixelDocument>(asset, id)

export async function snapshot(asset: AssetHandle) {
  const [model, joints, parts, touch, modelVersion, jointVersion, partVersion, checksOff, choices] = await Promise.all([
    readPoseDraft(asset, MANNEQUIN_STAGE), readPoseDraft(asset, JOINTS), readPoseDraft(asset, PARTS),
    store(asset, TOUCH).latestVersion(),
    store(asset, MANNEQUIN_STAGE).latestVersion(), store(asset, JOINTS).latestVersion(), store(asset, PARTS).latestVersion(),
    readCheckSettings(asset),
    exists(choicesPath(asset)).then(async (has): Promise<PoseChoices> => has ? await readJson(choicesPath(asset)) as PoseChoices : {})
  ])
  const touchRef = touch ? versionRef(asset, touch) : null
  const used = model?.origin?.inputs.find(({ stageId }) => stageId === TOUCH) ?? modelVersion?.inputs.find(({ stageId }) => stageId === TOUCH)
  const sourceHash = hashJson([model, joints, parts, touchRef, modelVersion, jointVersion, partVersion, checksOff, asset.meta.partRig, asset.meta.bodyPlan])
  const keepPrevious = !!(used && touchRef && (
    (samePoseInput(choices.previous, touchRef) && (!choices.previousUsed || samePoseInput(choices.previousUsed, used))) ||
    samePoseInput(model?.origin?.pose?.restoredAgainst, touchRef)
  ))
  const selectedTouch = keepPrevious ? used : touchRef
  const modelPose = model?.origin?.pose
  const initialModel = modelPose?.initialModel
  const fresh = initialModel !== undefined
    ? modelPose?.fresh === true
    : !!(used && choices.mode?.kind === 'fresh' && samePoseInput(choices.mode.touch, used))
  return {
    model, joints, parts, touchRef, used, modelVersion, jointVersion, partVersion, choices, sourceHash,
    keepPrevious, selectedTouch, fresh, initialModel: initialModel === undefined ? choices.initialModel : initialModel
  }
}
type Snapshot = Awaited<ReturnType<typeof snapshot>>

function currentGuideAttempt({ choices, sourceHash, parts }: Snapshot): GuideAttempt | null {
  const attempt = choices.guideAttempt
  if (!attempt) return null
  if (attempt.snapshot === sourceHash) return attempt.result
  // Fence edits change the snapshot, but leave the active draft in place.
  return attempt.result.kind === 'stopped' && parts && attempt.partsDraftCreatedAt === parts.createdAt ? attempt.result : null
}

function poseDraftHash({ model, joints, parts }: Snapshot): string | null {
  return model || joints || parts ? hashJson([model, joints, parts]) : null
}

function dependencies(touch: InputRef, model: PixelDocument, joints?: PixelDocument): PoseDraftInputs {
  return { touch, drafts: [{ stageId: MANNEQUIN_STAGE, hash: poseModelHash(model) },
    ...(joints ? [{ stageId: JOINTS, hash: documentHash(joints) }] : [])], ...(joints && { cut: PART_CUT_RULE }) }
}
function poseOrigin(pose: PoseDraftInputs): DraftOrigin {
  return { inputs: [pose.touch], startedFrom: pose.touch, pose }
}
function usesSource(origin: DraftOrigin | undefined, pose: PoseDraftInputs): boolean {
  return samePoseInput(origin?.pose?.touch, pose.touch) && hashJson(origin?.pose?.drafts) === hashJson(pose.drafts)
}

function withoutGuides(document: PixelDocument): PixelDocument {
  return parsePixelDocument({ ...document, layers: document.layers.map((layer) => {
    if (layer.kind !== 'rig-part' || !layer.guides) return layer
    const { guides: _guides, ...rest } = layer
    return rest
  }) })
}

export async function partsBaseline(asset: AssetHandle, parts: DraftFile<PixelDocument> | null, version: VersionFile<PixelDocument> | null) {
  const baseline = await readPoseBaseline(asset, parts ? parts.origin?.pose ?? { baseline: parts.origin?.directionBaseline } : version ?? undefined)
  // Undoing from a confirmed version can only recover that version, including its edits.
  if (baseline || !parts?.history.done.length || parts.origin?.runId || parts.origin?.startedFrom?.stageId === PARTS) return baseline
  return draftStart(store(asset, PARTS), parts)
}

/** Whether hand edits are present or the original cut is unavailable for comparison. */
async function handEdited(asset: AssetHandle, parts: DraftFile<PixelDocument>): Promise<boolean> {
  const baseline = await partsBaseline(asset, parts, null)
  return !baseline || documentHash(withoutGuides(baseline)) !== documentHash(withoutGuides(parts.document))
}

/**
 * W81jointfix: parts with no first cut on record (pose versions from before it was kept): whether a person ever edited
 * them. A draft answers by its edits' authors and the version it started from; a version is cut again from its own
 * 관절, 모형 and 손질 and compared. Untouched parts are cut again without asking; anything unsure asks as before.
 */
async function untouchedParts(asset: AssetHandle, parts: DraftFile<PixelDocument> | null, version: VersionFile<PixelDocument> | null, options: Options): Promise<boolean> {
  const stage = store(asset, PARTS)
  if (parts) {
    for (const id of parts.history.done) if ((await stage.readEdit(id)).author === 'human') return false
    const from = parts.origin?.startedFrom
    // Made by the app's own cut (no AI result in it), or started from a version that is itself untouched.
    if (!from || from.stageId !== PARTS) return !parts.origin?.runId
    const started = await readPinned(asset, from).catch(() => null)
    return !!started && cutAgainSame(asset, started, options)
  }
  return !!version && cutAgainSame(asset, version, options)
}

/** A parts version cut again from the 관절, 모형 and 손질 it was cut from gives the very same parts (guides aside). */
async function cutAgainSame(asset: AssetHandle, version: VersionFile<PixelDocument>, options: Options): Promise<boolean> {
  const own = (from: VersionFile<PixelDocument>, stageId: string) => from.inputs.find((input) => input.stageId === stageId && input.assetId === asset.meta.assetId)
  const jointRef = own(version, JOINTS)
  const joints = jointRef ? await readPinned(asset, jointRef).catch(() => null) : null
  const modelRef = joints && own(joints, MANNEQUIN_STAGE)
  const touchRef = joints && own(joints, TOUCH)
  if (!joints || !modelRef || !touchRef) return false
  const [model, touch] = await Promise.all([readPinned(asset, modelRef), readPinned(asset, touchRef)])
  const again = await calculatePoseParts({ asset, touch: touch.document, model: model.document, joints: joints.document }, options).catch(() => null)
  return again?.kind === 'ready' && documentHash(withoutGuides(again.result.document)) === documentHash(withoutGuides(version.document))
}

/** W75 리뷰: parts cut by an older rule (PART_CUT_RULE) stay as they are until the person asks for the new cut. */
function oldCut(origin: DraftOrigin | undefined): boolean {
  return origin?.pose?.cut !== PART_CUT_RULE
}

export async function poseContext(asset: AssetHandle, id: PoseStage) {
  const def = (await stageGraph(asset)).stages.find((stage) => stage.id === id)
  const ctx = def && stageContextOf(asset, def)
  if (!ctx) throw new Error('이 캐릭터에는 해당 단계가 없습니다.')
  return ctx
}

export async function inspectPose(asset: AssetHandle, stages: StageView[], current?: Snapshot) {
  const s = current ?? await snapshot(asset)
  const { model, joints, parts, touchRef, used, modelVersion, jointVersion, partVersion, choices, sourceHash, selectedTouch } = s
  const partsDocument = parts?.document ?? partVersion?.document
  const guides = partsDocument && rigLayer(partsDocument)?.guides
  const guideHash = poseGuideHash(partsDocument)
  const guidesChanged = poseGuidesChanged(partsDocument, parts ? parts.origin?.pose : partVersion ?? undefined)
  const attempt = currentGuideAttempt(s)
  const recut = choices.recut?.snapshot === sourceHash ? choices.recut.ask : null
  const upstream = used && touchRef && !samePoseInput(used, touchRef)
    ? { sourceHash, used, latest: touchRef, asking: !s.keepPrevious } : null
  const reviewed = !!(model && joints && parts && selectedTouch && samePoseInput(used, selectedTouch) &&
    usesSource(joints.origin, dependencies(selectedTouch, model.document)) &&
    usesSource(parts.origin, dependencies(selectedTouch, model.document, joints.document)))
  // W232: turning 「벤드」 on or off leaves the confirmed 모형 as it is.
  const sameModel = !!model && !!modelVersion && poseModelHash(model.document) === poseModelHash(modelVersion.document)
  // A completed publication is visible even if the app stopped before aligning its drafts.
  const match = (id: PoseStage, version: Snapshot['modelVersion'], draft: Snapshot['model'], inputs: InputRef[]) =>
    !!version && (!draft || stageVersionMatch(id, version, sameModel && id === MANNEQUIN_STAGE ? version.documentHash : documentHash(draft.document), { ...draft.origin, inputs, startedFrom: null }).sameDocument)
  const modelRef = modelVersion && versionRef(asset, modelVersion)
  const jointRef = jointVersion && versionRef(asset, jointVersion)
  const chain = used && modelRef && jointRef && modelVersion && jointVersion && partVersion &&
    samePoseInput(modelVersion.inputs[0], used) && samePoseInput(jointVersion.inputs[0], used) &&
    samePoseInput(jointVersion.inputs[1], modelRef) && samePoseInput(partVersion.inputs[0], jointRef)
  const confirmed = !!(!guidesChanged && chain && used && modelRef && jointRef &&
    match(MANNEQUIN_STAGE, modelVersion, model, [used]) && match(JOINTS, jointVersion, joints, [used, modelRef]) &&
    match(PARTS, partVersion, parts, [jointRef]))
  // The pose can keep its older touch while the separate stage screens still show their ordinary upstream choices.
  const rows = upstream && s.keepPrevious && reviewed && !confirmed
    ? await Promise.all(poseStages.map(async (id) => viewStage(await poseContext(asset, id), true, upstream.latest)))
    : stages.filter(({ def }) => poseStages.some((id) => id === def.id))
  const held = rows.find(({ heldWhy }) => heldWhy)?.heldWhy
  const waiting = [model, joints, parts].some((draft) => draft?.origin?.pending)
  // The stage screens' 「자세 확인 일에서 함께 확정」 is this very confirmation, not a blocker of it.
  const blockers = rows.find(({ confirmWhy }) => confirmWhy && confirmWhy !== '이미 확정한 판입니다.' && confirmWhy !== POSE_TASK_CONFIRM_WHY)?.confirmWhy
  const reasons = rows.flatMap(({ confirmReason }) => confirmReason ? [confirmReason] : [])
  const confirmReason = reasons.length ? {
    checks: [...new Set(reasons.flatMap(({ checks }) => checks))], text: reasons.map(({ text }) => text).join(' ')
  } : null
  const lockedWhy = held ?? (!touchRef ? '픽셀 손질을 먼저 확정해 주세요.' : null)
  const confirmWhy = lockedWhy ?? (waiting ? pending : recut ? '다시 자르기 전에 이전 편집을 어떻게 쓸지 골라 주세요.'
    : upstream?.asking ? '새 손질 판을 어떻게 쓸지 골라 주세요.'
    : (guidesChanged || attempt?.kind === 'stopped') ? POSE_GUIDE_RECUT
    : confirmed ? '이미 확정한 판입니다.'
    : !reviewed ? '모형에 맞춰 관절과 부위를 계산해 주세요.' : blockers ?? null)
  const fitted = model ? documentHash(model.document) !== s.initialModel : !!modelVersion
  const status: PoseTaskView['status'] = confirmed ? 'confirmed' : reviewed ? 'review' : fitted ? 'calculate' : 'fit'
  // W75 리뷰: a draft under review cut by an older rule is offered 「새 규칙으로 다시 자르기」, and says whether it holds
  // hand edits (the new cut carries them or stops to ask; what cannot move is lost if the person cuts fresh).
  // W75real2-01: a confirmed pose too; the new cut opens a new draft and the confirmed version stays.
  const cutRule = (status === 'review' || status === 'confirmed') && parts && oldCut(parts.origin) && !recut && !guidesChanged
    ? { edited: await handEdited(asset, parts) } : null
  const guideAction = attempt?.kind === 'stopped' ? '울타리 고치기' : guidesChanged || attempt?.kind === 'failed' ? POSE_GUIDE_RECUT : null
  const guideStatus = attempt?.kind === 'stopped' ? '멈춤' : attempt?.kind === 'failed' ? '자르지 못함'
    : guidesChanged ? '울타리 바뀜' : guides ? '울타리 적용됨' : null
  const view: PoseTaskView & PoseGuideView = {
    status, recut, upstream, confirmReason: confirmWhy ? null : confirmReason, ...(cutRule && { cutRule }),
    ...(guides && { guides }), guidesChanged, guideHash, guideAction, guideStatus,
    guideError: attempt?.kind === 'failed' ? attempt.error : null,
    ...(attempt?.kind === 'stopped' && { guideProblems: attempt.problems })
  }
  const confirmHash = confirmWhy ? null : hashJson([
    sourceHash, selectedTouch, rows.map(({ checks, checksOff, confirmReason }) => [checks?.checks, checksOff, confirmReason])
  ])
  return {
    view, rows, lockedWhy, confirmWhy, confirmHash, draftHash: poseDraftHash(s), hasDraft: [model, joints, parts].some(Boolean) && !confirmed,
    partsDocument, selectedTouch
  }
}

async function modelOnTouch(asset: AssetHandle, touch: InputRef, old?: PixelDocument): Promise<PixelDocument> {
  const document = await inputDraft(await poseContext(asset, MANNEQUIN_STAGE), [touch])
  if (old && (old.width !== document.width || old.height !== document.height)) {
    throw new Error(cannotKeepSize)
  }
  const fit = old && mannequinLayer(old)?.layer.mannequin
  if (!fit) return document
  return { ...document, layers: document.layers.map((layer) =>
    layer.kind === 'rig-part' && layer.mannequin ? { ...layer, mannequin: fit } : layer) }
}

async function jointsOnTouch(asset: AssetHandle, s: Snapshot, document: PixelDocument, model: PixelDocument, replace: boolean, options: Options) {
  const old = s.joints?.document ?? s.jointVersion?.document
  const oldRig = old && rigLayer(old)
  const restored = s.joints?.origin?.startedFrom?.stageId === JOINTS && activePoseInputs(JOINTS, s.joints.origin)
  if (replace || !old || !oldRig || (!restored && !await handEdits(store(asset, JOINTS)))) {
    return { result: await calculatePoseJoints({ asset, touch: document, model }, options), kept: false }
  }
  if (old.width !== document.width || old.height !== document.height) {
    throw new Error('손질 그림의 크기가 달라 고친 관절을 옮길 수 없습니다. 처음부터 다시 시작해 주세요.')
  }
  const ctx = await poseContext(asset, JOINTS)
  const result = await withRigWorkFolder((dir) => calculateRigStage({
    ctx, setup: document, model: modelFit(model), joints: null, check: true,
    baseDocument: { ...document, layers: [...document.layers, oldRig] }
  }, dir, { ...options, resourceRoot: options.resourceRoot ?? process.cwd() }))
  return { result, kept: true }
}

async function partsOnTouch(s: Snapshot, source: {
  asset: AssetHandle
  touch: PixelDocument
  model: PixelDocument
  joints: PixelDocument
  touchRef: InputRef
  previousJoints?: PixelDocument
}, options: Options, { fresh = false, decision, previewKeep = false }: {
  fresh?: boolean
  decision?: PoseRecutDecision
  previewKeep?: boolean
} = {}) {
  const { asset, touch, model, touchRef } = source
  const oldParts = s.parts?.document ?? s.partVersion?.document
  const oldSource = s.parts ? s.parts.origin?.pose : s.partVersion ?? undefined
  const guideRecut = !fresh && poseGuidesChanged(oldParts, oldSource)
  const oldLayer = oldParts && rigLayer(oldParts)
  const guides = !fresh && oldLayer?.guides ? { ...oldLayer.guides, touch: touchRef } : undefined
  if (guides) {
    if (guides.width !== touch.width || guides.height !== touch.height) {
      return { kind: 'failed' as const, error: '울타리의 그림 크기가 달라 이어 쓸 수 없습니다.' }
    }
    if (guides.bodyPlan && !samePlan(guides.bodyPlan, modelFit(model))) {
      return { kind: 'failed' as const, error: '울타리의 몸 틀이 달라 이어 쓸 수 없습니다.' }
    }
    if (guides.direction !== await bodyBaseDirection(asset, touch)) {
      return { kind: 'failed' as const, error: '울타리의 방향이 달라 이어 쓸 수 없습니다.' }
    }
  }
  const baseline = oldParts && !fresh ? await partsBaseline(asset, s.parts, s.partVersion) : null
  // An old cut that can be reproduced has no edits to carry even if it has no baseline record.
  const untouched = !!oldParts && !fresh && !baseline && !decision && await untouchedParts(asset, s.parts, s.parts ? null : s.partVersion, options)
  const prior = oldParts && !fresh && !untouched ? { document: oldParts, baseline } : undefined
  let slotOrder: string[] | undefined
  if ((guides || guideRecut) && oldLayer) {
    const usedJoint = s.parts?.origin?.pose?.drafts.find(({ stageId }) => stageId === JOINTS)?.hash ??
      s.partVersion?.inputs.find(({ stageId }) => stageId === JOINTS)?.hash
    const previousJoint = [source.previousJoints, s.jointVersion?.document]
      .find((doc) => doc && documentHash(doc) === usedJoint)
    const automatic = previousJoint && rigLayer(previousJoint)
    const order = rigSlotIds(oldLayer)
    // A depth order that still matches its input joints can follow the new joints' order.
    if (!automatic || hashJson(rigSlotIds(automatic)) !== hashJson(order)) slotOrder = order
  }
  const input = { asset, touch, model, joints: source.joints, prior, guides, guideRecut, slotOrder }
  const result = await calculatePoseParts(input, options, decision)
  // A preview checks whether the paint can be kept, including when the real cut would ask first.
  return previewKeep && result.kind === 'choice' && result.hidden !== null
    ? calculatePoseParts(input, options, { kind: 'keep', sourceHash: result.sourceHash })
    : result
}

export async function previewPoseKeep(target: CharacterTaskTarget, sourceHash: string, options: Options = {}, idle = () => {}): Promise<PoseKeepPreview> {
  const first = await stageAsset(target)
  return graphLock(first, async () => {
    const asset = await stageAsset(target)
    if (target.taskId !== 'pose' || !await hasPoseTask(asset)) throw new Error('이 캐릭터에는 자세 확인 일이 없습니다.')
    await refuseHeld(asset.dir, 'edit')
    return withStageLocks(configurationRoot(asset), async () => {
      idle()
      const s = await snapshot(asset)
      const touchRef = s.touchRef
      if (sourceHash !== s.sourceHash || !s.used || !touchRef || samePoseInput(s.used, touchRef)) throw new Error(changed)
      if ([s.model, s.joints, s.parts].some((draft) => draft?.origin?.pending)) throw new Error(pending)
      const old = s.model?.document ?? s.modelVersion?.document
      const touch = await readPinned(asset, touchRef)
      if (old && (old.width !== touch.document.width || old.height !== touch.document.height)) {
        return { blockedWhy: cannotKeepSize }
      }
      const model = await modelOnTouch(asset, touchRef, old)
      if (s.parts || s.partVersion || s.joints || s.jointVersion) {
        const blockedWhy = await withRigWorkFolder(async (dir) => {
          class PreviewBlobs extends BlobStore {
            override async get(ref: BlobRef): Promise<Buffer> {
              return super.get(ref).catch((error: NodeJS.ErrnoException) => {
                if (error.code !== 'ENOENT') throw error
                return asset.blobs.get(ref)
              })
            }
          }
          const scratch = { ...asset, blobs: new PreviewBlobs(dir) }
          const { result: joints } = await jointsOnTouch(scratch, s, touch.document, model, false, options)
          const bodyCheck = joints.checks.find(({ id }) => id === 'rigBody')
          if (bodyCheck && !bodyCheck.ok) return bodyCheck.text
          if (!s.parts && !s.partVersion) return null
          const result = await partsOnTouch(s, {
            asset: scratch, touch: touch.document, model, joints: joints.document, touchRef, previousJoints: s.joints?.document
          }, options, { previewKeep: true })
          if (result.kind === 'failed') return result.error
          if (result.kind === 'stopped') {
            const problem = result.problems[0]
            return problem?.kind === 'no-owner' ? '울타리 안에 주인이 없는 칸이 있어 부위를 옮길 수 없습니다.'
              : '울타리로 자른 결과에 빈 부위가 있어 편집을 옮길 수 없습니다.'
          }
          if (result.kind === 'choice') return '처음 자른 부위를 찾지 못해 손수정 칠과 점을 확인할 수 없습니다.'
          if (result.kind !== 'conflict') return null
          const edits = [
            (result.unkept === null || result.unkept.length > 0) && '손수정 칠',
            result.unkeptPoints.length > 0 && '붙는 점·도는 점',
            result.unkeptMoves.length > 0 && '옮긴 경계 칸',
            result.unkeptFx.length > 0 && '효과 모양'
          ].filter(Boolean)
          return `${edits.join(', ')}을 새 손질에 옮길 수 없습니다.`
        }).catch((error: unknown) => error instanceof Error ? error.message : String(error))
        if (blockedWhy) return { blockedWhy }
      }
      return { picture: await preview(asset, model) }
    })
  })
}

export async function preparePose(target: CharacterTaskTarget, request: PosePrepareRequest, options: Options = {}, idle = () => {},
  onFailure?: (cause: unknown, details: Pick<ErrorAttempt, 'target' | 'location' | 'picturePng'> & { code?: ErrorAttempt['code'] }) => void
): Promise<string> {
  const initial = await stageAsset(target)
  const inLock = <T>(work: (asset: AssetHandle, s: Snapshot) => Promise<T>) => graphLock(initial, async () => {
    const asset = await stageAsset(target)
    if (target.taskId !== 'pose' || !await hasPoseTask(asset)) throw new Error('이 캐릭터에는 자세 확인 일이 없습니다.')
    await refuseHeld(asset.dir, 'edit')
    await Promise.all(poseStages.map((id) => mkdir(store(asset, id).dir, { recursive: true })))
    return withStageLocks(configurationRoot(asset), async () => {
      idle()
      options.signal?.throwIfAborted()
      const s = await snapshot(asset)
      if (!s.touchRef) throw new Error('픽셀 손질을 먼저 확정해 주세요.')
      if ([s.model, s.joints, s.parts].some((draft) => draft?.origin?.pending)) throw new Error(pending)
      return work(asset, s)
    })
  })
  const verify = (s: Snapshot, expected: Snapshot) => {
    if (s.sourceHash !== expected.sourceHash || hashJson(s.choices) !== hashJson(expected.choices)) throw new Error(changed)
  }

  if (request.kind === 'model' || request.kind === 'upstream') return inLock(async (asset, s) => {
    const touch = s.touchRef!
    const { model, modelVersion, choices, used } = s
    const stage = store(asset, MANNEQUIN_STAGE)
    if (request.kind === 'upstream') {
      if (request.sourceHash !== s.sourceHash || !used || samePoseInput(used, touch)) throw new Error(changed)
      if (request.choice === 'previous') {
        await writeJsonAtomic(choicesPath(asset), { ...choices, previous: touch, previousUsed: used })
        return '이전 판을 그대로 씁니다.'
      }
      if (request.choice !== 'keep' && request.choice !== 'fresh') throw new Error('새 손질 판을 쓰는 방법을 골라 주세요.')
    } else if (model && used) {
      await readPinned(asset, used)
      if (!model.origin?.pose) await stage.alignOriginInLock(model, {
        ...model.origin, ...poseOrigin({ touch: used, drafts: [] })
      })
      return '모형 작업본을 열 수 있습니다.'
    }
    if (request.kind === 'model' && modelVersion && used) {
      await readPinned(asset, used)
      await stage.replaceDraftInLock(modelVersion.document, 'human', {
        ...poseOrigin({ touch: used, drafts: [], initialModel: null }),
        candidateId: modelVersion.candidateId, runId: modelVersion.runId
      }, model)
      return '확정한 모형에서 작업본을 준비했습니다.'
    }
    const keep = request.kind === 'upstream' && request.choice === 'keep'
    const document = await modelOnTouch(asset, touch, keep ? model?.document ?? modelVersion?.document : undefined)
    const pose: PoseDraftInputs = {
      touch, drafts: [], initialModel: keep ? null : documentHash(parsePixelDocument(document)),
      ...(request.kind === 'upstream' && request.choice === 'fresh' && { fresh: true })
    }
    await stage.replaceDraftInLock(document, 'human', poseOrigin(pose), model)
    return keep ? '새 손질에 모형을 옮겼습니다.' : '모형 작업본을 준비했습니다.'
  })

  if (request.kind !== 'calculate' || (request.decision && !['keep', 'fresh', 'cancel'].includes(request.decision.kind))) {
    throw new Error('자세 확인에서 할 일을 골라 주세요.')
  }
  const start = await inLock(async (asset, s) => {
    if (request.guideHash !== undefined && request.guideHash !== poseGuideHash(s.parts?.document ?? s.partVersion?.document)) {
      throw new Error(changed)
    }
    const useInitial = request.useInitialModel === true && !request.decision
    if (useInitial && !s.model && !s.modelVersion) {
      const touch = s.touchRef!
      const document = await inputDraft(await poseContext(asset, MANNEQUIN_STAGE), [touch])
      await store(asset, MANNEQUIN_STAGE).replaceDraftInLock(document, 'human', poseOrigin({ touch, drafts: [], initialModel: null }), null)
      s = await snapshot(asset)
    }
    const touch = s.selectedTouch
    if (!s.model || !touch || !samePoseInput(s.used, touch)) throw new Error('사용할 손질에 모형을 맞춘 뒤 계산해 주세요.')
    const initialModel = documentHash(s.model.document) === s.initialModel
    if (initialModel && !useInitial) throw new Error('처음 모형을 그대로 쓰거나 편집기에서 맞춘 모형을 적용해 주세요.')
    if (!s.model.origin?.pose) {
      await store(asset, MANNEQUIN_STAGE).alignOriginInLock(s.model, {
        ...s.model.origin, ...poseOrigin({ touch, drafts: [] })
      })
      s = await snapshot(asset)
    }
    const pose = dependencies(touch, s.model!.document)
    const source = await resolveStageSource(asset, JOINTS, pose)
    if (initialModel) {
      const draft = s.model!
      await store(asset, MANNEQUIN_STAGE).alignOriginInLock(draft, {
        ...draft.origin!, pose: { ...draft.origin!.pose!, initialModel: null, ...(s.fresh && { fresh: true }) }
      })
      s = await snapshot(asset)
    }
    return { asset, s, pose, document: source.touch.document, model: source.model!.document }
  })
  const { asset, pose, document, model } = start
  let s = start.s
  const locate = (stageId: string, frameId = document.frames[0]?.id) => ({ place: { assetId: target.assetId, stageId, frameId } })
  const reportJointFailure = (cause: unknown): never => {
    onFailure?.(cause, { target: { stageId: JOINTS }, location: locate(JOINTS) })
    throw cause
  }
  const jointsStore = store(asset, JOINTS)
  let joints = s.joints
  const fresh = s.fresh && !samePoseInput(s.parts?.origin?.pose?.touch, pose.touch)
  if (!joints || !usesSource(joints.origin, pose)) {
    if (request.decision) throw new Error(changed)
    const replaceJoints = fresh && !samePoseInput(joints?.origin?.pose?.touch, pose.touch)
    const ctx = await poseContext(asset, JOINTS)
    const { result, kept } = await jointsOnTouch(asset, s, document, model, replaceJoints, options).catch(reportJointFailure)
    s = await inLock(async (owner, current) => {
      verify(current, s)
      await resolveStageSource(owner, JOINTS, pose)
      await saveStageArtifacts(ctx, result.document, { checks: result.checks, proposals: result.proposals, skipped: result.skipped })
      if (kept) await markKept(jointsStore, result.document)
      await jointsStore.replaceDraftInLock(result.document, 'tool:stage', poseOrigin(pose), current.joints)
      return snapshot(owner)
    })
    joints = s.joints!
  }
  if (!await stageArtifactsOf(asset, JOINTS, joints.document)) {
    const ctx = await poseContext(asset, JOINTS)
    const baseDocument = joints.document
    const { checks, proposals, skipped } = await withRigWorkFolder((dir) => calculateRigStage({
      ctx, setup: document, model: modelFit(model), joints: null, check: true, baseDocument
    }, dir, { ...options, resourceRoot: options.resourceRoot ?? process.cwd() })).catch(reportJointFailure)
    await inLock(async (owner, current) => {
      verify(current, s)
      await resolveStageSource(owner, JOINTS, pose)
      await saveStageArtifacts(ctx, baseDocument, { checks, proposals, skipped })
    })
  }
  const partsSource = dependencies(pose.touch, model, joints.document)
  // W75 리뷰: 「새 규칙으로 다시 자르기」 (and the answers it may ask for) cuts parts made by an older rule again.
  const newCut = (request.newCut || !!request.decision) && !!s.parts && oldCut(s.parts.origin)
  const oldParts = s.parts?.document ?? s.partVersion?.document
  const oldSource = s.parts ? s.parts.origin?.pose : s.partVersion ?? undefined
  const guideRecut = !fresh && poseGuidesChanged(oldParts, oldSource)
  if (s.parts && usesSource(s.parts.origin, partsSource) && !newCut && !guideRecut && !request.decision && !currentGuideAttempt(s)) {
    return '현재 관절과 부위 작업본을 그대로 씁니다.'
  }
  const result = await partsOnTouch(s, {
    asset, touch: document, model, joints: joints.document, touchRef: pose.touch, previousJoints: start.s.joints?.document
  }, options, { fresh, decision: request.decision }).catch((cause: unknown) => {
    onFailure?.(cause, { target: { stageId: PARTS }, location: locate(PARTS) })
    throw cause
  })
  return inLock(async (owner, current) => {
    verify(current, s)
    await resolveStageSource(owner, PARTS, partsSource)
    const { recut: _recut, guideAttempt: _attempt, ...choices } = current.choices
    if (result.kind === 'stopped' || result.kind === 'failed') {
      await writeJsonAtomic(choicesPath(owner), { ...choices, guideAttempt: {
        snapshot: current.sourceHash, result,
        ...(result.kind === 'stopped' && current.parts && { partsDraftCreatedAt: current.parts.createdAt })
      } })
      if (onFailure) {
        const first = result.kind === 'stopped' ? result.problems[0] : undefined
        const points = result.kind === 'stopped' && first
          ? result.problems.filter((problem) => problem.kind === first.kind && problem.group === first.group).flatMap((problem) => problem.cells)
          : []
        const cells = points.slice(0, 256).map(([x, y]) => ({ x, y }))
        const layerId = (current.parts?.document && rigLayer(current.parts.document))?.id
        const location = locate(PARTS)
        const { frameId } = location.place
        onFailure(result.kind === 'failed' ? result.error : first?.kind === 'no-owner' ? '주인이 없는 칸이 있습니다.' : '빈 부위가 있습니다.', {
          code: first?.kind,
          target: { stageId: PARTS, groupId: first?.group || undefined },
          location: { place: { ...location.place, layerId }, spot: { frameId, layerId, cells }, ...(cells.length && {
            picture: { bounds: { x: 0, y: 0, w: document.width, h: document.height }, cells, cellCount: points.length }
          }) },
          picturePng: cells.length && frameId ? await framePng(asset, document, frameId).catch(() => undefined) : undefined
        })
      }
      return result.kind === 'stopped' ? '울타리 고치기' : '자르지 못함'
    }
    if (result.kind === 'cancelled') {
      await writeJsonAtomic(choicesPath(owner), choices)
      return '현재 부위 작업본을 그대로 둡니다.'
    }
    if (result.kind === 'choice' || result.kind === 'conflict') return askPoseRecut(owner, current, result)
    const ctx = await poseContext(owner, PARTS)
    const raw = await owner.blobs.put(Buffer.from(JSON.stringify(result.baseline)), 'json')
    const { checks, proposals, skipped } = result.result
    await saveStageArtifacts(ctx, result.result.document, { checks, proposals, skipped })
    const appliedGuideHash = poseGuideHash(result.result.document)
    await store(owner, PARTS).replaceDraftInLock(result.result.document, 'tool:stage',
      poseOrigin({ ...partsSource, baseline: raw.hash,
        ...(appliedGuideHash && { guideRule: PART_GUIDE_RULE, appliedGuideHash }) }), current.parts)
    if (current.choices.recut || current.choices.mode || current.choices.guideAttempt) await writeJsonAtomic(choicesPath(owner), { ...choices, mode: undefined })
    return '관절과 부위 작업본을 준비했습니다.'
  })
}

/** The caller holds the graph lock and has verified the version's input history. */
export async function restorePoseVersion(asset: AssetHandle, version: VersionFile<PixelDocument>, request: RestoreTaskRequest) {
  await refuseHeld(asset.dir, 'edit')
  const ownInput = (from: VersionFile<PixelDocument>, stageId: string) => {
    const ref = from.inputs.find((input) => input.stageId === stageId && input.assetId === asset.meta.assetId)
    if (!ref) throw new Error('이 자세에서 사용한 모형, 관절 또는 손질 판의 기록을 찾을 수 없습니다.')
    return ref
  }
  const joint = await readPinned(asset, ownInput(version, JOINTS))
  const model = await readPinned(asset, ownInput(joint, MANNEQUIN_STAGE))
  const touch = ownInput(joint, TOUCH)
  if (!samePoseInput(ownInput(model, TOUCH), touch)) throw new Error('이 자세의 관절과 모형이 서로 다른 손질 판을 사용합니다.')
  await withStageLocks(configurationRoot(asset), async () => {
    const s = await snapshot(asset)
    if (poseDraftHash(s) !== request.draftHash || [s.model, s.joints, s.parts].some((draft) => draft?.origin?.pending)) {
      throw new Error('보관할 작업본이 바뀌었습니다. 현재 작업본을 확인해 주세요.')
    }
    const restoredAgainst = s.touchRef && !samePoseInput(touch, s.touchRef) ? s.touchRef : undefined
    // W75recut2 리뷰 2: the restored parts keep the rule they were cut with: the version's own record, else the draft
    // of that very document (versions confirmed before the record was written); none means the older rule.
    const cut = version.partCut ?? (s.parts && documentHash(s.parts.document) === version.documentHash ? s.parts.origin?.pose?.cut : undefined)
    const { cut: _current, ...partsPose } = dependencies(touch, model.document, joint.document)
    const origins = [
      poseOrigin({ touch, drafts: [], initialModel: null, restoredAgainst }),
      { ...poseOrigin(dependencies(touch, model.document)), startedFrom: versionRef(asset, joint) },
      { ...poseOrigin({ ...partsPose, ...(cut !== undefined && { cut }),
        ...(version.baseline && { baseline: version.baseline }),
        ...(version.guideRule !== undefined && { guideRule: version.guideRule }),
        ...(version.appliedGuideHash && { appliedGuideHash: version.appliedGuideHash }) }), startedFrom: versionRef(asset, version) }
    ]
    const versions = [model, joint, version]
    const drafts = [s.model, s.joints, s.parts]
    // Old variant parts are read against the existing joints. Check and replace them before changing those joints.
    const order = [...poseStages.entries()]
    if (asset.meta.variantOf) order.reverse()
    for (const [i, stageId] of order) {
      const { document, candidateId, runId } = versions[i]
      await store(asset, stageId).replaceDraftInLock(document, 'human', { ...origins[i], candidateId, runId }, drafts[i])
    }
  })
}

export async function confirmPoseTask(target: CharacterTaskTarget, request: ConfirmTaskRequest, idle = () => {}, checkpoint?: CommitHooks['checkpoint']) {
  const initial = await stageAsset(target)
  return commitTaskVersions(initial, async () => {
    idle()
    const asset = await stageAsset(target)
    if (target.taskId !== 'pose' || !await hasPoseTask(asset)) throw new Error('이 캐릭터에는 자세 확인 일이 없습니다.')
    const s = await snapshot(asset)
    const stages = await Promise.all(poseStages.map(async (id) => viewStage(await poseContext(asset, id), true)))
    const { view, rows, confirmWhy, confirmHash } = await inspectPose(asset, stages, s)
    if (confirmWhy) throw new Error(confirmWhy)
    if (confirmHash !== request.confirmHash) throw new Error(changed)
    const note = confirmNote({ confirmReason: view.confirmReason ?? undefined }, request.note)
    const touch = s.selectedTouch!
    const drafts = [s.model!, s.joints!, s.parts!]
    await resolveStageSource(asset, PARTS, s.parts!.origin!.pose!)
    const inputs: TaskStageDraft['inputs'][] = [() => [touch], ([model]) => [touch, model], ([, joints]) => [joints]]
    return poseStages.map((stageId, i): TaskStageDraft => {
      const row = rows.find(({ def }) => def.id === stageId)!
      return {
        stageId, draft: drafts[i], inputs: inputs[i], checksOff: row.checksOff?.map(({ key }) => key),
        ...(stageId === PARTS && drafts[i].origin?.pose?.cut !== undefined && { partCut: drafts[i].origin!.pose!.cut }),
        align: { draft: drafts[i], origin: (refs) => ({ ...drafts[i].origin, inputs: inputs[i](refs), startedFrom: refs[i] }) },
        ...(note && row.confirmReason && { note: { reason: note.reason, checks: row.confirmReason.checks } })
      }
    })
  }, { checkpoint })
}

export async function askPoseRecut(owner: AssetHandle, current: Snapshot,
  result: Extract<Awaited<ReturnType<typeof calculatePoseParts>>, { kind: 'choice' | 'conflict' }>, hooks?: WriteHooks) {
  const { recut: _recut, guideAttempt: _attempt, ...choices } = current.choices
  const ask: PoseRecutAsk = result.kind === 'choice'
    ? { kind: 'choice', sourceHash: result.sourceHash, hidden: result.hidden?.length ?? null }
    : { kind: 'conflict', sourceHash: result.sourceHash, unkept: result.unkept?.length ?? null,
      ...(result.discardHidden && { discardHidden: true }),
      unkeptPoints: result.unkeptPoints.length, unkeptMoves: new Set(result.unkeptMoves.flatMap((move) => [
        ...('cells' in move ? move.cells : []), ...(move.clearHidden ?? []).flatMap(({ cells }) => cells)
      ]).map(([x, y]) => `${x},${y}`)).size, unkeptFx: result.unkeptFx.length,
      previousPreview: await partColorPreview(owner, result.previous, partColorIds(result.previous, result.cut)),
      cutPreview: await partColorPreview(owner, result.cut, partColorIds(result.previous, result.cut)) }
  await writeJsonAtomic(choicesPath(owner), { ...choices, recut: { snapshot: current.sourceHash, ask } }, hooks)
  return '이전 부위 편집을 어떻게 쓸지 골라 주세요.'
}

export async function clearBlockRecut(asset: AssetHandle, s: Snapshot, hooks?: WriteHooks) {
  if (s.choices.recut?.snapshot === s.sourceHash) await writeJsonAtomic(choicesPath(asset), { ...s.choices, recut: undefined }, hooks)
}

export async function replaceBlockPose(asset: AssetHandle, s: Snapshot, model: PixelDocument, joints: PixelDocument,
  cut: Extract<Awaited<ReturnType<typeof calculatePoseParts>>, { kind: 'ready' }>, runId: string, setup: PixelDocument, options: Options, hooks: WriteHooks) {
  const ctx = await poseContext(asset, JOINTS)
  const report = await withRigWorkFolder(dir => calculateRigStage({
    ctx, setup, model: modelFit(model), joints: null, check: true, baseDocument: joints
  }, dir, { ...options, resourceRoot: options.resourceRoot ?? process.cwd() }))
  await saveStageArtifacts(ctx, joints, { checks: report.checks, proposals: report.proposals, skipped: report.skipped })
  const touch = s.selectedTouch!
  const baseline = await asset.blobs.put(Buffer.from(JSON.stringify(cut.baseline)), 'json')
  const { document, checks, proposals, skipped } = cut.result
  const origins = [
    poseOrigin({ touch, drafts: [], initialModel: null, ...(s.keepPrevious && { restoredAgainst: s.touchRef! }) }),
    poseOrigin(dependencies(touch, model)),
    poseOrigin({ ...dependencies(touch, model, joints), baseline: baseline.hash })
  ]
  const drafts = [s.model, s.joints, s.parts]
  for (const [i, id] of poseStages.entries()) {
    await new StageStore<PixelDocument>(asset, id, hooks).replaceDraftInLock([model, joints, document][i], 'tool:stage', { ...origins[i], runId }, drafts[i])
  }
  await saveStageArtifacts(await poseContext(asset, PARTS), document, { checks, proposals, skipped })
  await writeJsonAtomic(choicesPath(asset), {}, hooks)
}
