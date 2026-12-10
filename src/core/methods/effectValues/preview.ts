import { paintEffect, pixelOpacity, representativeEffectTime } from '../../../shared/effects/draw'
import type { EffectFile, EffectPalettes } from '../../../shared/effects/types'
import { blankImage, encodePng, parseHex } from '../../png'

const SIDE = 96

export function effectPreviewPng(doc: EffectFile, palettes: EffectPalettes = {}, time = representativeEffectTime(doc)): Buffer | null {
  const image = blankImage(SIDE, SIDE)
  const { data } = image
  let painted = false
  paintEffect(doc, time, { x: SIDE / 2, y: SIDE / 2 }, { palettes, maxLayerScale: 16 }, (x, y, w, h, color, alpha) => {
    const opacity = Number(pixelOpacity(alpha).toFixed(3))
    if (Math.round(opacity * 255) === 0) return
    const channels = parseHex(color)
    for (let row = Math.max(0, y); row < Math.min(y + h, SIDE); row++) {
      for (let col = Math.max(0, x); col < Math.min(x + w, SIDE); col++) {
        const index = (row * SIDE + col) * 4
        const rest = data[index + 3] / 255 * (1 - opacity)
        const total = opacity + rest
        for (let channel = 0; channel < 3; channel++) {
          data[index + channel] = Math.round((channels[channel] * opacity + data[index + channel] * rest) / total)
        }
        data[index + 3] = Math.round(total * 255)
        painted = true
      }
    }
  })
  return painted ? encodePng(image) : null
}
