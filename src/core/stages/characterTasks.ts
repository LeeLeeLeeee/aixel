import { openAsset, type AssetHandle } from '../asset'
import { hashJson } from '../hash'
import { StageStore, type InputRef } from '../stage'
import type { PixelDocument } from '../methods/pixel/document'
import { hiddenPartGuides } from '../methods/pixel/rigOverlay'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import type { CharacterTaskId, CharacterTaskTarget, CharacterTasksView, RestoreTaskRequest } from '../../shared/characterTasks'
import type { StageGraph, StageTarget } from '../../shared/stages'
import { CLEAN, DESIGN, JOINTS, PARTS, PIXEL, TOUCH, stageAsset, stageContextOf } from './character'
import { stageGraph } from './kinds'
import { preview } from './pictures'
import { hasPoseTask, inspectPose, restorePoseVersion } from './poseTaskWork'
import { readPixelTask } from './taskCleanup'
import { designHandoff } from './designPreview'
import { graphLock, listStagesFromAsset, readDraft, store, versionRef } from './state'

const taskStages = {
  design: [DESIGN],
  pixel: [PIXEL, CLEAN, TOUCH],
  pose: [MANNEQUIN_STAGE, JOINTS, PARTS]
} satisfies Record<CharacterTaskId, string[]>

async function characterTaskIds(asset: AssetHandle, graph: StageGraph): Promise<CharacterTaskId[]> {
  if (graph.kind !== 'character' || graph.method !== 'pixel') return []
  // fix2: 자세 확인 works from the 손질 판 alone, so a one-picture character with a 모형 and a 부위 리그 keeps it.
  if (await hasPoseTask(asset)) return ['design', 'pixel', 'pose']
  if (await startedAtTouch(asset)) return []
  const { mannequin, partRig } = asset.meta
  return !mannequin && !partRig ? ['design', 'pixel'] : []
}

/**
 * W74 fix1: a character made from one picture (`aixel import`) has a 손질 picture but no 픽셀 원본 to work the 픽셀 손질
 * task from. It keeps the stage screens (과도기) until it has one: a design confirmed there makes none until the 픽셀
 * stage is opened. A character started from a design always has its 픽셀 원본 (draft or version) once 손질 exists.
 * Not asked when the character has a 자세 확인 task (see characterTaskIds).
 */
const PIXEL_FROM_ONE_PICTURE = '그림 한 장으로 만든 캐릭터라 픽셀 원본이 없습니다.'

async function startedAtTouch(asset: AssetHandle): Promise<boolean> {
  const pixel = new StageStore(asset, PIXEL)
  if (await pixel.hasDraft() || (await pixel.listVersions()).length) return false
  const touch = new StageStore(asset, TOUCH)
  return await touch.hasDraft() || (await touch.listVersions()).length > 0
}

async function traceInputs(asset: AssetHandle, graph: StageGraph, refs: InputRef[]) {
  const visited = new Set<string>()
  const inputs: InputRef[] = []
  const problems: string[] = []
  let stale = false
  async function visit(ref: InputRef): Promise<void> {
    const key = hashJson(ref)
    if (visited.has(key)) return
    visited.add(key)
    inputs.push(ref)
    try {
      const owner = ref.assetId === asset.meta.assetId ? asset : await openAsset(asset.lib, ref.assetId)
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(ref.stageId) || !Number.isSafeInteger(ref.version) || ref.version < 1) {
        throw new Error('기록한 단계나 판 번호가 올바르지 않습니다.')
      }
      const stage = new StageStore(owner, ref.stageId)
      const used = await stage.readVersion(ref.version)
      if (used.version !== ref.version || ref.hash !== used.documentHash) throw new Error('해시나 판 번호가 바뀌었습니다.')
      const latest = await stage.latestVersion()
      stale ||= latest?.version !== ref.version || latest.documentHash !== ref.hash
      for (const input of used.inputs) await visit(input)
    } catch {
      const name = graph.stages.find(({ id }) => id === ref.stageId)?.label ?? ref.stageId
      problems.push(`${name} ${ref.version}판을 읽지 못했거나 그림 해시가 달라졌습니다.`)
    }
  }
  for (const ref of refs) await visit(ref)
  const order = new Map(graph.stages.map(({ id }, index) => [id, index]))
  inputs.sort((a, b) => (order.get(a.stageId) ?? -1) - (order.get(b.stageId) ?? -1))
  return { inputs, problems, stale }
}

export async function readCharacterTasks(target: Omit<StageTarget, 'stageId'>): Promise<CharacterTasksView> {
  const first = await stageAsset(target)
  return graphLock(first, async () => readCharacterTasksInLock(target, await stageAsset(target)))
}

