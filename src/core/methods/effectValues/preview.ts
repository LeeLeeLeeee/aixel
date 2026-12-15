import { materialLife, paintEffect, representativeEffectTime } from '../../../shared/effects/draw'
import type { EffectFile, EffectLayer, EffectPalettes } from '../../../shared/effects/types'
import { blankImage, encodePng } from '../../png'
import { attachedTouch, compositeValueTouch, paintValueCells, valueLayerSampler } from './touches'

const SIDE = 96
const center = { x: SIDE / 2, y: SIDE / 2 }

function sampleAt(doc: EffectFile, palettes: EffectPalettes, layer: EffectLayer, time: number) {
  const touches = doc.touches?.filter(({ layerId }) => layerId === layer.id)
  if (!touches?.length) return null
  try {
    const sampler = valueLayerSampler(doc, palettes, layer)
    const attached = touches.filter((touch) => {
      const cut = sampler.cuts.find(({ id }) => id === touch.cutId)
      return cut && attachedTouch(touch, sampler.sample(cut))
    })
    if (!attached.length) return null
    const elapsed = time - layer.delayMs
    if (elapsed < 0 || elapsed >= materialLife(layer)) return { image: null, origin: sampler.canvas.origin }
    const age = sampler.loop ? elapsed % sampler.durationMs : elapsed
    const cut = sampler.cuts.find(({ timeMs, durationMs }) => age >= timeMs && age < timeMs + durationMs)
    if (!cut) return { image: null, origin: sampler.canvas.origin }
    const { image } = sampler.sample(cut)
    const touch = attached.find(({ cutId }) => cutId === cut.id)
    return { image: touch ? compositeValueTouch(image, touch.pixels) : image, origin: sampler.canvas.origin }
  } catch {
    return null
  }
}

export function effectPreviewPng(doc: EffectFile, palettes: EffectPalettes = {}, time = representativeEffectTime(doc)): Buffer | null {
  const image = blankImage(SIDE, SIDE)
  const paint = (x: number, y: number, w: number, h: number, color: string, alpha: number) => paintValueCells(image, x, y, w, h, color, alpha)
  for (const layer of [...doc.layers].sort((a, b) => a.order - b.order)) {
    const sample = sampleAt(doc, palettes, layer, time)
    if (!sample) {
      paintEffect({ ...doc, layers: [layer] }, time, center, { palettes, maxLayerScale: 16 }, paint)
      continue
    }
    const { image: frame, origin } = sample
    if (!frame) continue
    // Each frame already has the value layer's opacity, position and size applied.
    for (let y = Math.max(0, -center.y - origin.y); y < Math.min(frame.height, SIDE - center.y - origin.y); y++) {
      for (let x = Math.max(0, -center.x - origin.x); x < Math.min(frame.width, SIDE - center.x - origin.x); x++) {
        const from = (y * frame.width + x) * 4
        const to = ((center.y + origin.y + y) * SIDE + center.x + origin.x + x) * 4
        const alpha = frame.data[from + 3] / 255
        if (!alpha) continue
        const rest = image.data[to + 3] / 255 * (1 - alpha)
        const total = alpha + rest
        for (let channel = 0; channel < 3; channel++) {
          image.data[to + channel] = Math.round((frame.data[from + channel] * alpha + image.data[to + channel] * rest) / total)
        }
        image.data[to + 3] = Math.round(total * 255)
      }
    }
  }
  return image.data.some((value, i) => i % 4 === 3 && value > 0) ? encodePng(image) : null
}
