import { EFFECT_MAX_CUTS, type EffectBetween, type EffectCutMarks } from '../../shared/effectStage'
import type { RedoRequest } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import type { ValueChange } from '../edits'
import { hashJson } from '../hash'
import type { JsonValue } from '../../shared/json'
import type { Cel, PixelDocument, PixelLayer, FxLayer } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { decodePng } from '../png'
import { documentHash } from '../stage'

export function effectCutMark(doc: PixelDocument, id: string): EffectCutMarks {
  const first = doc.frames[0].id === id
  return doc.effectCuts
    ? (Object.hasOwn(doc.effectCuts, id) ? doc.effectCuts[id] : { key: false, locked: false })
    : { key: first || doc.frames.at(-1)?.id === id, locked: first }
}

export function effectTimeLocked(doc: PixelDocument, id: string): boolean {
  return effectCutMark(doc, id).locked && !doc.effectCuts?.[id]?.pictureOnly
}

export function effectCutMarks(doc: PixelDocument) {
  return Object.fromEntries(doc.frames.map(({ id }) => [id, { ...effectCutMark(doc, id) }]))
}

/** Drawing results must carry over locked cuts and keep their drawings and positions. */
export function protectEffectCuts(draft: PixelDocument | undefined, candidate: PixelDocument):
  { document: PixelDocument; blockedWhy?: string } {
  if (!draft) return { document: candidate }
  const drawing = (doc: PixelDocument, id: string) => hashJson(doc.layers.flatMap((layer, index) => {
    if (layer.kind !== 'pixel' && layer.kind !== 'fx' || !layer.cels[id]) return []
    const { cels, orderOffset = 0, ...properties } = layer
    return [{ ...properties, slot: index + orderOffset, cel: cels[id] }]
  }))
  const frames = [...candidate.frames]
  const marks = effectCutMarks(candidate)
  const blocked: number[] = []
  let preserved = false
  for (const [index, frame] of draft.frames.entries()) {
    const mark = effectCutMark(draft, frame.id)
    if (!mark.locked) continue
    if (frames[index]?.id !== frame.id || draft.width !== candidate.width || draft.height !== candidate.height ||
        drawing(draft, frame.id) !== drawing(candidate, frame.id)) {
      blocked.push(index + 1)
      continue
    }
    // 전체 컷 시간 제안에서도 첫 그림은 잠가 두고 시간만 받습니다.
    frames[index] = draft.effectCuts?.[frame.id]?.pictureOnly ? { ...frame, durationMs: frames[index].durationMs } : frame
    marks[frame.id] = mark
    preserved = true
  }
  const document = preserved ? { ...candidate, frames, effectCuts: marks } : candidate
  return blocked.length ? {
    document,
    blockedWhy: `잠긴 컷 ${blocked.join(', ')}의 그림을 바꾸거나 컷을 지울 수 없습니다. 후보를 버리고 잠금을 푼 뒤 다시 요청해 주세요.`
  } : { document }
}

export function hasPixels({ data }: { data: Uint8Array }): boolean {
  return data.some((value, i) => i % 4 === 3 && value !== 0)
}

export async function effectCutHasDrawing(asset: AssetHandle, doc: PixelDocument, id: string): Promise<boolean> {
  for (const layer of doc.layers) {
    if (layer.kind !== 'pixel' && layer.kind !== 'fx') continue
    const cel = layer.cels[id]
    if (cel && hasPixels(decodePng(await asset.blobs.get(cel.image)))) return true
  }
  return false
}

type BetweenRedo = Extract<RedoRequest, { kind: 'cuts' }> & { between: EffectBetween }

export function betweenRedo(redo: RedoRequest | null): BetweenRedo | null {
  return redo?.kind === 'cuts' && redo.between ? { ...redo, between: redo.between } : null
}

export function effectCutRedo(redo: RedoRequest | null) {
  return redo?.kind === 'cuts' && (redo.between || redo.extendFrom !== undefined) ? redo : null
}

export function extendEffectCuts(doc: PixelDocument, frameIds: string[]): PixelDocument {
  const existing = new Set(doc.frames.map(({ id }) => id))
  if (!frameIds.length || new Set(frameIds).size !== frameIds.length ||
      frameIds.some((id) => typeof id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) || existing.has(id))) {
    throw new Error('추가할 컷 ID를 다시 확인해 주세요.')
  }
  const count = doc.frames.length + frameIds.length
  if (count > EFFECT_MAX_CUTS) throw new Error(`그림 이펙트는 ${EFFECT_MAX_CUTS}컷까지 만들 수 있습니다.`)
  const durationMs = Math.max(20, Math.min(60000, doc.frames.at(-1)!.durationMs))
  return {
    ...doc,
    frames: [...doc.frames, ...frameIds.map((id) => ({ id, durationMs }))],
    effectCuts: doc.effectCuts ?? effectCutMarks(doc),
    effectCutCount: count
  }
}

