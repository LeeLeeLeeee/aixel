import { describe, expect, it } from 'vitest'
import { blankRgba, composeAt, drawLayerAt, type Rgba } from '../../src/shared/layered/sample'
import { layeredFromTemplate } from '../../src/shared/layered/templates'
import type { LayerBlob, LayeredDoc, LoopLayer } from '../../src/shared/layered/types'
import { parseLayered, layeredProblems } from '../../src/shared/layered/validate'
import {
  NUDGE_BIG, addLayer, arrowStep, barSegments, movedTo, placeLayer, unmovableWhy, barSpan, duplicateLayer, farOutside, kindChip, layerDisplayName, layerNow, layerState, moveLayer, removeLayer, removeWhy,
  renameLayer, scrollEdgeDiff, setLayerFields, stageBox, toggleHidden
} from '../../src/renderer/layers/layerModel'

const blob = (n: number): LayerBlob => ({ hash: n.toString(16).padStart(64, '0'), ext: 'png' })
function solid(width: number, height: number, rgba: [number, number, number, number]): Rgba {
  const image = blankRgba(width, height)
  for (let i = 0; i < width * height; i++) image.data.set(rgba, i * 4)
  return image
}
const pictures: Record<string, Rgba> = { [blob(1).hash]: solid(4, 4, [255, 0, 0, 255]), [blob(2).hash]: solid(4, 4, [0, 255, 0, 255]) }
const sources = { picture: (b: LayerBlob) => pictures[b.hash] ?? null, base: solid(8, 8, [0, 0, 255, 255]) }

const still = (id: string, n: number, extra: Partial<LoopLayer> = {}): LoopLayer => ({
  id, name: id, blend: 'normal', x: 0, y: 0, phaseMs: 0, speed: 1, prompt: '', body: { kind: 'still', image: blob(n), width: 4, height: 4 }, ...extra
})
const frames: LoopLayer = {
  id: 'spray', name: '물보라', blend: 'normal', x: 0, y: 0, phaseMs: 0, speed: 1, prompt: '',
  body: { kind: 'frames', width: 4, height: 4, cuts: [{ image: blob(1), durationMs: 100 }, { image: blob(2), durationMs: 200 }] }
}
const doc: LayeredDoc = { version: 1, canvas: { width: 8, height: 8 }, layers: [still('red', 1), still('green', 2), { ...still('base', 0), base: true, body: { kind: 'still', image: null, width: 8, height: 8 } }] }
const top = (d: LayeredDoc, solo: string | null = null) => [...composeAt(d, 0, sources, { solo }).image.data.subarray(0, 3)]

describe('M37 레이어 편집: 순서, 보이기, 혼자 보기가 그림에 반영', () => {
  it('맨 위 레이어가 앞에 그려짐, 끌어 옮기면 바뀜', () => {
    expect(top(doc)).toEqual([255, 0, 0])
    const moved = moveLayer(doc, 'green', 0)
    expect(moved.doc.layers.map((l) => l.id)).toEqual(['green', 'red', 'base'])
    expect(moved.reason).toBe('green 순서 2 → 1')
    expect(top(moved.doc)).toEqual([0, 255, 0])
  })

  it('숨기면 미리 보기에서 빠지고, 다시 누르면 돌아옴', () => {
    const hidden = toggleHidden(doc, 'red')
    expect(hidden.reason).toBe('red 숨김')
    expect(top(hidden.doc)).toEqual([0, 255, 0])
    const shown = toggleHidden(hidden.doc, 'red')
    expect(shown.doc.layers[0].hidden).toBeUndefined()
    expect(shown.reason).toBe('red 보임')
  })

  it('혼자 보기는 그 레이어만 그리고 문서는 그대로', () => {
    expect(top(doc, 'base')).toEqual([0, 0, 255])
    expect(composeAt(doc, 0, sources, { solo: 'green' }).image.data[(5 * 8 + 5) * 4 + 3]).toBe(0)
  })

  it('캔버스 밖 레이어도 그리고 알림 한 줄', () => {
    const out = { ...still('spark', 1), x: 2, y: -6 }
    const placed = drawLayerAt(out, 0, sources)
    expect(placed).toMatchObject({ x: 2, y: -6 })
    expect(farOutside(out, placed, doc.canvas)).toBe('「spark」 · 캔버스 위로 6픽셀 벗어남 · 첫 컷만 캔버스 크기로 자름')
    expect(farOutside(still('in', 1), drawLayerAt(still('in', 1), 0, sources), doc.canvas)).toBeNull()
  })
})

