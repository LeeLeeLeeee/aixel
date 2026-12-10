import { describe, expect, it } from 'vitest'
import { nearestPaletteColor } from '../../src/shared/layered/color'
import {
  bakeCuts, baseLoopMs, blankRgba, composeAt, drawLayerAt, drawLayerLocal, finishPicture, isEmptyLayer, localTime, loopMs,
  scrollShift, valueFirings, type Rgba, type SampleSources
} from '../../src/shared/layered/sample'
import { emptiedLayers, layeredFromOwn, layeredFromTemplate, TEMPLATE_PROP_SETTINGS } from '../../src/shared/layered/templates'
import { LAYERED_TEMPLATES, type LayerBlob, type LayeredDoc, type LoopLayer } from '../../src/shared/layered/types'
import { layeredProblems, parseLayered } from '../../src/shared/layered/validate'
import { propCanvas } from '../../src/shared/kinds'

const blob = (n: number): LayerBlob => ({ hash: n.toString(16).padStart(64, '0'), ext: 'png' })

function solid(width: number, height: number, rgba: [number, number, number, number]): Rgba {
  const image = blankRgba(width, height)
  for (let i = 0; i < width * height; i++) image.data.set(rgba, i * 4)
  return image
}

/** A pattern whose every row has its own colour, so a shift shows. */
function rows(width: number, height: number): Rgba {
  const image = blankRgba(width, height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) image.data.set([y * 7, 255 - y * 7, x * 30, 255], (y * width + x) * 4)
  return image
}

function sources(pictures: Record<string, Rgba>, base: Rgba | null = null): SampleSources {
  return { picture: (b) => pictures[b.hash] ?? null, base }
}

const common = { blend: 'normal' as const, x: 0, y: 0, phaseMs: 0, speed: 1, prompt: '' }

const framesLayer: LoopLayer = {
  ...common, id: 'spray', name: '물보라',
  body: { kind: 'frames', width: 4, height: 4, cuts: [
    { image: blob(1), durationMs: 100 }, { image: blob(2), durationMs: 200 }, { image: blob(3), durationMs: 300 }
  ] }
}
const scrollLayer: LoopLayer = {
  ...common, id: 'stream', name: '물줄기', x: 2, y: 3,
  body: { kind: 'scroll', width: 4, height: 10, pattern: blob(10), patternWidth: 4, patternHeight: 8, mask: blob(11), direction: 'down', pxPerSec: 24 }
}
const valuesLayer: LoopLayer = {
  ...common, id: 'mist', name: '물안개', x: 20, y: 30, blend: 'add',
  body: { kind: 'values', everyMs: 200, variants: 4, seed: 7, layers: [
    { style: 'dust', params: { color: '#dff3ff', lifeMs: 700, count: 4, spread: 12, rise: 6, size: 2 }, id: 'puff', trigger: 'inherit', delayMs: 0, follow: 'world', order: 0, offsetX: 0, offsetY: 0, scale: 1 }
  ] }
}

const mask = (() => {
  const image = blankRgba(4, 10)
  for (let y = 0; y < 10; y++) for (let x = 1; x < 3; x++) image.data.set([255, 255, 255, 255], (y * 4 + x) * 4)
  return image
})()

const pictures: Record<string, Rgba> = {
  [blob(1).hash]: solid(4, 4, [255, 0, 0, 255]),
  [blob(2).hash]: solid(4, 4, [0, 255, 0, 255]),
  [blob(3).hash]: solid(4, 4, [0, 0, 255, 255]),
  [blob(10).hash]: rows(4, 8),
  [blob(11).hash]: mask
}
const src = sources(pictures)

const same = (a: { x: number; y: number; image: Rgba } | null, b: { x: number; y: number; image: Rgba } | null) => {
  expect(a && { x: a.x, y: a.y, w: a.image.width, h: a.image.height }).toEqual(b && { x: b.x, y: b.y, w: b.image.width, h: b.image.height })
  expect(a && Buffer.from(a.image.data).equals(Buffer.from(b!.image.data))).toBe(true)
}

