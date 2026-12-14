import { describe, expect, it } from 'vitest'
import { effectLayeredFromTemplate } from '../../src/shared/layered/templates'
import { layeredProblems } from '../../src/shared/layered/validate'
import {
  actualLine, addEffectLayer, dropLayer, effectBarSegments, effectLayerState, setBehind, setPlay, stepLayer
} from '../../src/renderer/layers/effectLayerModel'
import type { LayeredDoc, LoopLayer } from '../../src/shared/layered/types'

const circle = (): LayeredDoc => effectLayeredFromTemplate('magic-circle', { width: 80, height: 40 })
const ids = (doc: LayeredDoc): string[] => doc.layers.map((layer) => layer.id)
const behind = (doc: LayeredDoc): boolean[] => doc.layers.map((layer) => !!layer.play?.behind)
/** A frames layer with cuts, so it is not empty. */
const filled = (layer: LoopLayer, cuts: number[]): LoopLayer => ({
  ...layer, body: { kind: 'frames', width: 8, height: 8, cuts: cuts.map((durationMs, i) => ({ image: { hash: `h${i}`, width: 8, height: 8, ext: 'png' as const }, durationMs })) }
})

describe('M38 E2 이펙트 레이어 편집 모델', () => {
  it('마법진: 앞 레이어 다음 뒤 레이어, 캐릭터 줄을 넘기면 앞뒤가 바뀜', () => {
    const doc = circle()
    expect(ids(doc)).toEqual(['rise', 'band', 'rune'])
    expect(behind(doc)).toEqual([false, true, true])
    // rune을 위로 두 번: band 위로, 그다음 캐릭터 줄을 넘어 앞으로.
    const once = stepLayer(doc, 'rune', -1).doc
    expect(ids(once)).toEqual(['rise', 'rune', 'band'])
    const twice = stepLayer(once, 'rune', -1).doc
    expect(ids(twice)).toEqual(['rise', 'rune', 'band'])
    expect(behind(twice)).toEqual([false, false, true])
    expect(layeredProblems(twice, { kind: 'effect' })).toEqual([])
    // 맨 아래에서 더 내리면 그대로 (이유 없음 = 저장 안 함).
    expect(stepLayer(doc, 'rune', 1).reason).toBe('')
  })

  it('끌어 놓기와 [앞]/[뒤]는 목록 순서 규칙을 지킴', () => {
    const doc = circle()
    const dropped = dropLayer(doc, 'rise', 'rune').doc
    expect(ids(dropped)).toEqual(['band', 'rise', 'rune'])
    expect(behind(dropped)).toEqual([true, true, true])
    const front = setBehind(doc, 'band', false).doc
    expect(ids(front)).toEqual(['rise', 'band', 'rune'])
    expect(behind(front)).toEqual([false, false, true])
    expect(layeredProblems(front, { kind: 'effect' })).toEqual([])
  })

  it('정한 시간은 실제 보이는 시간을 올림 식으로 보임', () => {
    const doc = circle()
    const rune = filled(doc.layers[2], [120, 120, 120, 120])
    const next = setPlay({ ...doc, layers: [doc.layers[0], doc.layers[1], rune] }, 'rune', { lasts: { ms: 3000 } }, '정한 시간').doc
    const layer = next.layers.find((item) => item.id === 'rune')!
    // 한 바퀴 480ms → ceil(3000/480) × 480 = 3360ms.
    expect(actualLine(layer, 800)).toBe('실제 3360ms 보임 · 돌던 바퀴를 마치고 사라짐')
    expect(effectLayerState(layer, 800)).toBe('뒤 · 3초 · 실제 3360ms')
    // 시전 동안: 800ms 시전 → 960ms.
    const cast = setPlay(next, 'rune', { lasts: 'cast' }, '시전 동안').doc.layers.find((item) => item.id === 'rune')!
    expect(effectLayerState(cast, 800)).toBe('뒤 · 시전 동안 · 960ms')
    expect(actualLine(cast, 800)).toBe('시전 끝 · 바퀴 마치고 사라짐 · 960ms')
    expect(actualLine(doc.layers[2], 800)).toBe('그림 없음 · 안 보냄')
  })

  it('반복 막대: 시작 지연 뒤에 시작하고 수명이 끝나면 비어 있음', () => {
    const doc = circle()
    const rune = filled({ ...doc.layers[2], play: { lasts: 'once', delayMs: 200, follow: 'world', behind: true } }, [100, 100])
    const segments = effectBarSegments(rune, 1200, 800)
    expect(segments[0]).toEqual({ from: 0, to: 200, kind: 'gap' })
    expect(segments.at(-1)?.to).toBe(400)
    expect(effectBarSegments({ ...doc.layers[2] }, 1200, 800)).toEqual([])
  })

  it('한 번 트는 값 레이어로 바꾸면 1배, 시작 어긋남 0', () => {
    const doc = circle()
    const rise = doc.layers[0]
    const fast = { ...doc, layers: [{ ...rise, speed: 2, phaseMs: 100 }, ...doc.layers.slice(1)] }
    const once = setPlay(fast, 'rise', { lasts: 'once' }, '한 번').doc.layers[0]
    expect([once.speed, once.phaseMs]).toEqual([1, 0])
  })

  it('+ 레이어: 이펙트 이름표 규칙, 고른 레이어 쪽(뒤)에 붙고 시전 동안', () => {
    const doc = circle()
    const edit = addEffectLayer(doc, 'frames', ['#ffffff'], 'band')
    const added = edit.doc.layers.find((layer) => !ids(doc).includes(layer.id))!
    expect(added.id).toMatch(/^[a-z][a-z0-9-]{0,31}$/)
    expect(added.play).toEqual({ lasts: 'cast', delayMs: 0, follow: 'world', behind: true })
    expect(ids(edit.doc).indexOf(added.id)).toBe(1)
    expect(layeredProblems(edit.doc, { kind: 'effect' })).toEqual([])
  })
})

describe('M38 E2 이펙트 레이어 그림 요청', () => {
  it('요청 글은 바탕 대신 빈 캔버스와 기준점을 알림', async () => {
    const { layerPicturePrompt } = await import('../../src/core/ai/layerPictures')
    const doc = circle()
    const prompt = layerPicturePrompt(doc, { layerId: 'rune', part: 'picture', count: 4, prompt: '룬 문양' }, ['#ffffff'])
    expect(prompt).toContain('비어 있는 이펙트 캔버스')
    expect(prompt).toContain('(40, 20)')
    expect(prompt).not.toContain('바탕 그림입니다')
  })
})
