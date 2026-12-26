import { describe, expect, it } from 'vitest'
import { attachPoint, overlayEffect, type OverlayPart } from '../../src/renderer/effects/overlayEffect'
import type { StageEffect, StageMotion, StagePass } from '../../src/shared/effectStage'

const motion: StageMotion = {
  width: 32, height: 40, foot: { x: 16, y: 40 }, heightCells: 40,
  frames: [100, 200, 100].map((durationMs) => ({ image: '', durationMs }))
}
const calls: [string, number, StagePass | undefined][] = []
const dot = (name: string, durationMs: number, loop = false): StageEffect => ({
  kind: 'draw', width: 10, height: 10, anchor: { x: 5, y: 5 }, loop, durationMs, draw: (_ctx, t, pass) => { calls.push([name, t, pass]) }
})
const ctx = { save: () => undefined, restore: () => undefined, translate: () => undefined } as unknown as CanvasRenderingContext2D
const drawn = (effect: StageEffect, t: number, pass: StagePass) => {
  calls.length = 0
  if (effect.kind === 'draw') effect.draw(ctx, t, pass)
  return [...calls]
}
const part = (side: OverlayPart['side'], effect: StageEffect, change: Partial<OverlayPart> = {}): OverlayPart => ({ side, effect, startCut: 1, attach: 'feet', ...change })

describe('W231 이펙트 얹어 보기', () => {
  it('뒤 이펙트는 모든 층이 뒤에서만, 앞 이펙트는 저마다의 앞뒤로 나온다', () => {
    const effect = overlayEffect([part('front', dot('앞', 300)), part('behind', dot('뒤', 300))], motion, false, new Map())!
    expect(drawn(effect, 50, 'behind')).toEqual([['앞', 50, 'behind'], ['뒤', 50, undefined]])
    expect(drawn(effect, 50, 'front')).toEqual([['앞', 50, 'front']])
  })

  it('저마다 고른 컷에서 터지고, 반복하는 이펙트는 이어 돈다', () => {
    const effect = overlayEffect([part('front', dot('앞', 50), { startCut: 3 }), part('behind', dot('뒤', 120, true), { startCut: 2 })], motion, false, new Map())!
    expect(drawn(effect, 90, 'behind')).toEqual([])
    expect(drawn(effect, 320, 'front')).toEqual([['앞', 20, 'front']])
    expect(drawn(effect, 320, 'behind')).toEqual([['앞', 20, 'behind'], ['뒤', 100, undefined]])
    expect(drawn(effect, 360, 'front')).toEqual([])
  })

  it('장면은 가장 늦게 끝나는 것까지이고, 반복 동작은 한 바퀴를 채운다', () => {
    const length = (loop: boolean) => {
      const effect = overlayEffect([part('front', dot('앞', 350), { startCut: 2 })], motion, loop, new Map())
      return effect?.kind === 'draw' ? effect.durationMs : null
    }
    expect(length(false)).toBe(450)
    expect(length(true)).toBe(800)
    expect(overlayEffect([], motion, false, new Map())).toBeNull()
  })

  it('붙는 자리는 발밑에서 재고, 상자는 두 이펙트를 모두 담는다', () => {
    expect(attachPoint('feet', 40)).toEqual({ x: 0, y: 0 })
    expect(attachPoint('attacker', 40)).toEqual({ x: 0, y: -20 })
    expect(attachPoint('contact', 40)).toEqual({ x: 18, y: -22 })
    const effect = overlayEffect([part('front', dot('앞', 50), { attach: 'contact' }), part('behind', dot('뒤', 50))], motion, false, new Map())!
    expect([effect.width, effect.height, effect.anchor]).toEqual([28, 32, { x: 5, y: 27 }])
  })
})
