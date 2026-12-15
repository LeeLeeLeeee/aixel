import { DEFAULT_EFFECT_SEED, layerPaint, materialLife, paintMaterial, pixelOpacity, type PaintPixel } from '../../../shared/effects/draw'
import type { EffectFile, EffectLayer, EffectPalettes } from '../../../shared/effects/types'
import type { ValueSampleCut, ValueTimeline, ValueTouch, ValueTouchBasis, ValueTouchCanvas, ValueTouchKey, ValueTouchPixel } from '../../../shared/effects/touches'
import { nearestPaletteColor } from '../../../shared/layered/color'
import { hashJson, sha256 } from '../../hash'
import { blankImage, encodePng, parseHex, type Rgba } from '../../png'

type SampleCut = ValueTimeline['cuts'][number]
const SAMPLE_MS = 80

export const sameTouch = (a: ValueTouchKey, b: ValueTouchKey) => a.layerId === b.layerId && a.cutId === b.cutId

function defaultCuts(life: number): ValueSampleCut[] {
  const step = Math.max(SAMPLE_MS, Math.ceil(life / 64))
  return Array.from({ length: 1 + Math.floor((life - 20) / step) }, (_, i) => ({ id: `sample-${i + 1}`, timeMs: i * step }))
}

// Use the same cycle as the game-workbench procedural bake.
const cycleMs = (layer: EffectLayer): number =>
  layer.style === 'orb' ? Math.min(layer.params.pulseMs, layer.params.lifeMs) : materialLife(layer)

export function valueTimeline(doc: EffectFile, layer: EffectLayer): ValueTimeline {
  const layerId = layer.id
  if (layer.hidden) return { layerId, cuts: [], problem: '보이는 층에서만 픽셀을 손질할 수 있습니다.' }
  if (layer.style === 'trail' || (layer.style === 'sparks' && layer.params.colorSource === 'target')) {
    return { layerId, cuts: [], problem: '게임에서 공격자의 이동이나 피격자의 색을 받아 그리는 층은 표본 그림으로 손질할 수 없습니다.' }
  }
  const life = cycleMs(layer)
  if (life < 20) return { layerId, cuts: [], problem: '값 층의 길이를 20ms 이상으로 늘려 주세요.' }
  const configured = doc.sampling?.find((sampling) => sampling.layerId === layerId)?.cuts
  const cuts = (configured ?? defaultCuts(life)).filter(({ timeMs }) => timeMs <= life - 20)
  return {
    layerId, cuts: cuts.map((cut, i) => ({ ...cut, durationMs: (cuts[i + 1]?.timeMs ?? life) - cut.timeMs }))
  }
}

export function paintValueCells(image: Rgba, x: number, y: number, w: number, h: number, color: string, alpha: number): void {
  const opacity = Number(pixelOpacity(alpha).toFixed(3))
  if (Math.round(opacity * 255) === 0) return
  const channels = parseHex(color)
  const { data, width, height } = image
  for (let row = Math.max(0, y); row < Math.min(y + h, height); row++) {
    for (let col = Math.max(0, x); col < Math.min(x + w, width); col++) {
      const index = (row * width + col) * 4
      const rest = data[index + 3] / 255 * (1 - opacity)
      const total = opacity + rest
      for (let channel = 0; channel < 3; channel++) {
        data[index + channel] = Math.round((channels[channel] * opacity + data[index + channel] * rest) / total)
      }
      data[index + 3] = Math.round(total * 255)
    }
  }
}

export function valueLayerSampler(doc: EffectFile, palettes: EffectPalettes, layer: EffectLayer, fixedCanvas?: ValueTouchCanvas) {
  const { cuts, problem } = valueTimeline(doc, { ...layer, hidden: undefined })
  if (problem) throw new Error(problem)
  const durationMs = cycleMs(layer)
  const loop = layer.style === 'orb' || layer.style === 'streak'
  const seed = doc.seed ?? DEFAULT_EFFECT_SEED
  const x0 = Math.round(layer.offsetX)
  const y0 = Math.round(layer.offsetY)
  const paint = (cut: SampleCut, out: PaintPixel) => {
    const { scale, color, alpha } = layerPaint(layer, cut.timeMs, durationMs, palettes)
    // Same scale ceiling as the value preview. Leave larger layers editable as values.
    if (!Number.isFinite(scale) || scale > 16) throw new Error('값 그림의 배율을 16배 이하로 낮춰 주세요.')
    if (scale <= 0 || alpha === 0) return
    paintMaterial(layer, cut.timeMs, { x: 0, y: 0 }, scale, seed, false, [], color, alpha, out)
  }
  const autoCanvas = (): ValueTouchCanvas => {
    // Rasterize in layer coordinates. The editor still places the canvas relative to the effect anchor.
    let left = 0, top = 0, right = 1, bottom = 1
    for (const cut of cuts) paint(cut, (x, y, w, h, _color, alpha) => {
      if (Math.round(pixelOpacity(alpha) * 255) === 0) return
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x + w)
      bottom = Math.max(bottom, y + h)
    })
    return { width: right - left, height: bottom - top, origin: { x: x0 + left, y: y0 + top } }
  }
  const canvas = fixedCanvas ?? doc.sampling?.find(({ layerId }) => layerId === layer.id)?.canvas ?? autoCanvas()
  const { width, height, origin } = canvas
  const anchor = { x: x0 - origin.x, y: y0 - origin.y }
  if (width > 1024 || height > 1024 || width * cuts.length > 16384 ||
    ![origin.x, origin.y].every((n) => Number.isSafeInteger(n) && n >= -2048 && n <= 1024)) {
    throw new Error('표본 시트는 한 컷 1024×1024px, 한 줄 너비 16384px, 기준점 -1024…2048px 범위에 맞춰 주세요.')
  }
  return {
    cuts, canvas, anchor, durationMs, loop,
    sample(cut: SampleCut) {
      const image = blankImage(width, height)
      paint(cut, (x, y, w, h, color, alpha) => paintValueCells(image, x + anchor.x, y + anchor.y, w, h, color, alpha))
      const basis: ValueTouchBasis = { ...canvas, fingerprint: hashJson([canvas, cut.id, cut.timeMs, sha256(image.data)]) }
      return { cut, image, basis }
    }
  }
}

