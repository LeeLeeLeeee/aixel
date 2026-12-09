import { describe, expect, it } from 'vitest'
import { fitLayerDrag, fitLayerSpacing, layerBounds, LAYER_RISE } from '../../src/renderer/editor/rigLayersLayout'

describe('펼친 부위 층의 자리', () => {
  it('폭을 줄이고 높이는 유지하며 좌우 반전을 경계에 반영한다', () => {
    const cells = ['#fff', null, null, null, null, '#fff', null, null]
    expect(layerBounds(cells, 4, 10, false)).toEqual({ left: 7, right: 20, top: 0, bottom: 20 })
    expect(layerBounds(cells, 4, 10, true)).toEqual({ left: 20, right: 33, top: 0, bottom: 20 })
    expect(layerBounds([null, null], 2, 10, false)).toBeNull()
  })

  it('좌우 간격을 그림 폭에 맞추고 뒤에서 앞으로 올라가는 비율을 지킨다', () => {
    const box = { left: 25, right: 75, top: 20, bottom: 80 }
    const layout = fitLayerSpacing([box, box, box], 100, 100, 100)
    expect(layout).toEqual({ gap: 25, rise: 0.25, x: 0, y: 0 })
    expect(box.left - layout.gap + layout.x).toBe(0)
    expect(box.right + layout.gap + layout.x).toBe(100)
    expect(box.top - layout.gap * LAYER_RISE + layout.y).toBeGreaterThanOrEqual(0)
    expect(box.bottom + layout.gap * LAYER_RISE + layout.y).toBeLessThanOrEqual(100)
  })

  it('모든 층을 함께 옮겨 잘림을 막고, 세로 공간이 부족하면 기울기를 줄인다', () => {
    const shifted = fitLayerSpacing([
      { left: 1, right: 15, top: 50, bottom: 90 },
      { left: 2, right: 18, top: 10, bottom: 40 }
    ], 100, 100, 30)
    expect(shifted).toEqual({ gap: 30, rise: 0.25, x: 14, y: 0 })
    const tall = { left: 20, right: 80, top: 0, bottom: 100 }
    expect(fitLayerSpacing([tall, tall], 100, 100, 20)).toEqual({ gap: 20, rise: 0, x: 0, y: 0 })
    expect(fitLayerSpacing([null], 100, 100, 20)).toEqual({ gap: 20, rise: 0.25, x: 0, y: 0 })
  })

  it('층을 끌 때도 실제 그림이 네 가장자리를 넘지 않는다', () => {
    const box = { left: 10, right: 90, top: 2, bottom: 98 }
    expect(fitLayerDrag(box, 100, 100, 30, LAYER_RISE)).toBe(8)
    expect(fitLayerDrag(box, 100, 100, -30, LAYER_RISE)).toBe(-8)
    expect(fitLayerDrag(box, 100, 100, 3, LAYER_RISE)).toBe(3)
    expect(fitLayerDrag(box, 100, 100, 30, 0)).toBe(10)
    expect(fitLayerDrag(null, 100, 100, 3, LAYER_RISE)).toBe(0)
  })
})