it('컷 그림은 저장 이름과 고침 기록의 프레임 값을 유지한다', () => {
  const edit = addLayer(doc, 'frames')
  const layer = edit.doc.layers[0]
  expect(layer.name).toBe('새 프레임')
  expect(edit.reason).toBe('프레임 레이어 더하기')
  expect(layerDisplayName(layer.name, layer.body.kind)).toBe('새 컷 그림')
  expect(layerDisplayName('프레임', 'frames')).toBe('컷 그림')
  expect(layerDisplayName('내 프레임', 'frames')).toBe('내 프레임')
  expect(kindChip(layer)).toBe('컷 그림')
})

describe('M37 레이어 편집: 칸 크기', () => {
  it('무대 크기는 캔버스로만 정해져 재생, 고르기, 혼자 보기에 따라 바뀌지 않음', () => {
    const box = stageBox(doc.canvas)
    expect(stageBox({ ...doc.canvas })).toEqual(box)
    expect(box.width).toBeGreaterThan(doc.canvas.width)
    expect(box.left * 2 + doc.canvas.width).toBe(box.width)
  })

  it('반복 막대 폭은 레이어 길이로 정하고 시각과 상관없음', () => {
    expect(barSpan(doc)).toBe(1200)
    const waterfall = layeredFromTemplate('waterfall', { width: 80, height: 104 })
    expect(barSpan(waterfall)).toBe(3000)
  })
})

describe('M37 레이어 편집: 글자', () => {
  it('종류 칩과 상태 글', () => {
    const waterfall = layeredFromTemplate('waterfall', { width: 80, height: 104 })
    expect(waterfall.layers.map(kindChip)).toEqual(['값', '값 · 더하기', '컷 그림', '컷 그림', '흐르는 그림', '정지'])
    expect(layerState(waterfall.layers[2])).toBe('비어 있음 · 그림 요청이나 파일로 채움')
    expect(layerState(waterfall.layers[5])).toBe('바탕 · 손질 그림')
    expect(layerState(waterfall.layers[1])).toBe('800ms · 저절로 이어짐')
    expect(layerState(frames)).toBe('2컷 · 300ms')
  })

  it('지금 시각: 프레임은 몇 번째 컷, 정지는 반복 없음', () => {
    expect(layerNow(frames, 150)).toBe('300ms · 컷 2/2')
    expect(layerNow(doc.layers[0], 150)).toBe('반복 없음')
  })

  it('반복 막대: 프레임은 컷마다(첫 컷 노랑), 어긋남은 앞 빈칸', () => {
    expect(barSegments(frames, 600).map((s) => s.kind)).toEqual(['first', 'cut', 'first', 'cut'])
    const late = barSegments({ ...frames, phaseMs: 100 }, 600)
    expect(late[0]).toEqual({ from: 0, to: 200, kind: 'gap' })
    expect(late[1]).toMatchObject({ from: 200, kind: 'first' })
    expect(barSegments(doc.layers[0], 600)).toEqual([{ from: 0, to: 600, kind: 'still' }])
  })
})

