import { describe, expect, it } from 'vitest'
import { newEffectLayer, TEMPLATES } from '../../src/shared/effects/params'
import type { EffectFile } from '../../src/shared/effects/types'
import { valueEffectBounds, valueStageEffect } from '../../src/renderer/effects/valueStageEffect'
import { buildSetSequence } from '../../src/renderer/effects/setSequence'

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

  it('캐릭터 뒤 층(순서 0 미만)은 behind 차례에만, 나머지는 front 차례에만 칠함 (M34a)', () => {
    const tinted = (id: string, order: number, color: string) => {
      const layer = newEffectLayer(id, TEMPLATES.ring)
      return { ...layer, order, params: { ...layer.params, color } } as EffectFile['layers'][number]
    }
    const both: EffectFile = { ...ring, layers: [tinted('back', -1, '#112233'), tinted('front', 0, '#ffeeaa')] }
    const colours = (pass?: 'behind' | 'front', effect = valueStageEffect(both)): Set<string> => {
      const seen = new Set<string>()
      const ctx = { globalAlpha: 1, fillStyle: '', fillRect: () => seen.add(String(ctx.fillStyle)), save() {}, restore() {}, translate() {} } as unknown as CanvasRenderingContext2D
      if (effect.kind === 'draw') effect.draw(ctx, 100, pass)
      return seen
    }
    expect([...colours('behind')]).toEqual(['#112233'])
    expect([...colours('front')]).toEqual(['#ffeeaa'])
    expect(colours()).toEqual(new Set(['#112233', '#ffeeaa']))
    // 묶음 이어 보기도 단계 이펙트에 차례를 넘깁니다.
    const sequence = buildSetSequence([{ phase: 'cast', effect: { kind: 'values', file: both, palettes: {} } }] as never, { distance: 64, travelMs: 400 } as never, new Map())
    expect([...colours('behind', sequence.effect!)]).toEqual(['#112233'])
  })
})
