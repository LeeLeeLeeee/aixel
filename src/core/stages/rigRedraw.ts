import { overlapCellKey, resolvePixelMerge, type PixelMergeComparison } from '../../shared/pixelMerge'
import type { RunAcceptRequest } from '../../shared/runs'
import type { AssetHandle } from '../asset'
import { applyValueChange, buildsCuts, isValueChange } from '../edits'
import { hashJson } from '../hash'
import type { PixelDocument } from '../methods/pixel/document'
import { assertAppliedRigGuides, hiddenCells, paintShape, rigGuideHash, setupGuideState, type ShapeCell } from '../methods/pixel/rigChanges'
import { rigOnlyProblem } from '../methods/pixel/rigScope'
import { rigDrawOrder } from '../methods/pixel/render'
import { nearestColor } from '../methods/pixel/tools/color'
import { decodePng, pixelAt, type Rgba } from '../png'
import { documentHash, type StageStore } from '../stage'
import { comparePartEdits } from './partEdits'
import { rigLayer } from './rigStages'
import { type PreparedStageRun } from './runs'
import { readDraft, type PixelDraft } from './state'
import { readPoseBaseline } from './taskInputs'

export function setupPart(document: PixelDocument, partId: string) {
  const layer = rigLayer(document)
  const frameId = document.frames[0]?.id
  if (!layer || !frameId || !layer.parts.some(({ id, role }) => id === partId && role !== 'fx')) {
    throw new Error('기준 자세에서 다시 그릴 부위를 골라 주세요')
  }
  const place = layer.frames[frameId]?.find((item) => item.partId === partId)
  const shape = place && layer.shapes.find(({ id, partId: part }) => id === place.shapeId && part === partId)
  if (!place || !shape) throw new Error('기준 자세에서 이 부위의 모양을 찾을 수 없습니다')
  return { layer, frameId, place, shape }
}

type SetupPart = ReturnType<typeof setupPart>
const cellKey = ({ x, y }: { x: number; y: number }) => `${x},${y}`
export const shapeImage = async (asset: AssetHandle, part: SetupPart) => decodePng(await asset.blobs.get(part.shape.image))
const colorAt = (image: Rgba, x: number, y: number) =>
  x >= 0 && y >= 0 && x < image.width && y < image.height ? pixelAt(image, x, y) : null

/** The part's cells under the parts in front of it, inside the canvas. */
export async function coveredCells(asset: AssetHandle, document: PixelDocument, { layer, frameId, place, shape }: SetupPart, stageId: string) {
  const hidden = await hiddenCells(document, { blobs: asset.blobs }, layer, frameId, shape.id, stageId === '06-parts')
  return [...hidden].map((key) => {
    const [x, y] = key.split(',').map(Number)
    return { x, y }
  }).filter(({ x, y }) => place.x + x >= 0 && place.x + x < document.width && place.y + y >= 0 && place.y + y < document.height)
}

async function paintCells(asset: AssetHandle, document: PixelDocument, part: SetupPart, cells: ShapeCell[], stageId: string) {
  return cells.length ? paintShape(document, { blobs: asset.blobs }, part.layer.id, part.shape.id, cells,
    { mode: 'setup', setupFrameId: part.frameId, guideState: { stageId, appliedGuideHash: rigGuideHash(part.layer) } }) : []
}

function documentWithEdits(document: PixelDocument, edits: Awaited<ReturnType<typeof paintShape>>) {
  return edits.filter(isValueChange).reduce((doc, edit) => applyValueChange(doc, edit, 'forward'), document)
}

/**
 * Copy only the covered cells of the part from a picture on the character's own canvas. `filled`: just the cells the part
 * already has, and one left empty stays as it was.
 */
export async function redrawRigPicture(
  asset: AssetHandle, base: PixelDocument, partId: string, picture: Rgba, stageId = '06-parts', filled = false
): Promise<PixelDocument> {
  if (picture.width !== base.width || picture.height !== base.height) throw new Error('다시 그린 부위 그림의 크기가 캐릭터의 판과 다릅니다')
  const part = setupPart(base, partId)
  const [original, covered] = await Promise.all([shapeImage(asset, part), coveredCells(asset, base, part, stageId)])
  const changes = covered.flatMap(({ x, y }) => {
    const before = colorAt(original, x, y)
    const drawn = pixelAt(picture, part.place.x + x, part.place.y + y)
    const after = drawn && nearestColor(drawn, base.palette)
    return before === after || (filled && (!before || !after)) ? [] : [{ x, y, before, after }]
  })
  const document = documentWithEdits(base, await paintCells(asset, base, part, changes, stageId))
  const problem = await rigOnlyProblem(base, document, [partId], { blobs: asset.blobs })
  if (problem) throw new Error(problem)
  return document
}

