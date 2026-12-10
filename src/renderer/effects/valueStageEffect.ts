/**
 * 값 이펙트(M33a `EffectFile`)를 무대의 「시각 t에 그리기」 이펙트로. 그리기는 M33a의 `paintEffect`를 그대로 씁니다.
 * 상자는 수명 동안 20ms마다 그려 보아 칠한 칸이 모두 들어가게 잡습니다(크기 알림도 이 상자로).
 */
import type { StageEffect } from '../../shared/effectStage'
import { effectLife, materialLife, paintEffect } from '../../shared/effects/draw'
import type { EffectFile, EffectPalettes } from '../../shared/effects/types'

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

export function valueStageEffect(effect: EffectFile, palettes: EffectPalettes = {}, loop = false): StageEffect {
  const box = valueEffectBounds(effect, palettes) ?? { left: -8, top: -8, right: 8, bottom: 8 }
  const left = Math.floor(box.left)
  const top = Math.floor(box.top)
  const origin = { x: -left, y: -top }
  return {
    kind: 'draw',
    width: Math.max(1, Math.ceil(box.right) - left),
    height: Math.max(1, Math.ceil(box.bottom) - top),
    anchor: origin,
    loop,
    durationMs: Math.max(1, effectLife(effect)),
    draw: (ctx, tMs, pass) => {
      const stageAlpha = ctx.globalAlpha
      paintEffect(effect, tMs, origin, { palettes, maxLayerScale: 16, pass }, (x, y, w, h, color, alpha) => {
        ctx.globalAlpha = stageAlpha * Math.max(0, Math.min(1, alpha))
        ctx.fillStyle = color
        ctx.fillRect(x, y, w, h)
      })
      ctx.globalAlpha = stageAlpha
    }
  }
}
