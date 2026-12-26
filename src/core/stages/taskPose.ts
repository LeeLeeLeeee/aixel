import type { GuideProblem, PartGuides } from '../../shared/partGuides'
import type { PoseRecutDecision } from '../../shared/characterTasks'
import type { AssetHandle } from '../asset'
import { hashJson } from '../hash'
import type { PixelDocument, RigCellMove, RigPart } from '../methods/pixel/document'
import { decodePng, pixelAt } from '../png'
import { documentHash } from '../stage'
import { JOINTS, PARTS } from './character'
import { comparePartEdits, keepBoundaryMoves, keepPartPoints, keepSomeHiddenPartEdits, type HiddenPartEdit, type PartPointEdit } from './partEdits'
import { calculateRigStage, modelFit, rigLayer, withRigWorkFolder, type RigCalculationOptions } from './rigStages'
import { GuideCutStopped } from './rigPython'
import type { PixelStageResult } from './runs'

type PoseCalculationOptions = Omit<RigCalculationOptions, 'resourceRoot'> & { resourceRoot?: string }

interface PoseSource {
  asset: AssetHandle
  touch: PixelDocument
  model: PixelDocument
}
interface PosePartsSource extends Omit<PoseSource, 'model'> {
  model?: PixelDocument
  joints: PixelDocument
  keepSlots?: string[]
  blockCut?: import('../../shared/partGuides').GuideCutInput
  guides?: PartGuides
  slotOrder?: string[]
  guideRecut?: boolean
  prior?: {
    /** The cut before manual edits. Pass null if no baseline could be recovered. */
    baseline: PixelDocument | null
    document: PixelDocument
  }
}

interface FxPaletteConflict {
  partId: string
  colors: string[]
}

type PosePartsOutcome = (
  | { kind: 'ready'; result: PixelStageResult; baseline: PixelDocument }
  | { kind: 'choice'; hidden: HiddenPartEdit[] | null }
  | { kind: 'conflict'; previous: PixelDocument; cut: PixelDocument; unkept: HiddenPartEdit[] | null;
    unkeptPoints: PartPointEdit[]; unkeptMoves: RigCellMove[]; unkeptFx: FxPaletteConflict[]; discardHidden: boolean }
  | { kind: 'cancelled' }
  | { kind: 'stopped'; problems: GuideProblem[] }
  | { kind: 'failed'; error: string }
) & { sourceHash: string }

function sameSize(a: PixelDocument, b: PixelDocument): boolean {
  return a.width === b.width && a.height === b.height
}

async function calculate(input: Parameters<typeof calculateRigStage>[0], options: PoseCalculationOptions): Promise<PixelStageResult> {
  options.signal?.throwIfAborted()
  return withRigWorkFolder((dir) => calculateRigStage(input, dir, { ...options, resourceRoot: options.resourceRoot ?? process.cwd() }))
}

/** Only effect shapes come from the previous cut. Encode their PNG colours with the new palette. */
async function preparePriorParts(asset: AssetHandle, touch: PixelDocument, joints: PixelDocument, previous?: PixelDocument) {
  const unkeptFx: FxPaletteConflict[] = []
  const layer = previous && rigLayer(previous)
  if (!previous || !layer || !sameSize(touch, previous)) return { unkeptFx }
  const slots = new Set(rigLayer(joints)?.skeleton?.slots?.filter(({ fx }) => fx).map(({ id }) => id))
  const palette = new Set(touch.palette)
  const frame = previous.frames[0].id
  const placements = layer.frames[frame] ?? []
  const parts: RigPart[] = []
  for (const part of layer.parts) {
    if (part.role !== 'fx' || !slots.has(part.id)) continue
    const place = placements.find(({ partId }) => partId === part.id)
    const shape = layer.shapes.find(({ id }) => id === place?.shapeId)
    if (!shape) continue
    const image = decodePng(await asset.blobs.get(shape.image))
    const colors = new Set<string>()
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const color = pixelAt(image, x, y)
      if (color !== null && !palette.has(color)) colors.add(color)
    }
    if (colors.size) unkeptFx.push({ partId: part.id, colors: [...colors] })
    else parts.push(part)
  }
  const previousParts = (moves: RigCellMove[]): PixelDocument => ({
    ...previous, palette: touch.palette, layers: previous.layers.map((item) => item === layer ? { ...layer, parts, moves } : item)
  })
  return { previousParts, unkeptFx }
}

