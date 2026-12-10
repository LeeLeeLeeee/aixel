import { describe, expect, it } from 'vitest'
import {
  blankRgba, effectFrameAt, effectLayerLife, effectLength, effectLoopMs, lastsLife, type Rgba, type SampleSources
} from '../../src/shared/layered/sample'
import {
  EFFECT_TEMPLATE_CANVAS, effectLayeredFromOwn, effectLayeredFromTemplate, emptiedLayers, layeredFromTemplate
} from '../../src/shared/layered/templates'
import { EFFECT_LAYERED_TEMPLATES, type LayerBlob, type LayeredDoc, type LoopLayer } from '../../src/shared/layered/types'
import { layeredProblems, parseLayered } from '../../src/shared/layered/validate'

const blob = (n: number): LayerBlob => ({ hash: n.toString(16).padStart(64, '0'), ext: 'png' })

function solid(width: number, height: number, rgba: [number, number, number, number]): Rgba {
  const image = blankRgba(width, height)
  for (let i = 0; i < width * height; i++) image.data.set(rgba, i * 4)
  return image
}

const sources = (pictures: Record<string, Rgba>): SampleSources => ({ picture: (b) => pictures[b.hash] ?? null, base: null })

const stillLayer = (id: string, lasts: NonNullable<LoopLayer['play']>['lasts'], extra: Partial<LoopLayer> = {}): LoopLayer => ({
  id, name: id, blend: 'normal', x: 0, y: 0, phaseMs: 0, speed: 1, prompt: '',
  body: { kind: 'still', image: blob(1), width: 2, height: 2 },
  play: { lasts, delayMs: 0, follow: 'world', behind: false }, ...extra
})

const effectDoc = (layers: LoopLayer[]): LayeredDoc => ({ version: 1, canvas: { width: 8, height: 8 }, anchor: { x: 4, y: 4 }, layers })

const opaqueAt = (doc: LayeredDoc, t: number, castMs: number, pictures: Record<string, Rgba>) => {
  const placed = effectFrameAt(doc, t, castMs, sources(pictures))
  return placed.image.data.some((v, i) => i % 4 === 3 && v > 0)
}

describe('M38 수명 식', () => {
  it('정한 시간: 올림(ms ÷ 한 바퀴) × 한 바퀴, 경계에 딱 맞으면 바퀴를 더하지 않음', () => {
    expect(lastsLife({ ms: 3500 }, 1000, 0)).toBe(4000)
    expect(lastsLife({ ms: 960 }, 480, 0)).toBe(960)
    expect(lastsLife({ ms: 3000 }, 480, 99999)).toBe(3360)
  })

  it('시전 동안: 시전이 끝나면 돌던 바퀴를 마침, 시전이 먼저 끝났어도 한 바퀴', () => {
    expect(lastsLife('cast', 480, 800)).toBe(960)
    expect(lastsLife('cast', 480, 960)).toBe(960)
    expect(lastsLife('cast', 480, 0)).toBe(480)
    expect(lastsLife('cast', 480, -200)).toBe(480)
  })

  it('한 번: 한 바퀴. 빈 레이어(바퀴 0)는 0', () => {
    expect(lastsLife('once', 420, 5000)).toBe(420)
    expect(lastsLife({ ms: 3000 }, 0, 0)).toBe(0)
  })

  it('{ms: 3500} 1초 정지 레이어는 4000ms에 끝남', () => {
    const doc = effectDoc([stillLayer('glow', { ms: 3500 })])
    const pictures = { [blob(1).hash]: solid(2, 2, [255, 0, 0, 255]) }
    expect(effectLoopMs(doc.layers[0])).toBe(1000)
    expect(effectLength(doc, 800)).toBe(4000)
    expect(opaqueAt(doc, 3999, 800, pictures)).toBe(true)
    expect(opaqueAt(doc, 4000, 800, pictures)).toBe(false)
  })

  it('한 번 트는 레이어는 한 바퀴 뒤 비어 있음', () => {
    const frames: LoopLayer = {
      ...stillLayer('blast', 'once'),
      body: { kind: 'frames', width: 2, height: 2, cuts: [{ image: blob(1), durationMs: 70 }, { image: blob(2), durationMs: 70 }] }
    }
    const pictures = { [blob(1).hash]: solid(2, 2, [255, 0, 0, 255]), [blob(2).hash]: solid(2, 2, [0, 255, 0, 255]) }
    const doc = effectDoc([frames])
    expect(effectLayerLife(frames, 800)).toBe(140)
    expect(opaqueAt(doc, 139, 800, pictures)).toBe(true)
    expect(opaqueAt(doc, 140, 800, pictures)).toBe(false)
  })

  it('지연: 시작 전에는 그리지 않고, 시전 남은 시간은 지연만큼 줄어듦', () => {
    const late = stillLayer('late', 'cast', { play: { lasts: 'cast', delayMs: 300, follow: 'world', behind: false } })
    const pictures = { [blob(1).hash]: solid(2, 2, [255, 0, 0, 255]) }
    const doc = effectDoc([late])
    expect(opaqueAt(doc, 299, 800, pictures)).toBe(false)
    expect(opaqueAt(doc, 300, 800, pictures)).toBe(true)
    // castLeft = 800 − 300 = 500 → 올림(500 ÷ 1000) = 1바퀴
    expect(effectLength(doc, 800)).toBe(1300)
  })

  it('캐릭터 뒤/앞 나눠 그리기', () => {
    const front = stillLayer('front', 'cast')
    const back = stillLayer('back', 'cast', { play: { lasts: 'cast', delayMs: 0, follow: 'world', behind: true } })
    const pictures = { [blob(1).hash]: solid(2, 2, [255, 0, 0, 255]) }
    const doc = effectDoc([front, { ...back, body: { kind: 'still', image: null, width: 2, height: 2 } }])
    expect(effectFrameAt(doc, 0, 800, sources(pictures), { pass: 'behind' }).image.data.some((v, i) => i % 4 === 3 && v > 0)).toBe(false)
    expect(effectFrameAt(doc, 0, 800, sources(pictures), { pass: 'front' }).image.data.some((v, i) => i % 4 === 3 && v > 0)).toBe(true)
  })
})

