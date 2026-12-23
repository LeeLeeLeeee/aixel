import { describe, expect, it } from 'vitest'
import { sizeJumps } from '../../src/renderer/workspace/effects/cutSizes'

const sizes = (...list: [number, number][]) => list.map(([width, height]) => ({ width, height }))

describe('이펙트 컷 크기 (W154 D7)', () => {
  // The W129 effects as they were sent.
  it('지면 불길은 갑자기 작아진 2컷만 알리고, 끝에서 사그라드는 컷은 알리지 않는다', () => {
    const flame = sizes([156, 60], [85, 40], [98, 55], [101, 37], [92, 24], [80, 9])
    expect([...sizeJumps(flame, false)]).toEqual([[1, '너비 156→85']])
  })
  it('사라지는 별빛과 크기가 고른 이펙트는 알리지 않는다', () => {
    expect(sizeJumps(sizes([28, 28], [24, 26], [24, 25], [17, 18], [10, 13], [1, 6]), false).size).toBe(0)
    expect(sizeJumps(sizes([22, 10], [21, 9], [20, 9], [21, 9], [21, 9], [20, 9]), true).size).toBe(0)
    expect(sizeJumps(sizes([126, 125], [118, 121], [120, 123], [123, 126], [121, 124], [118, 121]), true).size).toBe(0)
  })
  it('터지며 커지는 시작은 두고, 작아진 채 이어지면 알린다', () => {
    expect(sizeJumps(sizes([10, 10], [60, 60], [100, 100], [90, 90], [30, 30]), false).size).toBe(0)
    expect([...sizeJumps(sizes([156, 60], [85, 40], [82, 39], [80, 38]), false).keys()]).toEqual([1])
  })
  it('반복하면 소멸도 갑작스러운 변화이고, 끝에서 처음으로 이어지는 곳도 본다', () => {
    expect([...sizeJumps(sizes([40, 40], [38, 40], [12, 40]), true)]).toEqual([[0, '너비 12→40'], [2, '너비 38→12']])
  })
  it('빈 컷은 건너뛰고 한 컷이면 알리지 않는다', () => {
    expect(sizeJumps([{ width: 40, height: 40 }, null, { width: 40, height: 38 }, null], false).size).toBe(0)
    expect(sizeJumps(sizes([40, 40]), true).size).toBe(0)
  })
})
