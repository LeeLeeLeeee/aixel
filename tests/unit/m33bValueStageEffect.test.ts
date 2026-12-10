import { describe, expect, it } from 'vitest'
import { newEffectLayer, TEMPLATES } from '../../src/shared/effects/params'
import type { EffectFile } from '../../src/shared/effects/types'
import { valueEffectBounds, valueStageEffect } from '../../src/renderer/effects/valueStageEffect'

const ring: EffectFile = { version: 2, id: 'e', name: '고리', description: '', layers: [newEffectLayer('l1', TEMPLATES.ring)] }

describe('M33b 값 이펙트를 무대로', () => {
  it('무대 투명도와 이펙트 투명도를 곱해서 그린다', () => {
    const stage = valueStageEffect(ring)
    const alphas: number[] = []
    const ctx = { globalAlpha: 0.3, fillStyle: '', fillRect: () => alphas.push(ctx.globalAlpha) } as unknown as CanvasRenderingContext2D
    if (stage.kind === 'draw') stage.draw(ctx, 100)
    expect(alphas.length).toBeGreaterThan(0)
    expect(Math.max(...alphas)).toBeLessThanOrEqual(0.3)
    expect(ctx.globalAlpha).toBe(0.3)
  })
  it('고리의 상자는 끝 반지름을 담고, 붙는 곳은 상자 안의 원점', () => {
    const box = valueEffectBounds(ring)!
    expect(box.right - box.left).toBeGreaterThanOrEqual(26)
    const stage = valueStageEffect(ring)
    expect(stage.kind).toBe('draw')
    expect(stage.anchor.x).toBeGreaterThan(0)
    expect(stage.anchor.x).toBeLessThan(stage.width)
    if (stage.kind === 'draw') expect(stage.durationMs).toBe(220)
  })

  it('draw는 무대 ctx에 칸을 칠함', () => {
    const stage = valueStageEffect(ring)
    const rects: number[][] = []
    const ctx = { globalAlpha: 1, fillStyle: '', fillRect: (...a: number[]) => rects.push(a) } as unknown as CanvasRenderingContext2D
    if (stage.kind === 'draw') stage.draw(ctx, 100)
    expect(rects.length).toBeGreaterThan(0)
    for (const [x, y] of rects) {
      expect(x).toBeGreaterThanOrEqual(0)
      expect(y).toBeGreaterThanOrEqual(0)
    }
  })
})