export function rigRunGuideHash(prepared: PreparedStageRun): string | null {
  const layer = prepared.baseDocument && rigLayer(prepared.baseDocument)
  if (!layer || prepared.ctx.id !== '06-parts') return null
  assertAppliedRigGuides(layer, setupGuideState(prepared.ctx.id, prepared.draft?.origin?.pose))
  return rigGuideHash(layer)
}

function guideDrawOrder(document: PixelDocument | null): string | null {
  const layer = document && rigLayer(document)
  if (!layer?.guides || !document?.frames[0]) return null
  return hashJson(rigDrawOrder(layer.parts.map(({ id }) => id), layer.frames[document.frames[0].id] ?? []).map(({ partId }) => partId))
}

function assertSameRunGuides(initial: string | null, current: string | null, base: PixelDocument | null, mine: PixelDocument | null): void {
  if (initial !== current || (initial && guideDrawOrder(base) !== guideDrawOrder(mine))) {
    throw new Error('요청 뒤 울타리나 부위 순서가 바뀌었습니다. 다시 요청해 주세요')
  }
}

export async function assertRigRunGuides(prepared: PreparedStageRun): Promise<void> {
  if (prepared.ctx.id !== '06-parts') return
  const initial = rigRunGuideHash(prepared)
  const draft = await readDraft(prepared.ctx)
  const layer = draft && rigLayer(draft.document)
  assertSameRunGuides(initial, layer ? rigGuideHash(layer) : null, prepared.baseDocument, draft?.document ?? null)
  if (layer) assertAppliedRigGuides(layer, setupGuideState(prepared.ctx.id, draft.origin?.pose))
}

/** Record who last changed each proposed cell. The pose baseline also covers hand work carried into a new draft. */
async function handPainted(stage: StageStore<PixelDocument>, draft: PixelDraft, partId: string, remaining: Set<string>) {
  const ctx = { blobs: stage.asset.blobs }
  const hand = new Set<string>()
  const collect = async (before: PixelDocument, after: PixelDocument, manual: boolean) => {
    const diff = await comparePartEdits(before, after, ctx)
    for (const cell of diff?.hidden ?? []) {
      if (cell.partId === partId && remaining.delete(cellKey(cell)) && manual) hand.add(cellKey(cell))
    }
  }
  let current = draft.document
  const ids = [...draft.history.done].reverse()
  for await (const before of stage.earlierDocuments(draft)) {
    const bundle = await stage.readEdit(ids.shift()!)
    await collect(before, current, !buildsCuts(bundle))
    if (!remaining.size) return hand
    current = before
  }
  const baseline = await readPoseBaseline(stage.asset, draft.origin?.pose)
  if (baseline) await collect(baseline, current, true)
  else if (draft.origin?.startedFrom?.stageId === stage.stageId) {
    // The history starts at a confirmed version. Its older paint and erasures are untracked.
    for (const cell of remaining) hand.add(cell)
  }
  return hand
}

