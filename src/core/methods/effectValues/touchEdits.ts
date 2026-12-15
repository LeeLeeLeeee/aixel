import type { ValueTouchAction } from '../../../shared/effects/editor'
import type { ValueTouchKey, ValueTouchPixel, ValueTouchSample } from '../../../shared/effects/touches'
import type { EffectFile, EffectPalettes } from '../../../shared/effects/types'
import type { BlobStore } from '../../blobs'
import { encodePng, pixelAt } from '../../png'
import { pngUrl } from '../../stages/pictures'
import { parseValueEffectDocument, parseValueSampling } from './touchDocument'
import { attachedTouch, compositeValueTouch, outsideValueSample, sameTouch, sampleForTouch } from './touches'

export function readValueTouchSample(doc: EffectFile, palettes: EffectPalettes, key: ValueTouchKey, checkColors: readonly string[]): ValueTouchSample {
  const sample = sampleForTouch(doc, palettes, key)
  const touch = doc.touches?.find((touch) => sameTouch(touch, key))
  const composite = touch && attachedTouch(touch, sample) ? compositeValueTouch(sample.image, touch.pixels) : sample.image
  return {
    basis: sample.basis, cut: sample.cut,
    baseline: pngUrl(encodePng(sample.image)), composite: pngUrl(encodePng(composite)), outside: outsideValueSample(composite, checkColors)
  }
}

export async function readValueTouchReference(doc: EffectFile, blobs: BlobStore, key: ValueTouchKey): Promise<string> {
  const touch = doc.touches?.find((touch) => sameTouch(touch, key))
  if (!touch) throw new Error('이 컷에 보관한 손질이 없습니다.')
  return pngUrl(await blobs.get(touch.reference))
}

function mapPixels(sample: ReturnType<typeof sampleForTouch>, existing: ValueTouchPixel[], source: string, color: string): ValueTouchPixel[] {
  const composite = compositeValueTouch(sample.image, existing)
  const { width, height } = composite
  const pixels = new Map(existing.map((pixel) => [pixel.y * width + pixel.x, pixel]))
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = pixelAt(composite, x, y)
      if (value?.slice(0, 7) === source) pixels.set(y * width + x, { x, y, color: color + value.slice(7) })
    }
  }
  return [...pixels.values()]
}

export async function editValueTouch(doc: EffectFile, palettes: EffectPalettes, blobs: BlobStore, action: ValueTouchAction,
  checkColors: readonly string[] = palettes.game ?? []): Promise<EffectFile> {
  if (action.type === 'set-sampling') {
    const { layerId } = action
    if (!doc.layers.some(({ id }) => id === layerId)) throw new Error('표본을 바꿀 값 층을 다시 골라 주세요.')
    const sampling = (doc.sampling ?? []).filter((sampling) => sampling.layerId !== layerId)
    if (action.sampling !== null) sampling.push(parseValueSampling({ ...action.sampling, layerId }))
    return parseValueEffectDocument({ ...doc, sampling })
  }
  const { key } = action
  const touches = doc.touches ?? []
  const existing = touches.find((touch) => sameTouch(touch, key))
  if (action.type === 'discard-touch') return parseValueEffectDocument({ ...doc, touches: touches.filter((touch) => touch !== existing) })
  const sample = sampleForTouch(doc, palettes, key)
  if (sample.basis.fingerprint !== action.fingerprint) throw new Error('표본 그림이 바뀌었습니다. 컷을 다시 열어 주세요.')
  const from = action.type === 'reattach-touch' ? touches.find((touch) => sameTouch(touch, action.from)) : existing
  if (action.type === 'reattach-touch') {
    if (!from) throw new Error('보관한 손질을 다시 골라 주세요.')
    if (existing && existing !== from) throw new Error('이미 손질이 있는 컷입니다. 다른 컷을 골라 주세요.')
  } else if (existing && !attachedTouch(existing, sample)) {
    throw new Error('이 컷의 전에 손질한 그림을 다시 붙이거나 버려 주세요.')
  }
  let pixels: ValueTouchPixel[]
  if (action.type === 'map-touch-color') {
    const palette = checkColors.map((color) => color.toLowerCase())
    if (palette.includes(action.from) || !palette.includes(action.to) || !/^#[0-9a-f]{6}$/.test(action.from)) {
      throw new Error('팔레트 밖 색과 바꿀 팔레트 색을 골라 주세요.')
    }
    pixels = mapPixels(sample, existing?.pixels ?? [], action.from, action.to)
  } else {
    if (!Array.isArray(action.pixels) || (action.type === 'reattach-touch' && !action.pixels.length)) {
      throw new Error('붙일 픽셀을 기준 그림 안에서 골라 주세요.')
    }
    pixels = action.pixels
  }
  const next = touches.filter((touch) => touch !== from)
  if (pixels.length) {
    const { hash } = await blobs.put(encodePng(sample.image), 'png')
    next.push({ layerId: key.layerId, cutId: key.cutId, basis: sample.basis, timeMs: sample.cut.timeMs,
      reference: { hash, ext: 'png' }, pixels })
  }
  return parseValueEffectDocument({ ...doc, touches: next })
}