describe('M37 반복: t = 0과 t = L이 칸 하나까지 같음', () => {
  for (const layer of [framesLayer, scrollLayer, valuesLayer]) {
    it(layer.body.kind, () => {
      const L = loopMs(layer)
      expect(L).toBeGreaterThan(0)
      same(drawLayerAt(layer, 0, src), drawLayerAt(layer, L, src))
      same(drawLayerAt(layer, 37, src), drawLayerAt(layer, 37 + L * 3, src))
    })
  }

  it('한 바퀴 길이: 프레임 = 컷 시간 합, 흐름 = 무늬 길이 ÷ 속도, 값 = 간격 × 변형 수', () => {
    expect(baseLoopMs(framesLayer.body)).toBe(600)
    expect(baseLoopMs(scrollLayer.body)).toBeCloseTo((8 / 24) * 1000)
    expect(baseLoopMs(valuesLayer.body)).toBe(800)
  })

  it('값 레이어: 0초에는 한 바퀴 전에 뿜은 것이 남아 있고, 뿜기 목록이 B에서 0과 같음', () => {
    if (valuesLayer.body.kind !== 'values') throw new Error('values')
    const atZero = valueFirings(valuesLayer.body, 0)
    expect(atZero.length).toBeGreaterThan(1)
    expect(valueFirings(valuesLayer.body, 800)).toEqual(atZero)
  })
})

describe('M37 그리기', () => {
  it('프레임: τ가 든 컷', () => {
    expect(drawLayerLocal(framesLayer, 50, src)?.image.data[0]).toBe(255)
    expect(drawLayerLocal(framesLayer, 150, src)?.image.data[1]).toBe(255)
    expect(drawLayerLocal(framesLayer, 599, src)?.image.data[2]).toBe(255)
  })

  it('흐르는 그림: 마스크 밖은 투명, 아래로 흐르면 위 줄이 내려옴', () => {
    const at0 = drawLayerLocal(scrollLayer, 0, src)!
    expect(at0).toMatchObject({ x: 2, y: 3 })
    const alpha = (image: Rgba, x: number, y: number) => image.data[(y * image.width + x) * 4 + 3]
    expect(alpha(at0.image, 0, 0)).toBe(0)
    expect(alpha(at0.image, 3, 5)).toBe(0)
    expect(alpha(at0.image, 1, 5)).toBe(255)
    if (scrollLayer.body.kind !== 'scroll') throw new Error('scroll')
    const oneStep = 1000 / 24
    expect(scrollShift(scrollLayer.body, oneStep)).toBe(1)
    const at1 = drawLayerLocal(scrollLayer, oneStep, src)!
    // Row 1 now shows what row 0 showed before.
    expect(at1.image.data.subarray((1 * 4 + 1) * 4, (1 * 4 + 1) * 4 + 4)).toEqual(at0.image.data.subarray((0 * 4 + 1) * 4, (0 * 4 + 1) * 4 + 4))
  })

  it('속도와 시작 어긋남이 레이어 시각에 반영됨', () => {
    const fast = { ...framesLayer, speed: 2 }
    expect(loopMs(fast)).toBe(300)
    expect(localTime(fast, 100)).toBe(200)
    const late = { ...framesLayer, phaseMs: 150 }
    expect(localTime(late, 0)).toBe(150)
    expect(drawLayerAt(late, 0, src)?.image.data[1]).toBe(255)
  })

  it('캔버스 밖 레이어: all은 넓혀서 그리고 canvas는 자름', () => {
    const doc: LayeredDoc = { version: 1, canvas: { width: 8, height: 8 }, layers: [{ ...framesLayer, x: -3, y: 6 }] }
    const all = composeAt(doc, 0, src, { area: 'all' })
    expect(all).toMatchObject({ x: -3, y: 0 })
    expect([all.image.width, all.image.height]).toEqual([11, 10])
    const canvas = composeAt(doc, 0, src)
    expect([canvas.image.width, canvas.image.height]).toEqual([8, 8])
    expect(canvas.image.data[(7 * 8 + 0) * 4]).toBe(255)
  })

  it('앞뒤 순서, 숨김, 혼자 보기가 그림에 반영됨', () => {
    const red = { ...framesLayer, id: 'red', body: { kind: 'still' as const, image: blob(1), width: 4, height: 4 } }
    const green = { ...framesLayer, id: 'green', body: { kind: 'still' as const, image: blob(2), width: 4, height: 4 } }
    const doc: LayeredDoc = { version: 1, canvas: { width: 4, height: 4 }, layers: [green, red] }
    expect(composeAt(doc, 0, src).image.data.subarray(0, 3)).toEqual(new Uint8ClampedArray([0, 255, 0]))
    expect(composeAt({ ...doc, layers: [red, green] }, 0, src).image.data.subarray(0, 3)).toEqual(new Uint8ClampedArray([255, 0, 0]))
    expect(composeAt({ ...doc, layers: [{ ...green, hidden: true }, red] }, 0, src).image.data[0]).toBe(255)
    expect(composeAt({ ...doc, layers: [{ ...green, hidden: true }, red] }, 0, src, { withHidden: true }).image.data[1]).toBe(255)
    expect(composeAt(doc, 0, src, { solo: 'red' }).image.data.subarray(0, 3)).toEqual(new Uint8ClampedArray([255, 0, 0]))
  })

  it('더하기는 색을 더함', () => {
    const base = { ...framesLayer, id: 'a', body: { kind: 'still' as const, image: blob(1), width: 4, height: 4 } }
    const top = { ...framesLayer, id: 'b', blend: 'add' as const, body: { kind: 'still' as const, image: blob(2), width: 4, height: 4 } }
    const doc: LayeredDoc = { version: 1, canvas: { width: 4, height: 4 }, layers: [top, base] }
    expect(composeAt(doc, 0, src).image.data.subarray(0, 4)).toEqual(new Uint8ClampedArray([255, 255, 0, 255]))
  })

  it('바탕 레이어는 단계 그림을 쓰고, 마무리 그림은 정지와 보통 프레임만', () => {
    const doc = layeredFromTemplate('torch', { width: 8, height: 8 })
    const base = solid(8, 8, [10, 20, 30, 255])
    const picture = finishPicture(doc, sources({}, base))
    expect(picture.data.subarray(0, 4)).toEqual(new Uint8ClampedArray([10, 20, 30, 255]))
    expect(isEmptyLayer(doc.layers.find((l) => l.base)!)).toBe(false)
    expect(isEmptyLayer(doc.layers.find((l) => l.body.kind === 'frames')!)).toBe(true)
  })
})

