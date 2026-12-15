import type { EffectBetween, EffectCutMarks } from '../../shared/effectStage'
import type { RedoRequest } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import type { ValueChange } from '../edits'
import type { JsonValue } from '../json'
import type { Cel, PixelDocument, PixelLayer, FxLayer } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { documentHash } from '../stage'

export function effectCutMark(doc: PixelDocument, id: string): EffectCutMarks {
  const first = doc.frames[0].id === id
  return doc.effectCuts
    ? (Object.hasOwn(doc.effectCuts, id) ? doc.effectCuts[id] : { key: false, locked: false })
    : { key: first || doc.frames.at(-1)?.id === id, locked: first }
}

export function effectCutMarks(doc: PixelDocument) {
  return Object.fromEntries(doc.frames.map(({ id }) => [id, { ...effectCutMark(doc, id) }]))
}

export function hasPixels({ data }: { data: Uint8Array }): boolean {
  return data.some((value, i) => i % 4 === 3 && value !== 0)
}

type BetweenRedo = Extract<RedoRequest, { kind: 'cuts' }> & { between: EffectBetween }

export function betweenRedo(redo: RedoRequest | null): BetweenRedo | null {
  return redo?.kind === 'cuts' && redo.between ? { ...redo, between: redo.between } : null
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
  const protectedPart = (source: PixelDocument) => ({
    ...source,
    layers: source.layers.map((layer) => drawingLayer(layer)
      ? { ...layer, cels: Object.fromEntries(Object.entries(layer.cels).filter(([id]) => !redo.frameIds.includes(id))) }
      : layer)
  })
  if (documentHash(protectedPart(base)) !== documentHash(protectedPart(candidate))) {
    throw new Error('AI 후보가 요청 밖의 컷이나 시간, 레이어를 바꿨습니다.')
  }
  const palette = new Set(base.palette.map((color) => color.toLowerCase()))
  const images = await Promise.all(redo.frameIds.map((id) => renderFrame(candidate, asset, id, PREVIEW_KINDS, true)))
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