/** A new model starts new joints. Pass the returned document directly to the recut. */
export async function calculatePoseJoints({ asset, touch, model }: PoseSource, options: PoseCalculationOptions = {}): Promise<PixelStageResult> {
  if (!sameSize(touch, model)) throw new Error('모형과 손질 그림의 크기가 다릅니다')
  const result = await calculate({ ctx: { asset, id: JOINTS }, setup: touch, model: modelFit(model), joints: null, baseDocument: touch }, options)
  options.signal?.throwIfAborted()
  options.progress?.('관절 계산을 마쳤습니다', 1, 1)
  return result
}

/** A partial block request owns only the changed slots. Keep the other setup shapes and their placements together. */
function keepSetup(next: PixelDocument, before: PixelDocument, ids: string[]) {
  const layer = rigLayer(next)!
  const old = rigLayer(before)!
  const frame = next.frames[0].id
  const previous = old.frames[before.frames[0].id]
  const keep = new Set(ids.filter(id => previous.some(p => p.partId === id)))
  const parts = layer.parts.map(p => keep.has(p.id) ? old.parts.find(q => q.id === p.id)! : p)
  const placements = layer.frames[frame].map(p => keep.has(p.partId) ? previous.find(q => q.partId === p.partId)! : p)
  const shapes = [...layer.shapes.filter(s => !keep.has(s.partId)), ...old.shapes.filter(s => keep.has(s.partId))]
  return { ...next, layers: next.layers.map(l => l === layer ? {
    ...layer, parts, shapes, frames: { ...layer.frames, [frame]: placements }
  } : l) }
}