describe('M38 템플릿', () => {
  it('마법진과 폭발이 이펙트 검사를 통과하고 다시 읽힘', () => {
    for (const template of EFFECT_LAYERED_TEMPLATES) {
      const canvas = template === 'empty' ? { width: 48, height: 48 } : EFFECT_TEMPLATE_CANVAS[template].canvas
      const doc = effectLayeredFromTemplate(template, canvas, ['#000000', '#ffffff', '#ff8a3d'])
      expect(layeredProblems(doc, { kind: 'effect' }), template).toEqual([])
      expect(parseLayered(JSON.parse(JSON.stringify(doc)))).toEqual(doc)
    }
  })

  it('마법진 기준점 (40, 20), 원 문양 3초면 실제 3360ms', () => {
    const doc = effectLayeredFromTemplate('magic-circle', { width: 80, height: 40 })
    expect(doc.anchor).toEqual({ x: 40, y: 20 })
    expect(doc.layers.map((layer) => layer.id)).toEqual(['rise', 'band', 'rune'])
    const rune = doc.layers[2]
    const withCuts: LoopLayer = { ...rune, body: { kind: 'frames', width: 80, height: 40, cuts: [1, 2, 3, 4].map((n) => ({ image: blob(n), durationMs: 120 })) } }
    expect(effectLayerLife(withCuts, 800)).toBe(3360)
  })

  it('폭발: 앞 셋은 한 번, 연기는 뒤에 120ms 늦게', () => {
    const doc = effectLayeredFromTemplate('explosion', { width: 64, height: 64 })
    expect(doc.anchor).toEqual({ x: 32, y: 40 })
    expect(doc.layers.map((layer) => [layer.id, layer.play?.lasts, layer.play?.behind, layer.play?.delayMs, layer.blend])).toEqual([
      ['lines', 'once', false, 0, 'add'], ['sparks', 'once', false, 0, 'add'], ['blast', 'once', false, 0, 'normal'], ['smoke', 'once', true, 120, 'normal']
    ])
  })

  it('다른 캔버스: 기준점은 가운데, 레이어는 기준점과 거리를 지킴', () => {
    const doc = effectLayeredFromTemplate('explosion', { width: 96, height: 80 })
    expect(doc.anchor).toEqual({ x: 48, y: 40 })
    const blast = doc.layers.find((layer) => layer.id === 'blast')
    expect([blast?.x, blast?.y]).toEqual([8 + 16, 8])
  })

  it('내 이펙트 템플릿: 그림을 비우고 기준점과 play를 지킴', () => {
    const source = effectLayeredFromTemplate('magic-circle', { width: 80, height: 40 })
    const own = { anchor: source.anchor ?? { x: 0, y: 0 }, canvas: source.canvas, layers: emptiedLayers(source.layers) }
    const doc = effectLayeredFromOwn(own, { width: 80, height: 40 })
    expect(doc.anchor).toEqual({ x: 40, y: 20 })
    expect(doc.layers.every((layer) => layer.play)).toBe(true)
    expect(layeredProblems(doc, { kind: 'effect' })).toEqual([])
  })
})