async function readCharacterTasksInLock(target: Omit<StageTarget, 'stageId'>, asset: AssetHandle): Promise<CharacterTasksView> {
  const graph = await stageGraph(asset)
  const ids = await characterTaskIds(asset, graph)
  if (!ids.length) return { graph, stages: [], tasks: [], pixel: null, pixelUpstream: null, pose: null }
  const { stages } = await listStagesFromAsset(target, asset, graph, true)
  const touch = stages.find(({ def }) => def.id === TOUCH)
  const pixelCtx = touch && stageContextOf(asset, touch.def)
  const pixel = ids.includes('pixel') && pixelCtx && !touch?.heldWhy ? await readPixelTask(pixelCtx) : null
  const pose = ids.includes('pose') ? await inspectPose(asset, stages) : null
  const tasks = await Promise.all(ids.map(async (id) => {
    const stageIds = taskStages[id]
    const representativeStageId = stageIds[stageIds.length - 1]
    const stage = stages.find(({ def }) => def.id === representativeStageId)!
    const records = await Promise.all(stage.versions.map(async (representative) => ({
      representative, ...await traceInputs(asset, graph, representative.inputs)
    })))
    if (id === 'pose' && pose) {
      const { lockedWhy, confirmWhy, confirmHash, draftHash, hasDraft } = pose
      return { id, stageIds, representativeStageId, versions: records, draftHash, lockedWhy, confirmWhy, confirmHash, hasDraft }
    }
    const stageStore = new StageStore<PixelDocument>(asset, representativeStageId)
    const draft = await stageStore.hasDraft() ? await stageStore.readDraft() : null
    const draftHash = draft ? hashJson(draft) : null
    const resumeDesign = id === 'design' && !stage.heldWhy && draftHash !== null &&
      (await designHandoff(asset.dir))?.draftHash === draftHash && stage.state === 'confirmed'
    if (id === 'pixel') {
      // fix3: a one-picture character with a 자세 확인 task gets here with only its 손질 picture; say why it is locked.
      const noSource = !pixel?.available && await startedAtTouch(asset)
      // fix5 (W2-01): a confirmed design without a pixel draft (older libraries) can make one here; the design task
      // cannot, since its 같은 시안 확정 is off.
      const confirmedDesign = stages.find(({ def }) => def.id === DESIGN)?.versions.at(-1)
      const pixelStage = stages.find(({ def }) => def.id === PIXEL)
      const fromDesign = !stage.heldWhy && !noSource && !pixel?.available && confirmedDesign && !pixelStage?.draft
        ? confirmedDesign.version : null
      const lockedWhy = stage.heldWhy ?? (noSource ? PIXEL_FROM_ONE_PICTURE
        : fromDesign ? `확정한 디자인 ${fromDesign}판으로 픽셀 원본을 만들어 주세요.`
          : !pixel?.available ? '디자인을 확정하고 픽셀 원본을 준비해 주세요.' : null)
      const confirmWhy = lockedWhy ?? pixel?.confirmWhy ?? (!pixel?.pixel ? '픽셀 원본의 정리 후보를 먼저 준비해 주세요.' : null)
      return {
        id, stageIds, representativeStageId, versions: records, draftHash,
        hasDraft: pixel?.pixel ? confirmWhy !== '이미 확정한 판입니다.' : stages.some(({ def, draft, state }) => stageIds.some((stageId) => stageId === def.id) && draft && state !== 'confirmed'),
        lockedWhy, confirmWhy, confirmHash: confirmWhy ? null : pixel?.confirmHash ?? null, fromDesign
      }
    }
    return {
      id, stageIds, representativeStageId, versions: records,
      hasDraft: resumeDesign || stages.some(({ def, draft, state }) => stageIds.some((stageId) => stageId === def.id) && draft && state !== 'confirmed'),
      lockedWhy: stage.heldWhy ?? null, confirmWhy: resumeDesign ? null : stage.confirmWhy,
      draftHash,
      confirmHash: resumeDesign || !stage.confirmWhy ? draftHash : null
    }
  }))
  const [partsPreview, hiddenParts] = pose?.partsDocument
    ? await Promise.all([preview(asset, pose.partsDocument), hiddenPartGuides(pose.partsDocument, { blobs: asset.blobs })])
    : [null, []]
  return {
    graph, stages, tasks, pixel: pixel?.pixel ?? null, pixelUpstream: pixel?.upstream ?? null,
    pose: pose ? { ...pose.view, partsPreview, hiddenParts } : null
  }
}

export async function restoreVersionAsDraft(target: CharacterTaskTarget, request: RestoreTaskRequest): Promise<CharacterTasksView> {
  const asset = await stageAsset(target)
  await graphLock(asset, async () => {
    const current = await stageAsset(target)
    const graph = await stageGraph(current)
    if (!(await characterTaskIds(current, graph)).includes(target.taskId)) throw new Error('이 캐릭터에는 해당 일이 없습니다.')
    const stageIds = taskStages[target.taskId]
    const def = graph.stages.find(({ id }) => id === stageIds[stageIds.length - 1])
    const ctx = def && stageContextOf(current, def)
    if (!ctx) throw new Error('이 캐릭터에는 해당 단계가 없습니다.')
    const version = await store(ctx).readVersion(request.version)
    if (version.version !== request.version) throw new Error('기록한 판 번호가 다릅니다.')
    const { problems } = await traceInputs(current, graph, version.inputs)
    if (problems.length) throw new Error(problems.join(' '))
    if (target.taskId === 'pose') return restorePoseVersion(current, version, request)
    const draft = await readDraft(ctx)
    if (draft?.origin?.pending || (draft ? hashJson(draft) : null) !== request.draftHash) {
      throw new Error('보관할 작업본이 바뀌었습니다. 현재 작업본을 확인해 주세요.')
    }
    await store(ctx).replaceDraft(version.document, 'human', {
      inputs: version.inputs,
      startedFrom: versionRef(current, version),
      ...(version.candidateId && { candidateId: version.candidateId }),
      ...(version.runId && { runId: version.runId })
    }, draft)
  })
  return readCharacterTasks(target)
}