export async function compareRigRedraw(
  stage: StageStore<PixelDocument>, partId: string, base: PixelDocument, ai: PixelDocument, draft: PixelDraft | null
): Promise<PixelMergeComparison & { problems: string[] }> {
  const result: PixelMergeComparison & { problems: string[] } = { aiCells: [], mineCount: 0, overlaps: [], problems: [] }
  try {
    if (!draft) throw new Error('부위 작업본을 다시 열어 주세요')
    const { asset } = stage
    const mine = draft.document
    const original = setupPart(base, partId)
    const here = setupPart(mine, partId)
    const suggestedPart = setupPart(ai, partId)
    const { stageId } = stage
    if (stageId === '06-parts') {
      assertSameRunGuides(rigGuideHash(original.layer), rigGuideHash(here.layer), base, mine)
      assertAppliedRigGuides(here.layer, setupGuideState(stageId, draft.origin?.pose))
    }
    const [old, proposed, current] = await Promise.all([original, suggestedPart, here].map((part) => shapeImage(asset, part)))
    const guided = stageId === '06-parts' && original.layer.guides?.groups.some(({ parts }) => parts.includes(partId))
    const placement = ({ place, shape }: SetupPart) => guided
      ? { ...place, x: place.x + (shape.grown?.x ?? 0), y: place.y + (shape.grown?.y ?? 0) }
      : place
    if (base.width !== mine.width || base.height !== mine.height || original.layer.id !== here.layer.id ||
        original.frameId !== here.frameId || hashJson(placement(original)) !== hashJson(placement(here)) ||
        (!guided && (current.width !== old.width || current.height !== old.height ||
          proposed.width !== old.width || proposed.height !== old.height))) {
      throw new Error('다시 그리는 사이 부위의 모양 크기나 자리가 바뀌었습니다')
    }
    const covered = await coveredCells(asset, base, original, stageId)
    const { x: left, y: top } = original.place
    const dx = left - here.place.x, dy = top - here.place.y
    const coveredNow = new Set((await coveredCells(asset, mine, here, stageId)).map(({ x, y }) => cellKey({ x: x - dx, y: y - dy })))
    const suggestionAt = (x: number, y: number) =>
      colorAt(proposed, x + original.place.x - suggestedPart.place.x, y + original.place.y - suggestedPart.place.y)
    const changes = covered.flatMap(({ x, y }) => {
      const before = colorAt(old, x, y)
      const after = suggestionAt(x, y)
      return before === after ? [] : [{ x, y, before, after }]
    })
    const checked = documentWithEdits(base, await paintCells(asset, base, original, changes, stageId))
    if (documentHash(checked) !== documentHash(ai)) throw new Error('받은 그림이 선택한 부위의 가려진 칸 밖을 바꿨습니다')
    if (changes.some((cell) => !coveredNow.has(cellKey(cell)))) throw new Error('다시 그리는 사이 결과의 가려진 칸이 드러났습니다')
    if (changes.some(({ after }) => after !== null && !mine.palette.includes(after))) throw new Error('받은 그림의 색이 현재 팔레트에 없습니다')
    const pending = new Set(changes.map(({ x, y }) => cellKey({ x: x + left, y: y + top })))
    const hand = pending.size ? await handPainted(stage, draft, partId, pending) : new Set<string>()
    for (const { x, y } of covered) {
      const before = colorAt(old, x, y)
      const painted = colorAt(current, x + dx, y + dy)
      const suggested = suggestionAt(x, y)
      if (suggested === painted) continue
      if (suggested === before) {
        result.mineCount++
        continue
      }
      const cell = { layerId: here.layer.id, frameId: here.frameId, x: x + left, y: y + top, base: before, ai: suggested }
      if (painted !== before || hand.has(cellKey(cell))) result.overlaps.push({ ...cell, mine: painted })
      else result.aiCells.push(cell)
    }
  } catch (error) {
    result.problems.push(error instanceof Error ? error.message : String(error))
  }
  return result
}

export async function takeRigRedraw(
  stage: StageStore<PixelDocument>, partId: string, base: PixelDocument, ai: PixelDocument,
  request: Pick<RunAcceptRequest, 'draftHash' | 'picks'>, runId: string, reason: string, guard: () => void
) {
  return stage.saveEdit({
    author: `run:${runId}`, reason, baseHash: request.draftHash, guard,
    prepare: async (draft) => {
      const comparison = await compareRigRedraw(stage, partId, base, ai, draft)
      if (comparison.problems.length) throw new Error(comparison.problems.join('\n'))
      const remaining = new Set(comparison.overlaps.map(overlapCellKey))
      if ((request.picks ?? []).some((pick) => (pick.keep !== 'mine' && pick.keep !== 'ai') || !remaining.delete(overlapCellKey(pick))) || remaining.size) {
        throw new Error('겹친 칸마다 어느 그림을 둘지 골라 주세요')
      }
      const part = setupPart(draft.document, partId)
      const edits = resolvePixelMerge(comparison, request.picks).map(({ x, y, before, after }) =>
        ({ x: x - part.place.x, y: y - part.place.y, before, after }))
      const changes = await paintCells(stage.asset, draft.document, part, edits, stage.stageId)
      const problem = await rigOnlyProblem(draft.document, documentWithEdits(draft.document, changes), [partId], { blobs: stage.asset.blobs })
      if (problem) throw new Error(problem)
      return changes
    }
  })
}
