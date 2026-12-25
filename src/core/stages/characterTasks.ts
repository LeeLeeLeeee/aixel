import { configurationRoot, openAsset, type AssetHandle } from '../asset'
import { hashJson } from '../hash'
import { StageStore, type InputRef } from '../stage'
import type { PixelDocument, RigPartLayer } from '../methods/pixel/document'
import { rigDrawOrder } from '../methods/pixel/render'
import { rigSlotIds } from '../methods/pixel/rigFolderIo'
import { hiddenPartGuides, partOwners } from '../methods/pixel/rigOverlay'
import { decodePng } from '../png'
import { DIRECTIONS_STAGE } from '../../shared/rig'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { buildGuideCutInput, cellInGuideSpans } from '../../shared/partGuides'
import type { CharacterTaskId, CharacterTaskTarget, CharacterTasksView, PoseTaskView, RestoreTaskRequest } from '../../shared/characterTasks'
import type { StageGraph, StageTarget } from '../../shared/stages'
import { CLEAN, DESIGN, JOINTS, PARTS, PIXEL, TOUCH, isDirectionParts, stageAsset, stageContextOf } from './character'
import { characterTaskIds, startedAtTouch } from './characterTaskKinds'
import { stageGraph } from './kinds'
import { trailStatus } from '../trail'
import { motionStageId } from './motions'
import { changedCells, preview } from './pictures'
import { readBlockProgress } from './blocks'
import { inspectPose, restorePoseVersion, type PoseGuideView } from './poseTaskWork'
import { rigLayer, type GuideJointFinding } from './rigStages'
import { readPixelTask } from './taskCleanup'
import { designHandoff } from './designConfirm'
import { graphLock, sharedRead, listStagesFromAsset, readDraft, store, versionRef } from './state'
import { bundleBaseMotions } from '../exportBundle'

const taskStages = {
  design: [DESIGN],
  pixel: [PIXEL, CLEAN, TOUCH],
  pose: [MANNEQUIN_STAGE, JOINTS, PARTS]
} satisfies Record<CharacterTaskId, string[]>

const PIXEL_FROM_ONE_PICTURE = '그림 한 장으로 만든 캐릭터라 픽셀 원본이 없습니다.'

interface GuideCount {
  id: string
  order: number
  losingPixels: number
  hiddenArea: number
}

export type CharacterTasksWithGuides = Omit<CharacterTasksView, 'pose'> & {
  pose: (PoseTaskView & PoseGuideView & {
    guideCounts: GuideCount[]
    guideJoints: GuideJointFinding[]
    guideLoss: string | null
  }) | null
}

async function guideCounts(asset: AssetHandle, document: PixelDocument, layer: RigPartLayer): Promise<GuideCount[]> {
  const input = buildGuideCutInput(layer.guides, rigSlotIds(layer))
  const frame = document.frames[0]?.id
  if (!input || !frame) return []
  const { width, height } = document
  const slots = layer.parts.map(({ id }) => id)
  const placements = rigDrawOrder(slots, layer.frames[frame] ?? [])
  const order = new Map(placements.map(({ partId }, i) => [partId, i]))
  const shapes = new Map(layer.shapes.map(({ id, image }) => [id, image]))
  const blobs = new Map(placements.flatMap(({ shapeId }) => {
    const blob = shapes.get(shapeId)
    return blob ? [[blob.hash, blob] as const] : []
  }))
  const images = new Map(await Promise.all([...blobs].map(async ([hash, blob]) =>
    [hash, decodePng(await asset.blobs.get(blob))] as const)))
  const owners = partOwners(layer, frame, images, width, height)
  return input.groups.map(({ id, parts, spans }) => {
    const members = new Set(parts)
    const places = placements.filter(({ partId }) => members.has(partId))
    const back = places.length ? order.get(places[0].partId)! : -1
    const outside = new Set<string>()
    for (const place of places) {
      const blob = shapes.get(place.shapeId)
      const image = blob && images.get(blob.hash)
      if (!image) continue
      for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
        if (!image.data[(y * image.width + x) * 4 + 3]) continue
        const cx = place.x + x, cy = place.y + y
        if (!cellInGuideSpans(spans, cx, cy)) outside.add(`${cx},${cy}`)
      }
    }
    let hiddenArea = 0
    if (back >= 0) for (const [y, x0, x1] of spans) for (let x = x0; x <= x1; x++) {
      const owner = slots[owners[y * width + x]]
      if (!members.has(owner) && (order.get(owner) ?? -1) > back) hiddenArea++
    }
    return { id, order: back + 1, losingPixels: outside.size, hiddenArea }
  })
}

export async function readRecordedInput(asset: AssetHandle, ref: InputRef) {
  if (typeof ref.assetId !== 'string' || !/^[\w-]+$/.test(ref.assetId) || !/^[a-z0-9][a-z0-9_-]*$/.test(ref.stageId) || !Number.isSafeInteger(ref.version) || ref.version < 1) {
    throw new Error('기록한 단계나 판 번호가 올바르지 않습니다.')
  }
  const owner = ref.assetId === asset.meta.assetId ? asset : await openAsset(asset.lib, ref.assetId)
  const stage = new StageStore(owner, ref.stageId)
  const used = await stage.readVersion(ref.version)
  if (used.version !== ref.version || ref.hash !== used.documentHash) throw new Error('해시나 판 번호가 바뀌었습니다.')
  return { stage, used }
}