describe('M37 레이어 편집: 고치기', () => {
  it('새 값 레이어의 색은 게임 팔레트의 가장 가까운 색으로 시작 (보내기에서 막히지 않음)', () => {
    const doc = layeredFromTemplate('empty', { width: 32, height: 32 })
    const palette = ['#14121a', '#e8e0d0']
    const added = addLayer(doc, 'values', palette).doc.layers[0]
    if (added.body.kind !== 'values') throw new Error('값 레이어여야 합니다')
    const colors = JSON.stringify(added.body.layers).match(/#[0-9a-f]{6}/gi) ?? []
    expect(colors.length).toBeGreaterThan(0)
    for (const color of colors) expect(palette).toContain(color.toLowerCase())
    // 다른 레이어의 색은 건드리지 않습니다.
    expect(addLayer(doc, 'values', palette).doc.layers.slice(1)).toEqual(doc.layers)
  })

  it('더하기, 복제, 이름 바꾸기, 지우기 뒤에도 문서가 검사를 통과', () => {
    let d = addLayer(doc, 'values').doc
    expect(d.layers[0].body.kind).toBe('values')
    d = addLayer(d, 'scroll').doc
    d = addLayer(d, 'frames').doc
    d = duplicateLayer(d, 'red').doc
    expect(d.layers.some((l) => l.id === 'red-2' && l.name === 'red 사본')).toBe(true)
    d = renameLayer(d, 'red', '빨강').doc
    d = setLayerFields(d, 'red', { x: -5, blend: 'add', speed: 1.5 }, '바꿈').doc
    expect(parseLayered(JSON.parse(JSON.stringify(d)))).toEqual(d)
    expect(layeredProblems(d)).toEqual([])
    expect(removeWhy(d, 'base')).toBe('바탕 레이어 고정')
    expect(removeLayer(d, 'red').doc.layers.some((l) => l.id === 'red')).toBe(false)
  })

  it('바탕은 복제해도 바탕이 둘이 되지 않음', () => {
    const copy = duplicateLayer(doc, 'base').doc
    expect(copy.layers.filter((l) => l.base)).toHaveLength(1)
  })

  it('흐르는 그림 가장자리: 위아래 줄이 다르면 다른 칸 수', () => {
    const pattern = solid(4, 4, [10, 10, 10, 255])
    pattern.data.set([200, 0, 0, 255], (3 * 4 + 1) * 4)
    const body = { kind: 'scroll' as const, width: 4, height: 8, pattern: blob(9), patternWidth: 4, patternHeight: 4, mask: null, direction: 'down' as const, pxPerSec: 10 }
    expect(scrollEdgeDiff(body, pattern)).toBe(1)
    expect(scrollEdgeDiff({ ...body, direction: 'left' }, pattern)).toBe(0)
  })
})

describe('M49 위치 옮기기: 화살표 칸 수, 한 번 옮기기 = 편집 하나, 바탕과 숨긴 레이어', () => {
  it('화살표는 1칸, Shift와 함께면 8칸, 다른 키는 옮기지 않습니다', () => {
    expect(arrowStep('ArrowLeft', false)).toEqual({ dx: -1, dy: 0 })
    expect(arrowStep('ArrowDown', true)).toEqual({ dx: 0, dy: NUDGE_BIG })
    expect(NUDGE_BIG).toBe(8)
    expect(arrowStep('a', false)).toBeNull()
  })

  it('끝 자리만 남긴 편집 하나에 처음과 끝 위치를 적고, 위치 한계 안에 둡니다', () => {
    const edit = placeLayer(doc, 'red', movedTo({ x: 0, y: 0 }, 12, -3))
    expect(edit.reason).toBe('red 위치 0,0 → 12,-3')
    expect(edit.doc.layers.find((layer) => layer.id === 'red')).toMatchObject({ x: 12, y: -3 })
    expect(placeLayer(doc, 'red', { x: 0, y: 0 }).reason).toBe('')
    expect(movedTo({ x: 2040, y: -1020 }, 100, -100)).toEqual({ x: 2048, y: -1024 })
  })

  it('바탕과 무대에 안 보이는 레이어는 옮기지 않고 그 까닭을 글로 줍니다', () => {
    const base = doc.layers.find((layer) => layer.base)!
    expect(unmovableWhy(base, null)).toBe('바탕 고정')
    expect(unmovableWhy({ ...still('red', 1), hidden: true }, null)).toBe('미리 보기에서 숨김')
    expect(unmovableWhy(still('red', 1), 'green')).toBe('미리 보기에서 숨김')
    expect(unmovableWhy({ ...still('red', 1), hidden: true }, 'red')).toBeNull()
  })
})