describe('M38 검사', () => {
  const base = effectLayeredFromTemplate('magic-circle', { width: 80, height: 40 })

  it('숫자로 시작하는 레이어 id(1-rune)를 거절', () => {
    const doc = { ...base, layers: base.layers.map((layer) => layer.id === 'rune' ? { ...layer, id: '1-rune' } : layer) }
    expect(layeredProblems(doc, { kind: 'effect' })).toContain('레이어 이름표(id)는 영문 소문자로 시작해야 합니다: 1-rune')
  })

  it('한 번 터지는 값 레이어의 속도 2배를 거절', () => {
    const doc = effectLayeredFromTemplate('explosion', { width: 64, height: 64 })
    const fast = { ...doc, layers: doc.layers.map((layer) => layer.id === 'sparks' ? { ...layer, speed: 2 } : layer) }
    expect(layeredProblems(fast, { kind: 'effect' })).toContain('값 층으로 보내는 레이어는 1배, 시작 어긋남 0으로 틉니다: 불똥')
  })

  it('기준점, play가 없거나 뒤 레이어 다음에 앞 레이어가 오면 거절', () => {
    const { anchor: _anchor, ...noAnchor } = base
    expect(layeredProblems(noAnchor, { kind: 'effect' })).toContain('이펙트 기준점이 없습니다.')
    const noPlay = { ...base, layers: base.layers.map((layer, i) => i === 0 ? { ...layer, play: undefined } : layer) }
    expect(layeredProblems(noPlay, { kind: 'effect' })).toContain('게임에서 트는 법이 없는 레이어가 있습니다: 떠오르는 빛')
    const flipped = { ...base, layers: [base.layers[1], base.layers[0], base.layers[2]] }
    expect(layeredProblems(flipped, { kind: 'effect' })).toContain('캐릭터 뒤 레이어는 목록에서 캐릭터 줄 아래에 있어야 합니다.')
  })

  it('다시 뿜는 값 레이어의 맞은 캐릭터 색은 거절, 한 번 터지는 값 레이어는 허용', () => {
    const doc = effectLayeredFromTemplate('explosion', { width: 64, height: 64 })
    const target = (lasts: 'once' | 'cast') => ({
      ...doc,
      layers: doc.layers.map((layer) => layer.id !== 'sparks' || layer.body.kind !== 'values' ? layer : {
        ...layer, play: { ...layer.play!, lasts },
        body: { ...layer.body, layers: layer.body.layers.map((v) => v.style === 'sparks' ? { ...v, params: { ...v.params, colorSource: 'target' as const } } : v) }
      })
    })
    expect(layeredProblems(target('once'), { kind: 'effect' })).toEqual([])
    expect(layeredProblems(target('cast'), { kind: 'effect' })).toContain('다시 뿜는 값 레이어는 맞은 캐릭터 색을 쓸 수 없습니다: 불똥')
  })

  it('소품 문서에 play나 기준점이 있으면 거절, 옛 소품은 그대로 통과', () => {
    const prop = layeredFromTemplate('torch', { width: 32, height: 48 })
    expect(layeredProblems(prop)).toEqual([])
    const withPlay = { ...prop, layers: prop.layers.map((layer, i) => i === 0 ? { ...layer, play: { lasts: 'once' as const, delayMs: 0, follow: 'world' as const, behind: false } } : layer) }
    expect(layeredProblems(withPlay)).toContain('소품에는 기준점과 게임 재생 칸이 없습니다.')
    expect(layeredProblems({ ...prop, anchor: { x: 1, y: 1 } })).toContain('소품에는 기준점과 게임 재생 칸이 없습니다.')
  })

  it('틀린 play 꼴은 읽을 때 거절, 레이어 없는 이펙트 문서는 읽힘', () => {
    const bad = JSON.parse(JSON.stringify(base))
    bad.layers[0].play.lasts = { ms: 50 }
    expect(() => parseLayered(bad)).toThrow(/lasts\.ms/)
    const empty = effectLayeredFromTemplate('empty', { width: 32, height: 32 })
    expect(parseLayered(JSON.parse(JSON.stringify(empty)))).toEqual({ version: 1, canvas: { width: 32, height: 32 }, layers: [], anchor: { x: 16, y: 16 } })
  })
})