/** Prepares replacement parts without writing any stage state. Keep the raw baseline for future comparisons. */
export async function calculatePoseParts(
  { asset, touch, model, joints, prior, blockCut, keepSlots, guides, slotOrder, guideRecut }: PosePartsSource,
  options: PoseCalculationOptions = {},
  decision?: PoseRecutDecision
): Promise<PosePartsOutcome> {
  options.signal?.throwIfAborted()
  if (!sameSize(touch, joints) || (model && !sameSize(touch, model))) throw new Error('손질 그림과 모형 또는 관절 그림의 크기가 다릅니다')
  const sourceHash = hashJson([
    asset.meta.assetId, asset.meta.partRig ?? null,
    ...[touch, model, joints, prior?.baseline, prior?.document].map((doc) => doc ? documentHash(doc) : null),
    ...(blockCut ? [blockCut, keepSlots] : []),
    ...(guides ? [guides] : []),
    ...(guides || slotOrder ? [slotOrder ?? null] : []),
    ...(guideRecut ? ['guide-recut'] : [])
  ])
  // A conflict answer carries the first question's decision about hidden paint in its hash.
  const conflictHash = hashJson([sourceHash, 'conflict'])
  const discardHiddenHash = hashJson([sourceHash, 'conflict', 'discard-hidden'])
  const afterConflict = decision?.sourceHash === conflictHash || decision?.sourceHash === discardHiddenHash
  if (decision && decision.sourceHash !== sourceHash && !afterConflict) throw new Error('다시 자를 그림이 바뀌었습니다. 이전 편집을 다시 확인해 주세요')
  const discardHidden = decision?.sourceHash === discardHiddenHash || (decision?.kind === 'fresh' && !afterConflict)
  if (decision?.kind === 'cancel') return { kind: 'cancelled', sourceHash }

  try {
    const context = { blobs: asset.blobs }
    // Null means the old paint could not be compared. Keep then returns both documents for review.
    const compared = prior?.baseline && {
      ...prior.document, layers: prior.document.layers.map((layer) => layer.kind === 'rig-part'
        ? { ...layer, guides: rigLayer(prior.baseline!)?.guides } : layer)
    }
    const edits = prior ? (prior.baseline && compared && await comparePartEdits(prior.baseline, compared, context))?.hidden ?? null : []
    const hidden = edits?.filter(e => !keepSlots?.includes(e.partId)) ?? null
    options.signal?.throwIfAborted()
    if (!decision && (hidden === null || hidden.length)) return { kind: 'choice', sourceHash, hidden }

    const priorParts = await preparePriorParts(asset, touch, joints, prior?.document)
    const input = { ctx: { asset, id: PARTS }, setup: touch, model: model ? modelFit(model) : null, joints, baseDocument: joints, blockCut, guides, slotOrder }
    let result = await calculate({ ...input, previousParts: priorParts.previousParts?.([]) }, options)
    const baseline = keepSlots?.length && prior?.baseline ? keepSetup(result.document, prior.baseline, keepSlots) : result.document
    if (prior) {
      const { kept, unkeptMoves } = await keepBoundaryMoves(baseline, prior.baseline, rigLayer(prior.document)?.moves ?? [], context)
      if (kept.length) result = await calculate({ ...input, previousParts: priorParts.previousParts?.(kept) }, options)
      const { document, unkeptPoints } = keepPartPoints(result.document, prior.baseline, prior.document)
      let painted: { document: PixelDocument | null; unkept: HiddenPartEdit[] | null } = { document, unkept: [] }
      let partly = document
      if (!discardHidden && (decision?.kind === 'keep' || (afterConflict && decision?.kind === 'fresh'))) {
        const some = hidden && sameSize(prior.document, baseline) ? await keepSomeHiddenPartEdits(document, hidden, context) : { document: null, unkept: hidden }
        partly = some.document ?? document
        painted = decision.kind === 'fresh' ? { document: partly, unkept: [] }
          : some.document && !some.unkept?.length ? { document: some.document, unkept: [] } : { document: null, unkept: some.unkept }
      }
      options.signal?.throwIfAborted()
      const { unkeptFx } = priorParts
      const blockedMoves = unkeptMoves.length && (decision?.kind !== 'fresh' || (!!(guideRecut || guides) && !afterConflict))
      if (!painted.document || blockedMoves || (decision?.kind !== 'fresh' && (unkeptPoints.length || unkeptFx.length))) {
        return { kind: 'conflict', sourceHash: discardHidden ? discardHiddenHash : conflictHash,
          previous: prior.document, cut: painted.document ?? partly,
          unkept: painted.unkept, unkeptMoves, unkeptPoints, unkeptFx, discardHidden }
      }
      if (keepSlots?.length) painted.document = keepSetup(painted.document, prior.document, keepSlots)
      if (blockCut) {
        const old = rigLayer(prior.document)!
        const next = rigLayer(painted.document)!
        const used = new Set(old.frames[prior.document.frames[0].id].map(p => p.shapeId))
        const copies = old.shapes.filter(s => !used.has(s.id) && !keepSlots?.includes(s.partId))
        for (const copy of copies) {
          if (!next.parts.some(p => p.id === copy.partId) || next.shapes.some(s => s.id === copy.id)) {
            throw new Error('복제한 모양을 유지할 수 없습니다. 부위 목록에서 모양을 확인해 주세요.')
          }
        }
        if (copies.length) painted.document = { ...painted.document, layers: painted.document.layers.map(layer =>
          layer === next ? { ...next, shapes: [...next.shapes, ...copies] } : layer) }
      }
      if (painted.document !== result.document) result = await calculate({ ...input, check: true, baseDocument: painted.document }, options)
    }
    options.signal?.throwIfAborted()
    options.progress?.('부위 계산을 마쳤습니다', 1, 1)
    // Which limb is the near one is about the 기준 그림, not the cut: a new cut keeps the person's answer.
    const motionLimbSwaps = prior?.document.motionLimbSwaps
    if (motionLimbSwaps) result = { ...result, document: { ...result.document, motionLimbSwaps } }
    return { kind: 'ready', sourceHash, result, baseline }
  } catch (error) {
    options.signal?.throwIfAborted()
    if (error instanceof GuideCutStopped) return { kind: 'stopped', sourceHash, problems: error.problems }
    if (!guideRecut && !guides) throw error
    const message = error instanceof Error ? error.message : String(error)
    return { kind: 'failed', sourceHash, error: message.split(/\r?\n/).find((line) => line.trim())?.trim() || '부위 자르기에 실패했습니다.' }
  }
}
