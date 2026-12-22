import { describe, expect, it } from 'vitest'
import { layeredProblems } from '../../src/shared/layered/validate'
import type { LoopLayer } from '../../src/shared/layered/types'
import { CAST_ROW, flowTip, lastsAt, layerRowOrder, loopMarks, moveLayerTo, projectLayerTime, reorderEffectLayers, resizedPreview, setFlow, setPattern } from '../../src/renderer/workspace/effects/layerHandleModel'
import { resize } from '../../src/core/methods/paint/runPixels'
import { blankImage } from '../../src/core/png'
import { explosion, magicCircle, pictures } from '../fixtures/layeredEffects'

const { put, sources } = pictures()
const doc = magicCircle(put)
const rune = doc.layers.find(({ id }) => id === 'rune')!
const scroll = doc.layers.find(({ body }) => body.kind === 'scroll')!
const play = (layer: LoopLayer) => ({ ...layer, play: layer.play! })

describe('W116 레이어 이펙트 직접 조작', () => {
  it('끌지 않은 표시는 저장할 값을 바꾸지 않는다', () => {
    for (const layer of [...doc.layers, ...explosion(put).layers]) for (const mark of loopMarks(layer)) {
      if (layer.body.kind === 'still') continue
      expect(mark.set(mark.ms, true), `${layer.id} ${mark.key}`).toEqual(layer)
    }
    if (scroll.body.kind !== 'scroll') throw new Error('흐르는 그림이 아닙니다.')
    expect(setFlow(scroll, flowTip(scroll.body.direction, scroll.body.pxPerSec), 1)).toEqual(scroll)
    expect(setPattern(scroll, scroll.body.patternWidth, scroll.body.patternHeight)).toEqual(scroll)
    expect(reorderEffectLayers(doc, layerRowOrder(doc))).toEqual(doc)
  })

  it('막대 끝은 시전 끝, 한 바퀴에 붙고 그 밖은 정한 시간이다', () => {
    const layer = play({ ...rune, play: { lasts: { ms: 1440 }, delayMs: 100, follow: 'world', behind: false } })
    const at = (deltaMs: number) => {
      const time = projectLayerTime(layer, 1000, 0.5, 'end', deltaMs)
      return lastsAt(layer, time.requestedDurationMs!, 1000)
    }
    expect(at(900 - 1440 + 8)).toBe('cast')
    expect(at(480 - 1440 - 8)).toBe('once')
    expect(at(700 - 1440)).toEqual({ ms: 700 })
    expect(projectLayerTime(layer, 1000, 0.5, 'end', 0)).toEqual({ startMs: 100, durationMs: 1440 })
    // 정한 시간이 시전 끝과 같은 길이여도 그 자리에 놓으면 바뀐다고 알린다. 이미 시전 동안이면 알릴 것이 없다.
    const ends = (lasts: 'cast' | { ms: number }) => [0, 8].map((deltaMs) =>
      !!projectLayerTime(play({ ...layer, play: { ...layer.play!, lasts, delayMs: 0 } }), 960, 0.5, 'end', deltaMs).changed)
    expect(ends({ ms: 960 })).toEqual([true, true])
    expect(ends('cast')).toEqual([false, false])
  })

  it('시전 줄을 넘으면 앞뒤가 바뀌고, 저장 규칙을 지킨다', () => {
    const rows = [CAST_ROW, ...layerRowOrder(doc).filter((id) => id !== CAST_ROW)]
    const behind = reorderEffectLayers(doc, rows)
    expect(behind.layers.every((layer) => layer.play!.behind)).toBe(true)
    expect(layeredProblems(behind, { kind: 'effect' })).toEqual([])
  })

  it('가운데가 기준점 세로선 2px 안이면 붙고, Alt면 붙지 않는다', () => {
    const middle = doc.anchor!.x - 40
    const x = (free: boolean) => moveLayerTo(doc, 'rune', middle + 1, 0, free).layers.find(({ id }) => id === 'rune')!.x
    expect([x(false), x(true)]).toEqual([middle, middle + 1])
  })

  it('끄는 동안의 그림은 저장할 때 늘인 그림과 같다', () => {
    const from = blankImage(7, 5)
    for (let i = 0; i < from.data.length; i++) from.data[i] = (i * 37) % 256
    const own = { ...sources, picture: () => ({ ...from, data: new Uint8ClampedArray(from.data) }) }
    for (const [width, height] of [[13, 9], [3, 2], [7, 20]]) {
      const shown = resizedPreview(doc, own, { id: 'rune', width, height })
      const { body } = shown.doc.layers.find(({ id }) => id === 'rune')!
      if (body.kind !== 'frames') throw new Error('프레임이 아닙니다.')
      expect([body.width, body.height]).toEqual([width, height])
      expect([...shown.sources.picture(body.cuts[0].image)!.data]).toEqual([...resize(from, width, height, true).data])
    }
  })
})