export async function traceInputs(asset: AssetHandle, graph: StageGraph, refs: InputRef[]) {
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
      const { stage, used } = await readRecordedInput(asset, ref)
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

export async function readCharacterTasks(target: Omit<StageTarget, 'stageId'>): Promise<CharacterTasksWithGuides> {
  const first = await stageAsset(target)
  return sharedRead(first, 'tasks', async () => readCharacterTasksInLock(target, await stageAsset(target)))
}

async function readCharacterTasksInLock(target: Omit<StageTarget, 'stageId'>, asset: AssetHandle): Promise<CharacterTasksWithGuides> {
  const base = await stageGraph(asset)
  const ids = await characterTaskIds(asset)
  // PNG imports can already have joints and parts even though they have no model-based pose task.
  if (!ids.length && !(asset.meta.kind === 'character' && asset.meta.method === 'pixel' && asset.meta.partRig && !asset.meta.mannequin)) {
    return { graph: base, stages: [], tasks: [], pixel: null, pixelUpstream: null, pose: null, trail: await trailStatus(asset) }
  }
  const { graph, stages } = await listStagesFromAsset(target, asset, base, true)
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
      (await designHandoff(configurationRoot(asset)))?.draftHash === draftHash && stage.state === 'confirmed'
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
  const document = pose?.partsDocument
  const layer = document && rigLayer(document)
  const [partsPreview, hiddenParts, counts] = document
    ? await Promise.all([preview(asset, document), hiddenPartGuides(document, { blobs: asset.blobs }),
      layer?.guides ? guideCounts(asset, document, layer) : []])
    : [null, [], []]
  const jointCheck = !pose?.view.guidesChanged
    ? pose?.rows.find(({ def }) => def.id === PARTS)?.checks?.checks.find(({ id }) => id === 'guideJoints')
    : undefined
  const guideJoints = (jointCheck as { guideJoints?: GuideJointFinding[] } | undefined)?.guideJoints ?? []
  const count = pose?.view.guides?.groups.length
  const confirmedInputs = stages.flatMap(({ def, versions }) => {
    const version = versions.at(-1)
    return version && ([MANNEQUIN_STAGE, JOINTS, PARTS, DIRECTIONS_STAGE].includes(def.id) || isDirectionParts(def.id))
      ? [{ stageId: def.id, inputs: version.inputs }] : []
  })
  const confirmedMotions = await Promise.all(Object.values(asset.meta.motions).map(async (id) => {
    const stageId = motionStageId(id)
    const latest = await new StageStore<PixelDocument>(asset, stageId).latestVersion()
    return latest ? [{ stageId, inputs: latest.inputs }] : []
  }))
  confirmedInputs.push(...confirmedMotions.flat())
  const staleConfirmedStages = (await Promise.all(confirmedInputs.map(async ({ stageId, inputs }) =>
    (await traceInputs(asset, graph, inputs)).stale ? stageId : null))).filter((id) => id !== null)
  const latest = touch?.versions.at(-1)
  const previous = touch?.versions.at(-2)
  const basisChange = previous?.preview && latest?.preview && previous.documentHash !== latest.documentHash ? {
    previous: previous.version,
    cells: changedCells(decodePng(Buffer.from(previous.preview.split(',')[1], 'base64')),
      decodePng(Buffer.from(latest.preview.split(',')[1], 'base64')))
  } : undefined
  // A 기준 그림 the bundle cannot read is the send screen's to explain; the goal is then read without its old motions.
  const baseMotions = asset.meta.goal ? [] : await bundleBaseMotions(asset).catch(() => [])
  return {
    ...(asset.meta.goal && { goal: asset.meta.goal }),
    ...(baseMotions.length > 0 && { baseMotions }),
    ...(asset.meta.initialPose && { initialPose: asset.meta.initialPose }),
    trail: await trailStatus(asset),
    graph, stages, tasks, staleConfirmedStages, basisChange, blocks: pose ? await readBlockProgress(asset, pose.selectedTouch) : null, pixel: pixel?.pixel ?? null, pixelUpstream: pixel?.upstream ?? null,
    pose: pose ? { ...pose.view, partsPreview, hiddenParts, guideCounts: counts, guideJoints, guideLoss: count ? `울타리 ${count}개` : null } : null
  }
}

export async function restoreVersionAsDraft(target: CharacterTaskTarget, request: RestoreTaskRequest): Promise<CharacterTasksWithGuides> {
  const asset = await stageAsset(target)
  await graphLock(asset, async () => {
    const current = await stageAsset(target)
    const graph = await stageGraph(current)
    if (!(await characterTaskIds(current)).includes(target.taskId)) throw new Error('이 캐릭터에는 해당 일이 없습니다.')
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