describe('M37 굽는 컷', () => {
  it('프레임: 속도로 시간을 줄이고 어긋남이 든 컷부터', () => {
    expect(bakeCuts({ ...framesLayer, speed: 2, phaseMs: 150 })).toEqual({ taus: [100, 300, 0], durations: [100, 150, 50] })
  })

  it('흐름과 값: 합이 한 바퀴, 컷 20ms 이상, 64컷 이하', () => {
    for (const layer of [scrollLayer, valuesLayer, { ...valuesLayer, speed: 2 }]) {
      const { durations, taus } = bakeCuts(layer)
      expect(durations.reduce((a, b) => a + b, 0)).toBe(Math.round(loopMs(layer)))
      expect(Math.min(...durations)).toBeGreaterThanOrEqual(19)
      expect(durations.length).toBeLessThanOrEqual(64)
      expect(taus.length).toBe(durations.length)
    }
    expect(bakeCuts(scrollLayer).durations.length).toBe(8)
  })
})

describe('M37 검사', () => {
  const doc: LayeredDoc = { version: 1, canvas: { width: 80, height: 104 }, layers: [valuesLayer, framesLayer, scrollLayer] }

  it('저장한 문서를 다시 읽음', () => {
    expect(parseLayered(JSON.parse(JSON.stringify(doc)))).toEqual(doc)
  })

  it('틀린 꼴은 거절', () => {
    expect(() => parseLayered({ ...doc, layers: [framesLayer, framesLayer] })).toThrow('레이어 ID가 겹칩니다')
    expect(() => parseLayered({ ...doc, layers: [{ ...framesLayer, speed: 3 }] })).toThrow('speed')
    expect(() => parseLayered({ ...doc, layers: [{ ...framesLayer, id: 'A B' }] })).toThrow('id')
    expect(() => parseLayered({ ...doc, version: 2 })).toThrow('version')
  })

  it('x, y 음수 허용', () => {
    expect(parseLayered({ ...doc, layers: [{ ...valuesLayer, x: -40, y: -12 }] }).layers[0]).toMatchObject({ x: -40, y: -12 })
  })

  it('문틀, 맞은 캐릭터 색, 붙은 곳 따라가기를 막음', () => {
    expect(layeredProblems(doc)).toEqual([])
    expect(layeredProblems(doc, { exitFrame: true })).toContain('문틀 소품은 레이어로 만들 수 없습니다.')
    if (valuesLayer.body.kind !== 'values') throw new Error('values')
    const target: LoopLayer = { ...valuesLayer, body: { ...valuesLayer.body, layers: [
      { style: 'sparks', params: { colorSource: 'target', colors: ['#ffffff'], lifeMs: 300, count: 4, speed: 40, gravity: 0, spreadDeg: 90, size: 1, shape: 'square' }, id: 's', trigger: 'inherit', delayMs: 0, follow: 'anchor', order: 0, offsetX: 0, offsetY: 0, scale: 1 }
    ] } }
    expect(layeredProblems({ ...doc, layers: [target] })).toEqual([
      '소품의 값 레이어는 맞은 캐릭터 색을 쓸 수 없습니다: 물안개',
      '소품의 값 레이어는 붙은 곳 따라가기를 쓸 수 없습니다: 물안개'
    ])
  })
})

