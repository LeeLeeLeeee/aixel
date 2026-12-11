import { describe, expect, it } from 'vitest'
import { bakeLayeredEffect } from '../../src/core/layeredBake'
import type { Rgba } from '../../src/shared/layered/sample'
import { EFFECT_TEMPLATE_CANVAS, effectLayeredFromTemplate } from '../../src/shared/layered/templates'
import type { LayeredDoc, LoopLayer } from '../../src/shared/layered/types'

/** The 마법진 template with one more played still layer of `width`×`height` whose picture is `hash`. */
function withStill(hash: string, width: number, height: number): LayeredDoc {
  const { canvas } = EFFECT_TEMPLATE_CANVAS['magic-circle']
  const doc = effectLayeredFromTemplate('magic-circle', canvas)
  const played = doc.layers.find((layer) => layer.play)!
  const still: LoopLayer = {
    ...played, id: 'patch', name: '덧칠', x: 0, y: 0, base: undefined,
    body: { kind: 'still', image: { hash, ext: 'png' }, width, height }
  }
  // Right beside the played layer, so it keeps the same side of the character row.
  const at = doc.layers.indexOf(played)
  return { ...doc, layers: [...doc.layers.slice(0, at), still, ...doc.layers.slice(at)] }
}

const meta = { id: 'effect-circle', name: '마법진' }

describe('4판 4-12 막힘: 팔레트 없이 보내는 레이어 이펙트', () => {
  it('그림 파일을 읽을 수 없는 레이어는 빈 시트로 굽지 않고 검사에서 막습니다', () => {
    const doc = withStill('lost', 2, 2)
    const baked = bakeLayeredEffect(doc, { base: null, picture: () => null, palettes: { game: [] } }, [], meta)
    expect(baked.issues).toContainEqual(expect.stringContaining('덧칠 그림을 읽을 수 없거나'))
    expect(baked.files.map(({ path }) => path)).not.toContain('layers/patch.png')
  })

  it('그린 색이 256가지를 넘으면 보내기 전 검사에서 막습니다', () => {
    const width = 17
    const height = 16
    const data = new Uint8ClampedArray(width * height * 4)
    // 272 blues, none of them the template light's #ffd27a.
    for (let i = 0; i < width * height; i++) data.set([0, i >> 8, i & 255, 255], i * 4)
    const image: Rgba = { width, height, data }
    const doc = withStill('many', width, height)
    const baked = bakeLayeredEffect(doc, { base: null, picture: (blob) => blob.hash === 'many' ? image : null, palettes: { game: [] } }, [], meta)
    expect(baked.issues).toContainEqual(expect.stringContaining('273가지'))
  })

  it('색이 256가지 안이면 그린 색을 제작 팔레트로 돌려줍니다', () => {
    const { canvas } = EFFECT_TEMPLATE_CANVAS['magic-circle']
    const baked = bakeLayeredEffect(effectLayeredFromTemplate('magic-circle', canvas), { base: null, picture: () => null, palettes: { game: [] } }, [], meta)
    expect(baked.issues).toEqual([])
    expect(baked.palette).toEqual(['#000000', '#ffd27a'])
  })
})