export function effectCutCountChanges(base: PixelDocument, next: PixelDocument): ValueChange[] {
  return [
    { type: 'value', path: ['frames'], before: base.frames.map(({ id, durationMs }) => ({ id, durationMs })),
      after: next.frames.map(({ id, durationMs }) => ({ id, durationMs })) },
    ...effectCutSettingsChanges(base, next)
  ]
}

export function effectCutSettingsChanges(base: PixelDocument, next: PixelDocument): ValueChange[] {
  const marks = (doc: PixelDocument) => doc.effectCuts ? Object.fromEntries(Object.entries(doc.effectCuts)
    .map(([id, mark]) => [id, { ...mark }])) : null
  return [
    { type: 'value', path: ['effectCuts'], before: marks(base), after: marks(next) },
    { type: 'value', path: ['effectCutCount'], before: base.effectCutCount ?? null, after: next.effectCutCount ?? null }
  ]
}

export async function assertEffectBetween(asset: AssetHandle, doc: PixelDocument, redo: BetweenRedo): Promise<void> {
  const { leftId, rightId } = redo.between
  const left = doc.frames.findIndex(({ id }) => id === leftId)
  const right = doc.frames.findIndex(({ id }) => id === rightId)
  if (left < 0 || right <= left + 1 || !effectCutMark(doc, leftId).key || !effectCutMark(doc, rightId).key ||
      doc.frames.slice(left + 1, right).some(({ id }) => effectCutMark(doc, id).key)) {
    throw new Error('사이에 컷이 있는 이웃 키컷 두 장을 골라 주세요.')
  }
  const allowed = doc.frames.slice(left + 1, right).filter(({ id }) => !effectCutMark(doc, id).locked)
  if (!redo.frameIds.length || new Set(redo.frameIds).size !== redo.frameIds.length ||
      redo.frameIds.some((id) => !allowed.some((frame) => frame.id === id))) {
    throw new Error('두 키컷 사이에서 잠기지 않은 컷을 골라 주세요.')
  }
  const ends = await Promise.all([leftId, rightId].map((id) => renderFrame(doc, asset, id, PREVIEW_KINDS, true)))
  if (ends.some((image) => !hasPixels(image))) throw new Error('앞뒤 키컷을 모두 칠한 뒤 사이 컷을 요청해 주세요.')
}

function drawingLayer(layer: PixelDocument['layers'][number]): layer is PixelLayer | FxLayer {
  return layer.visible && (layer.kind === 'pixel' || layer.kind === 'fx')
}

function celValues(cels: Record<string, Cel>): JsonValue {
  return Object.fromEntries(Object.entries(cels).map(([id, { x, y, z, image, dither }]) => [id, {
    x, y, z, image: { ...image }, ...(dither && { dither: dither.map(({ x, y }) => ({ x, y })) })
  }]))
}

export async function effectBetweenChanges(asset: AssetHandle, base: PixelDocument, candidate: PixelDocument, redo: BetweenRedo): Promise<ValueChange[]> {
  await assertEffectBetween(asset, base, redo)
  return effectCutChanges(asset, base, candidate, redo.frameIds)
}

export async function effectCutChanges(asset: AssetHandle, base: PixelDocument, candidate: PixelDocument, frameIds: string[]): Promise<ValueChange[]> {
  const protectedPart = (source: PixelDocument) => ({
    ...source,
    layers: source.layers.map((layer) => drawingLayer(layer)
      ? { ...layer, cels: Object.fromEntries(Object.entries(layer.cels).filter(([id]) => !frameIds.includes(id))) }
      : layer)
  })
  if (documentHash(protectedPart(base)) !== documentHash(protectedPart(candidate))) {
    throw new Error('AI 후보가 요청 밖의 컷이나 시간, 레이어를 바꿨습니다.')
  }
  const palette = new Set(base.palette.map((color) => color.toLowerCase()))
  const images = await Promise.all(frameIds.map((id) => renderFrame(candidate, asset, id, PREVIEW_KINDS, true)))
  for (const image of images) {
    if (!hasPixels(image)) throw new Error('AI 후보에 빈 컷이 있습니다.')
    const { data } = image
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue
      const color = '#' + [data[i], data[i + 1], data[i + 2]].map((value) => value.toString(16).padStart(2, '0')).join('')
      if (!palette.has(color)) throw new Error('AI 후보에 팔레트 밖의 색이 있습니다.')
    }
  }
  return base.layers.flatMap((layer, index): ValueChange[] => {
    const after = candidate.layers[index]
    if (!drawingLayer(layer) || !drawingLayer(after)) return []
    return [{ type: 'value', path: ['layers', index, 'cels'], before: celValues(layer.cels), after: celValues(after.cels) }]
  })
}