describe('M37 템플릿', () => {
  for (const template of LAYERED_TEMPLATES) {
    it(`${template}: 검사를 통과하고 바탕이 하나`, () => {
      const settings = template === 'empty' ? { cols: 1, rows: 1, heightAllowance: 1, light: null } : TEMPLATE_PROP_SETTINGS[template]
      const canvas = propCanvas({ footprint: { cols: settings.cols, rows: settings.rows }, tileSize: 32, heightAllowance: settings.heightAllowance, shadow: false, view: 'quarter', light: settings.light, exitFrame: false })
      const doc = layeredFromTemplate(template, canvas)
      expect(parseLayered(JSON.parse(JSON.stringify(doc)))).toEqual(doc)
      expect(layeredProblems(doc)).toEqual([])
      expect(doc.layers.filter((l) => l.base)).toHaveLength(1)
      expect(doc.layers.at(-1)?.base).toBe(true)
    })
  }

  it('폭포 크기와 물줄기 한 바퀴', () => {
    const s = TEMPLATE_PROP_SETTINGS.waterfall
    const canvas = propCanvas({ footprint: { cols: s.cols, rows: s.rows }, tileSize: 32, heightAllowance: s.heightAllowance, shadow: false, view: 'quarter', light: null, exitFrame: false })
    expect(canvas).toEqual({ width: 80, height: 104 })
    const doc = layeredFromTemplate('waterfall', canvas)
    expect(doc.layers.map((l) => l.name)).toEqual(['반짝이는 줄', '물안개', '물보라', '아래 거품', '물줄기', '바위'])
    expect(Math.round(loopMs(doc.layers[4]))).toBe(1333)
    expect(TEMPLATE_PROP_SETTINGS.torch.light).toEqual({ color: 'warm', range: 'medium' })
  })

  it('팔레트를 주면 값 색이 팔레트 안으로', () => {
    const palette = ['#000000', '#ffffff', '#ff8800']
    const doc = layeredFromTemplate('torch', { width: 32, height: 48 }, palette)
    const colors = JSON.stringify(doc.layers.map((l) => l.body)).match(/#[0-9a-f]{6}/g) ?? []
    expect(colors.length).toBeGreaterThan(0)
    expect(colors.every((c) => palette.includes(c))).toBe(true)
    expect(nearestPaletteColor('#fe8001', palette)).toBe('#ff8800')
  })

  it('내 템플릿: 그림을 비우고 바탕을 채움', () => {
    const own = layeredFromOwn([{ ...framesLayer }], { width: 16, height: 16 })
    expect(own.layers).toHaveLength(2)
    expect(own.layers[0].body).toMatchObject({ kind: 'frames', cuts: [] })
    expect(own.layers[1]).toMatchObject({ base: true, body: { width: 16, height: 16 } })
    expect(emptiedLayers([scrollLayer])[0].body).toMatchObject({ pattern: null, mask: null })
  })
})
