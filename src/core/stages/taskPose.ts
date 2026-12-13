import type { AssetHandle } from '../asset'
import { hashJson } from '../hash'
import type { PixelDocument } from '../methods/pixel/document'
import { documentHash } from '../stage'
import { JOINTS, PARTS } from './character'
import { comparePartEdits, keepHiddenPartEdits, type HiddenPartEdit } from './partEdits'
import { calculateRigStage, modelFit, withRigWorkFolder, type RigCalculationOptions } from './rigStages'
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
  prior?: {
    /** The cut before covered paint was applied. Pass null if no baseline could be recovered. */
    baseline: PixelDocument | null
    document: PixelDocument
  }
}

export interface PoseRecutDecision {
  kind: 'keep' | 'fresh' | 'cancel'
  sourceHash: string
}

type PosePartsOutcome = (
  | { kind: 'ready'; result: PixelStageResult; baseline: PixelDocument }
  | { kind: 'choice'; hidden: HiddenPartEdit[] | null }
  | { kind: 'conflict'; previous: PixelDocument; cut: PixelDocument; unkept: HiddenPartEdit[] | null }
  | { kind: 'cancelled' }
) & { sourceHash: string }

function sameSize(a: PixelDocument, b: PixelDocument): boolean {
  return a.width === b.width && a.height === b.height
}

async function calculate(input: Parameters<typeof calculateRigStage>[0], options: PoseCalculationOptions): Promise<PixelStageResult> {
  options.signal?.throwIfAborted()
  return withRigWorkFolder((dir) => calculateRigStage(input, dir, { ...options, resourceRoot: options.resourceRoot ?? process.cwd() }))
}

/** A new model starts new joints. Pass the returned document directly to the recut. */
export async function calculatePoseJoints({ asset, touch, model }: PoseSource, options: PoseCalculationOptions = {}): Promise<PixelStageResult> {
  if (!sameSize(touch, model)) throw new Error('모형과 손질 그림의 크기가 다릅니다')
  const result = await calculate({ ctx: { asset, id: JOINTS }, setup: touch, model: modelFit(model), joints: null, baseDocument: touch }, options)
  options.signal?.throwIfAborted()
  options.progress?.('관절 계산을 마쳤습니다', 1, 1)
  return result
}

/** Prepares replacement parts without writing any stage state. Keep the raw baseline for future comparisons. */
export async function calculatePoseParts(
  { asset, touch, model, joints, prior }: PosePartsSource,
  options: PoseCalculationOptions = {},
  decision?: PoseRecutDecision
): Promise<PosePartsOutcome> {
  options.signal?.throwIfAborted()
  if (!sameSize(touch, joints) || (model && !sameSize(touch, model))) throw new Error('손질 그림과 모형 또는 관절 그림의 크기가 다릅니다')
  const sourceHash = hashJson([
    asset.meta.assetId, asset.meta.partRig ?? null,
    ...[touch, model, joints, prior?.baseline, prior?.document].map((doc) => doc ? documentHash(doc) : null)
  ])
  if (decision && decision.sourceHash !== sourceHash) throw new Error('다시 자를 그림이 바뀌었습니다. 가려진 칸을 다시 확인해 주세요')
  if (decision?.kind === 'cancel') return { kind: 'cancelled', sourceHash }

  const context = { blobs: asset.blobs }
  // Null means the old paint could not be compared. Keep then returns both documents for review.
  const hidden = prior ? (prior.baseline && await comparePartEdits(prior.baseline, prior.document, context))?.hidden ?? null : []
  options.signal?.throwIfAborted()
  if (!decision && (hidden === null || hidden.length)) return { kind: 'choice', sourceHash, hidden }

  const input = {
    ctx: { asset, id: PARTS }, setup: touch, model: model ? modelFit(model) : null, joints, baseDocument: joints,
    previousParts: prior && sameSize(touch, prior.document) ? prior.document : undefined
  }
  let result = await calculate(input, options)
  const baseline = result.document
  options.signal?.throwIfAborted()
  if (prior && decision?.kind === 'keep') {
    const kept = hidden && sameSize(prior.document, baseline) ? await keepHiddenPartEdits(baseline, hidden, context) : { document: null, unkept: hidden }
    options.signal?.throwIfAborted()
    if (!kept.document) return { kind: 'conflict', sourceHash, previous: prior.document, cut: baseline, unkept: kept.unkept }
    if (kept.document !== baseline) result = await calculate({ ...input, check: true, baseDocument: kept.document }, options)
  }
  options.signal?.throwIfAborted()
  options.progress?.('부위 계산을 마쳤습니다', 1, 1)
  return { kind: 'ready', sourceHash, result, baseline }
}
