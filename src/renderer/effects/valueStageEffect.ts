/**
 * 값 이펙트(M33a `EffectFile`)를 무대의 「시각 t에 그리기」 이펙트로. 그리기는 M33a의 `paintEffect`를 그대로 씁니다.
 * 상자는 수명 동안 20ms마다 그려 보아 칠한 칸이 모두 들어가게 잡습니다(크기 알림도 이 상자로).
 */
import type { StageEffect } from '../../shared/effectStage'
import { effectLife, materialLife, paintEffect } from '../../shared/effects/draw'
import type { EffectFile, EffectPalettes } from '../../shared/effects/types'
import type { ValueTouchPreview } from '../../shared/effects/editor'
import { lastsLife } from '../../shared/layered/sample'
import { cutAt } from './previewScene'

/** 칠한 칸의 상자(원점 기준). 아무것도 안 칠하면 null. */
export function valueEffectBounds(effect: EffectFile, palettes: EffectPalettes = {}): { left: number; top: number; right: number; bottom: number } | null {
  let box: { left: number; top: number; right: number; bottom: number } | null = null
  const collect: Parameters<typeof paintEffect>[4] = (x, y, w, h, _color, alpha) => {
    if (alpha <= 0) return
    box = box
      ? { left: Math.min(box.left, x), top: Math.min(box.top, y), right: Math.max(box.right, x + w), bottom: Math.max(box.bottom, y + h) }
      : { left: x, top: y, right: x + w, bottom: y + h }
  }
  for (const layer of effect.layers) {
    if (layer.hidden) continue
    const row = { ...effect, layers: [{ ...layer, delayMs: 0 }] }
    for (let t = 0, life = materialLife(layer); t < life; t += 20) {
      paintEffect(row, t, { x: 0, y: 0 }, { palettes, maxLayerScale: 16 }, collect)
    }
  }
  return box
}

export type ValueTouchPicture = Omit<ValueTouchPreview, 'picture'> & { image: HTMLImageElement }

export function valueStageEffect(effect: EffectFile, palettes: EffectPalettes = {}, loop = false,
  pictures: readonly ValueTouchPicture[] = [], castMs = 1000): StageEffect {
  const baked = new Map(pictures.map(({ layerId, layer, image }) => {
    const { sheet, offsetX, offsetY, delayMs, lasts } = layer
    const cycle = sheet.durations.reduce((sum, duration) => sum + duration, 0)
    const duration = lastsLife(lasts, cycle, castMs - delayMs)
    return [layerId, { sheet, image, duration, x: offsetX - sheet.anchor.x, y: offsetY - sheet.anchor.y }]
  }))
  const procedural = baked.size ? { ...effect, layers: effect.layers.filter(({ id }) => !baked.has(id)) } : effect
  let box = valueEffectBounds(procedural, palettes)
  let durationMs = effectLife(procedural)
  for (const layer of effect.layers) {
    const picture = baked.get(layer.id)
    if (!picture || layer.hidden) continue
    const { x, y, sheet, duration } = picture
    const right = x + sheet.frameWidth
    const bottom = y + sheet.frameHeight
    box = box
      ? { left: Math.min(box.left, x), top: Math.min(box.top, y), right: Math.max(box.right, right), bottom: Math.max(box.bottom, bottom) }
      : { left: x, top: y, right, bottom }
    durationMs = Math.max(durationMs, layer.delayMs + duration)
  }
  box ??= { left: -8, top: -8, right: 8, bottom: 8 }
  const ordered = [...effect.layers].sort((a, b) => a.order - b.order)
  const left = Math.floor(box.left)
  const top = Math.floor(box.top)
  const origin = { x: -left, y: -top }
  return {
    kind: 'draw',
    width: Math.max(1, Math.ceil(box.right) - left),
    height: Math.max(1, Math.ceil(box.bottom) - top),
    anchor: origin,
    loop,
    durationMs: Math.max(1, durationMs),
    draw: (ctx, tMs, pass) => {
      const stageAlpha = ctx.globalAlpha
      const paint: Parameters<typeof paintEffect>[4] = (x, y, w, h, color, alpha) => {
        ctx.globalAlpha = stageAlpha * Math.max(0, Math.min(1, alpha))
        ctx.fillStyle = color
        ctx.fillRect(x, y, w, h)
      }
      const options = { palettes, maxLayerScale: 16, pass }
      if (!baked.size) paintEffect(effect, tMs, origin, options, paint)
      else for (const layer of ordered) {
        const picture = baked.get(layer.id)
        if (!picture) {
          paintEffect({ ...effect, layers: [layer] }, tMs, origin, options, paint)
          continue
        }
        if (layer.hidden || (pass === 'behind' && layer.order >= 0) || (pass === 'front' && layer.order < 0)) continue
        const elapsed = tMs - layer.delayMs
        if (elapsed >= picture.duration) continue
        const { sheet, image, x, y } = picture
        const frame = cutAt(sheet.durations, elapsed, sheet.loop ? 'loop' : 'once')
        if (frame === null) continue
        ctx.globalAlpha = stageAlpha
        const { frameWidth: width, frameHeight: height } = sheet
        ctx.drawImage(image, frame * width, 0, width, height, origin.x + x, origin.y + y, width, height)
      }
      ctx.globalAlpha = stageAlpha
    }
  }
}
