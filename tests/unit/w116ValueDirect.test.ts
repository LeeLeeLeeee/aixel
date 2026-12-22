import { describe, expect, it } from 'vitest'
import { newEffectLayer, TEMPLATES } from '../../src/shared/effects/params'
import type { EffectLayer } from '../../src/shared/effects/types'
import { valueHandles } from '../../src/renderer/workspace/effects/valueHandleModel'
import { CHARACTER_ROW, reorderValueLayers, setLife, timeMarks, timeScale, valueInterval, valueRowOrder } from '../../src/renderer/workspace/effects/valueTime'

const make = (style: keyof typeof TEMPLATES, patch: Partial<EffectLayer> = {}): EffectLayer =>
  ({ ...newEffectLayer(style, TEMPLATES[style]), ...patch } as EffectLayer)
const styles = Object.keys(TEMPLATES) as (keyof typeof TEMPLATES)[]

describe('W116 값 이펙트 직접 조작', () => {
  it('끌지 않은 손잡이는 저장할 값을 바꾸지 않는다', () => {
    for (const style of styles) {
      const layer = make(style)
      for (const handle of valueHandles(layer, 2)) {
        // 돌리는 손잡이는 삼각 함수의 끝자리만 다를 수 있어 반올림한 값으로 본다.
        expect(JSON.stringify(handle.project(0, 0, false)), `${style} ${handle.key}`).toBe(JSON.stringify(layer))
      }
    }
  })

  it('화살표 키는 손잡이가 가는 쪽으로 값을 바꾼다', () => {
    const ways = [['sparks', 'gravity', 0, 1], ['sparks', 'size', -1, 0], ['dust', 'spread', 1, 0], ['dust', 'rise', 0, -1], ['ring', 'squash', 0, 1],
      ['lines', 'inner', 0, -1], ['streak', 'length', -1, 0], ['ring', 'endRadius', 1, 0], ['ring', 'startRadius', -1, 0]] as const
    for (const [style, key, dx, dy] of ways) {
      const layer = make(style)
      const handle = valueHandles(layer, 2).find((item) => item.key === key)!
      const value = (next: EffectLayer): number => Number(Object.entries(next.params).find(([name]) => name === key)?.[1])
      expect(value(handle.nudge(dx, dy, false)), `${style} ${key}`).toBeGreaterThan(value(layer))
      expect(value(handle.project(dx * 40, dy * 40, false)), `${style} ${key} 끌기`).toBeGreaterThan(value(layer))
    }
  })

  it('줄 차례는 위가 앞이고, 다시 저장해도 같은 순서다', () => {
    const layers = [make('trail', { order: -2 }), make('dust', { order: -1 }), make('ring', { order: 2 }), make('slash', { order: 3 })]
    const rows = valueRowOrder(layers)
    expect(rows).toEqual(['slash', 'ring', CHARACTER_ROW, 'dust', 'trail'])
    expect(reorderValueLayers(layers, rows).map(({ id, order }) => [id, order < 0])).toEqual([['trail', true], ['dust', true], ['ring', false], ['slash', false]])
    const moved = reorderValueLayers(layers, ['ring', CHARACTER_ROW, 'slash', 'dust', 'trail'])
    expect(valueRowOrder(moved)).toEqual(['ring', CHARACTER_ROW, 'slash', 'dust', 'trail'])
  })

  it('막대는 다른 레이어의 끝에 붙고, 화살표 10ms로는 붙은 자리에서 빠져나온다', () => {
    const ring = make('ring', { delayMs: 200 })
    const other = make('slash', { delayMs: 123 })
    const project = valueInterval(ring, [ring, other], 1).edit!.project!
    expect(project('move', -80)).toEqual({ startMs: 123, durationMs: 220 })
    const stuck = make('ring', { delayMs: 123 })
    expect(valueInterval(stuck, [stuck, other], 0.25).edit!.project!('move', 10).startMs).toBe(133)
    expect(project('move', -500).startMs).toBe(0)
  })

  it('수명과 막대 안의 점은 숫자칸의 범위를 지킨다', () => {
    expect(setLife(make('ring'), 5).params.lifeMs).toBe(40)
    expect(setLife(make('ring'), 99999).params.lifeMs).toBe(2000)
    const [sweep] = timeMarks(make('slash'))
    expect(sweep.set(9999).params).toMatchObject({ sweep: 100 })
    const stroke: EffectLayer = { ...newEffectLayer('stroke', { style: 'stroke', path: { pathId: 'path-a', revision: 1 },
      trace: { kind: 'shape', closed: false, points: [{ x: 0, y: 0 }, { x: 9, y: 0 }] }, params: { color: '#ffffff', width: 2, tailMs: 100, drawMs: 300, lifeMs: 460 } }) }
    const draw = timeMarks(stroke).find(({ key }) => key === 'drawMs')!
    expect(draw.set(400).params).toMatchObject({ drawMs: 400, lifeMs: 560 })
    expect(setLife(stroke, 100).params.lifeMs).toBe(300)
  })

  it('시간 눈금은 전체가 들어오게 잡고 컷 단추의 너비를 남긴다', () => {
    expect(timeScale(220).pxPerMs).toBe(3)
    expect(timeScale(1600).pxPerMs).toBe(0.5)
    expect(timeScale(6000, 94).pxPerMs).toBeGreaterThanOrEqual(34 / 94)
  })
})
