// 4판 4-4: 시작 모양과 템플릿 카드의 정지 그림은 이펙트가 가장 많이 칠해진 때를 씁니다(첫 순간이 비거나 약한 고리, 궤적, 충격선).
import { expect, test } from 'vitest'
import { effectLife, materialLife, paintEffect, representativeEffectTime } from '../../src/shared/effects/draw'
import { START_SHAPES, TEMPLATES, newEffectLayer } from '../../src/shared/effects/params'
import type { EffectFile } from '../../src/shared/effects/types'

const cover = (doc: EffectFile, time: number): number => {
  let sum = 0
  paintEffect(doc, time, { x: 0, y: 0 }, { maxLayerScale: 16 }, (_x, _y, w, h, _c, alpha) => { sum += w * h * Math.max(0, Math.min(1, alpha)) })
  return sum
}

test('시작 모양마다 정지 그림 시각이 어느 표본 시각보다 덜 칠해지지 않는다', () => {
  for (const shape of START_SHAPES) {
    const doc: EffectFile = { version: 2, id: shape, name: shape, description: '', seed: 7, layers: [newEffectLayer(shape, TEMPLATES[shape])] }
    const picked = cover(doc, representativeEffectTime(doc))
    expect(picked, shape).toBeGreaterThan(0)
    const life = effectLife(doc)
    for (let i = 0; i < 16; i++) expect(picked, `${shape} ${i}`).toBeGreaterThanOrEqual(cover(doc, Math.floor(((i + 0.5) / 16) * life)))
    // The old pick (35% into the first layer) is never better.
    expect(picked, shape).toBeGreaterThanOrEqual(cover(doc, Math.floor(materialLife(doc.layers[0]) * 0.35)))
  }
})