export function attachedTouch(touch: ValueTouch, sample: { basis: ValueTouchBasis; cut: ValueSampleCut; image: Rgba }): boolean {
  const { width, height, origin, fingerprint } = sample.basis
  if (touch.timeMs !== sample.cut.timeMs || touch.basis.width !== width || touch.basis.height !== height ||
    touch.basis.origin.x !== origin.x || touch.basis.origin.y !== origin.y) return false
  // Older drafts fingerprinted the entire layer. Their stored baseline still identifies the original pixels.
  return touch.basis.fingerprint === fingerprint || touch.reference.hash === sha256(encodePng(sample.image))
}

export function sampleForTouch(doc: EffectFile, palettes: EffectPalettes, key: ValueTouchKey) {
  const layer = doc.layers.find(({ id }) => id === key.layerId)
  if (!layer) throw new Error('이 값 층이 없어졌습니다. 손질을 다른 컷에 붙이거나 버려 주세요.')
  if (layer.hidden) throw new Error('보이는 층에서만 픽셀을 손질할 수 있습니다.')
  const sampler = valueLayerSampler(doc, palettes, layer)
  const cut = sampler.cuts.find(({ id }) => id === key.cutId)
  if (!cut) throw new Error('이 표본 컷이 없어졌습니다. 손질을 다른 컷에 붙이거나 버려 주세요.')
  return sampler.sample(cut)
}

export function valueTouchStatuses(doc: EffectFile, palettes: EffectPalettes) {
  const samplers = new Map<string, ReturnType<typeof valueLayerSampler> | null>()
  return (doc.touches ?? []).map((touch) => {
    if (!samplers.has(touch.layerId)) {
      const layer = doc.layers.find(({ id }) => id === touch.layerId)
      try {
        samplers.set(touch.layerId, layer ? valueLayerSampler(doc, palettes, layer) : null)
      } catch {
        samplers.set(touch.layerId, null)
      }
    }
    const sampler = samplers.get(touch.layerId)
    const cut = sampler?.cuts.find(({ id }) => id === touch.cutId)
    const attached = sampler && cut && attachedTouch(touch, sampler.sample(cut))
    return { layerId: touch.layerId, cutId: touch.cutId, state: attached ? 'attached' as const : 'detached' as const }
  })
}

export function compositeValueTouch(image: Rgba, pixels: readonly ValueTouchPixel[]): Rgba {
  const composite = { ...image, data: image.data.slice() }
  for (const { x, y, color } of pixels) {
    const index = (y * image.width + x) * 4
    if (color === null) composite.data.fill(0, index, index + 4)
    else {
      composite.data.set(parseHex(color.slice(0, 7).toLowerCase()), index)
      composite.data[index + 3] = color.length === 9 ? Number.parseInt(color.slice(7), 16) : 255
    }
  }
  return composite
}

export function paintedRgb(color: ValueTouchPixel['color']): string | null {
  return color && color.slice(7) !== '00' ? color.slice(0, 7).toLowerCase() : null
}

export function valueTouchColors(pixels: readonly ValueTouchPixel[]): Map<string, number> {
  const colors = new Map<string, number>()
  for (const pixel of pixels) {
    const color = paintedRgb(pixel.color)
    if (color) colors.set(color, (colors.get(color) ?? 0) + 1)
  }
  return colors
}

export function outsideValueTouch(pixels: readonly ValueTouchPixel[], palette: readonly string[]) {
  if (!palette.length) return []
  const normalized = palette.map((color) => color.toLowerCase())
  const allowed = new Set(normalized)
  return [...valueTouchColors(pixels)].filter(([color]) => !allowed.has(color)).map(([color, count]) => ({
    color, count, suggested: nearestPaletteColor(color, normalized)
  }))
}
