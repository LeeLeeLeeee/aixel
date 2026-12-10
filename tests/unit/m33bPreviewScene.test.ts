import { describe, expect, it } from 'vitest'
import {
  cutAt, cutStartMs, effectTimeAt, mirrorX, sceneLength, sceneStops, sceneTimeAt, sceneTiming, seamOrder, sizeText, stepScene, timeBar
} from '../../src/renderer/effects/previewScene'

const motion = [100, 100, 100, 120, 100, 100] // 6컷, 620ms

describe('M33b 무대 시간', () => {
  it('길이가 다른 두 판은 각자의 길이와 반복 설정으로 재생한다', () => {
    const t = sceneTiming([], 1, 80, true, [20, 20, 20, 20], { effectMs: 400, effectLoop: false, effectCuts: [100, 100, 100, 100] })
    expect(sceneLength(t)).toBe(400)
    expect(effectTimeAt(t, 120)).toBe(40)
    expect(effectTimeAt(t, 120, 'compare')).toBe(120)
    expect(sceneStops(t)).toContain(100)
    const other = sceneTiming([], 1, 400, false, [], { effectMs: 80, effectLoop: false, effectCuts: [] })
    expect(effectTimeAt(other, 120, 'compare')).toBeNull()
    const looping = sceneTiming([], 1, 400, false, [], { effectMs: 80, effectLoop: true, effectCuts: [] })
    expect(effectTimeAt(looping, 120, 'compare')).toBe(40)
  })
  it('시작 컷 4의 이펙트는 300ms에 터지고, 그 전에는 없음', () => {
    const t = sceneTiming(motion, 4, 200, false)
    expect(cutStartMs(motion, 4)).toBe(300)
    expect(effectTimeAt(t, 299)).toBeNull()
    expect(effectTimeAt(t, 300)).toBe(0)
    expect(effectTimeAt(t, 450)).toBe(150)
    expect(effectTimeAt(t, 500)).toBeNull()
    expect(sceneLength(t)).toBe(620)
  })

  it('이펙트가 동작보다 길면 장면이 늘어나고, 반복 이펙트는 돈다', () => {
    expect(sceneLength(sceneTiming(motion, 6, 400, false))).toBe(920)
    expect(effectTimeAt(sceneTiming(motion, 1, 120, true), 250)).toBe(10)
  })

  it('동작은 한 번 돌고 마지막 컷에 멈춤', () => {
    expect(cutAt(motion, 350, 'hold')).toBe(3)
    expect(cutAt(motion, 5000, 'hold')).toBe(5)
    expect(cutAt(motion, 5000, 'once')).toBeNull()
    expect(cutAt(motion, 640, 'loop')).toBe(0)
  })

  it('0.25×면 실제 400ms가 무대 100ms', () => {
    expect(sceneTimeAt(400, 0.25, 620, true)).toBe(100)
    expect(sceneTimeAt(2800, 0.25, 620, true)).toBe(80)
    expect(sceneTimeAt(4000, 0.5, 620, false)).toBe(619)
  })

  it('컷 넘기기는 동작 컷과 이펙트 컷 경계에 멈추고 끝에서 돈다', () => {
    const t = sceneTiming(motion, 4, 160, false, [80, 80])
    expect(sceneStops(t)).toEqual([0, 100, 200, 300, 380, 420, 460, 520])
    expect(stepScene(t, 300, 1)).toBe(380)
    expect(stepScene(t, 300, -1)).toBe(200)
    expect(stepScene(t, 520, 1)).toBe(0)
    expect(stepScene(t, 0, -1)).toBe(520)
  })

  it('보는 쪽 왼쪽은 x를 무대 폭에서 뒤집음', () => {
    expect(mirrorX(100, 320)).toBe(220)
    expect(mirrorX(mirrorX(37, 320), 320)).toBe(37)
  })

  it('크기 글은 늘 보이고, 알림은 극단적인 비율에만', () => {
    expect(sizeText({ width: 64, height: 40 }, 48)).toEqual({ line: '키 48칸 · 이펙트 64칸 (1.3배)', notice: null })
    expect(sizeText({ width: 192, height: 100 }, 48).notice).toBe('이펙트가 캐릭터 키의 4배입니다. 크게 쓰는 기술이 아니면 줄여 보세요.')
    expect(sizeText({ width: 5, height: 4 }, 48).notice).toBe('이펙트가 캐릭터 키의 1/10입니다. 배율 1×에서는 잘 안 보일 수 있습니다.')
    expect(sizeText({ width: 30, height: 20 }, null)).toEqual({ line: '이펙트 30×20칸 · 캐릭터를 고르면 키와 견줍니다', notice: null })
  })

  it('이음새는 끝 두 컷 → 처음 두 컷', () => {
    expect(seamOrder(6)).toEqual([4, 5, 0, 1])
    expect(seamOrder(3)).toEqual([1, 2, 0, 1])
    expect(seamOrder(2)).toEqual([0, 1])
  })

  it('시간 막대는 컷마다 시간에 비례', () => {
    expect(timeBar([120, 120, 80, 80])).toEqual([
      { cut: 1, ms: 120, left: 0, width: 30 }, { cut: 2, ms: 120, left: 30, width: 30 },
      { cut: 3, ms: 80, left: 60, width: 20 }, { cut: 4, ms: 80, left: 80, width: 20 }
    ])
  })
})
