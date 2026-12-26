import { posedModel } from '../../shared/mannequinModel'
import type { LimbDepthWarning, StageTarget, StageView } from '../../shared/stages'
import { rigDrawOrder } from '../methods/pixel/render'
import type { PixelDocument } from '../methods/pixel/document'
import { blankImage, decodePng, paste, type Rgba } from '../png'
import { documentHash, type InputRef } from '../stage'
import { isDirectionParts, PARTS, stageContext, type StageContext } from './character'
import { colorCounts, meanShade } from './limbShades'
import { characterModel } from './modelOffer'
import { limbDepthPairs, limbPairName } from './poseSheet'
import { graphLock, readDraft, store, versionRef, viewStage } from './state'

export async function referenceLimbWarnings(ctx: StageContext, doc: PixelDocument, inputs: InputRef[]): Promise<LimbDepthWarning[]> {
  if (!ctx.asset.meta.mannequin || (ctx.id !== PARTS && !isDirectionParts(ctx.id))) return []
  const rig = doc.layers.find((layer) => layer.kind === 'rig-part' && layer.visible)
  if (rig?.kind !== 'rig-part') return []
  const model = await characterModel(ctx.asset, { stageId: ctx.id, inputs }).catch(() => null)
  if (!model) return []
  const pairs = limbDepthPairs(model.fit, posedModel(model.fit))
  if (!pairs.length) return []
  const placements = rigDrawOrder(rig.parts.map(({ id }) => id), rig.frames[doc.frames[0].id] ?? [])
  const covered = blankImage(doc.width, doc.height)
  const samples = new Map<string, { order: number; raw: Rgba; count: number; shade: number }>()
  for (const [order, placement] of [...placements.entries()].reverse()) {
    const part = rig.parts.find(({ id }) => id === placement.partId)
    const shape = rig.shapes.find(({ id }) => id === placement.shapeId)
    if (!part || !shape) continue
    const raw = blankImage(doc.width, doc.height)
    paste(raw, decodePng(await ctx.asset.blobs.get(shape.image)), placement.x, placement.y, placement.swap)
    const image = { ...raw, data: raw.data.slice() }
    for (let i = 3; i < raw.data.length; i += 4) {
      if (covered.data[i]) image.data[i] = 0
      if (raw.data[i]) covered.data[i] = 255
    }
    if (!part.joint || samples.has(part.joint) || !pairs.some(({ near, far }) => part.joint === near || part.joint === far)) continue
    const colors = colorCounts(image)
    samples.set(part.joint, { order, raw, count: [...colors.values()].reduce((a, b) => a + b, 0), shade: meanShade(colors) })
  }
  const warnings: LimbDepthWarning[] = []
  const standing = posedModel(model.fit, {})
  for (const chain of new Set(pairs.map(({ chain }) => chain))) {
    const group = pairs.filter((pair) => pair.chain === chain)
    const applied = group.every(({ near, far }) => doc.motionLimbSwaps?.[near] === far)
    const overlapping = group.some(({ near }) => group.some(({ far }) => {
      const n = samples.get(near), f = samples.get(far)
      return n && f && n.raw.data.some((a, i) => i % 4 === 3 && a && f.raw.data[i])
    }))
    const reversed = group.some(({ near, far }) => {
      const n = samples.get(near), f = samples.get(far)
      if (!n || !f || n.count < 8 || f.count < 8) return false
      return (overlapping && f.order > n.order) || f.shade > n.shade + 7
    })
    if (applied || reversed) warnings.push({ chain, leg: group[0].leg, pair: limbPairName(standing, chain), applied, pairs: group.map(({ near, far }) => ({ near, far })) })
  }
  return warnings
}

export async function swapReferenceLimbs(target: StageTarget, request: { documentHash: string; chain: string }): Promise<StageView> {
  const ctx = await stageContext(target)
  await graphLock(ctx.asset, async () => {
    const stage = store(ctx)
    const draft = await readDraft(ctx)
    const latest = await stage.latestVersion()
    const doc = draft?.document ?? latest?.document
    const inputs = draft?.origin?.inputs ?? latest?.inputs ?? []
    if (!doc || draft?.origin?.pending || documentHash(doc) !== request.documentHash) throw new Error('부위가 바뀌었습니다. 다시 읽어 주세요.')
    const warning = (await referenceLimbWarnings(ctx, doc, inputs)).find(({ chain }) => chain === request.chain)
    if (!warning) throw new Error('바꿀 앞뒤 부위가 없습니다.')
    if (!draft && latest) await stage.createDraft(doc, 'human', { inputs, startedFrom: versionRef(ctx.asset, latest) })
    const swaps = { ...doc.motionLimbSwaps }
    for (const { near, far } of warning.pairs) {
      if (warning.applied) {
        delete swaps[near]
        delete swaps[far]
      } else {
        swaps[near] = far
        swaps[far] = near
      }
    }
    await stage.applyEdit({ author: 'human', baseHash: request.documentHash, reason: '동작의 앞뒤 부위 바꾸기',
      changes: [{ type: 'value', path: ['motionLimbSwaps'], before: doc.motionLimbSwaps ?? null, after: Object.keys(swaps).length ? swaps : null }] })
  })
  return viewStage(ctx)
}
