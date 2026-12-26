/**
 * W231 이펙트 얹어 보기: 뒤와 앞에 고른 이펙트를 무대의 이펙트 하나로 묶습니다. 붙는 점은 발밑입니다. 보기에만 씁니다.
 * - 뒤에 고른 이펙트는 모두 캐릭터 뒤에, 앞에 고른 이펙트는 게임처럼(순서 0 미만인 층만 뒤) 그립니다.
 * - 저마다 고른 컷이 시작할 때 터지고, 반복하는 이펙트는 장면이 끝날 때까지 돕니다.
 */
import { DEFAULT_PREVIEW, effectDuration, type StageAttach, type StageEffect, type StageMotion } from '../../shared/effectStage'
import { placeScene } from './EffectStage'
import { cutStartMs } from './previewScene'
import { drawStageEffectAt } from './setSequence'

export type OverlaySide = 'behind' | 'front'
export const OVERLAY_ATTACHES = ['feet', 'attacker', 'contact'] as const satisfies readonly StageAttach[]

export interface OverlayPart {
  side: OverlaySide
  effect: StageEffect
  /** 1부터. */
  startCut: number
  attach: (typeof OVERLAY_ATTACHES)[number]
}

/** 붙는 자리(발밑에서 잰 그림 칸). 이펙트 무대와 같은 계산입니다. */
export function attachPoint(attach: OverlayPart['attach'], heightCells: number): { x: number; y: number } {
  const at = (where: StageAttach) => placeScene({ ...DEFAULT_PREVIEW, scale: 1, attach: where }, heightCells, null, 0).anchor
  const feet = at('feet')
  const point = at(attach)
  return { x: point.x - feet.x, y: point.y - feet.y }
}

export function overlayEffect(parts: readonly OverlayPart[], motion: StageMotion, motionLoop: boolean,
  images: ReadonlyMap<string, HTMLImageElement>): StageEffect | null {
  if (!parts.length) return null
  const cuts = motion.frames.map(({ durationMs }) => durationMs)
  const lap = Math.max(1, cuts.reduce((sum, ms) => sum + ms, 0))
  const placed = parts.map(({ side, effect, startCut, attach }) => {
    const point = attachPoint(attach, motion.heightCells)
    return { side, effect, start: cutStartMs(cuts, startCut), ms: Math.max(1, effectDuration(effect)), x: point.x - effect.anchor.x, y: point.y - effect.anchor.y }
  })
  const end = Math.max(lap, ...placed.map(({ start, ms }) => start + ms))
  const left = Math.floor(Math.min(...placed.map(({ x }) => x)))
  const top = Math.floor(Math.min(...placed.map(({ y }) => y)))
  return {
    kind: 'draw', loop: false, anchor: { x: -left, y: -top },
    width: Math.ceil(Math.max(...placed.map(({ x, effect }) => x + effect.width))) - left,
    height: Math.ceil(Math.max(...placed.map(({ y, effect }) => y + effect.height))) - top,
    // 반복 동작은 한 바퀴를 채우고 처음으로 돌아갑니다.
    durationMs: motionLoop ? Math.ceil(end / lap) * lap : end,
    draw: (ctx, tMs, pass) => {
      for (const { side, effect, start, ms, x, y } of placed) {
        const local = tMs - start
        if (local < 0 || (side === 'behind' && pass === 'front')) continue
        drawStageEffectAt(ctx, effect, effect.loop ? local % ms : local, x - left, y - top, images, side === 'behind' ? undefined : pass)
      }
    }
  }
}
