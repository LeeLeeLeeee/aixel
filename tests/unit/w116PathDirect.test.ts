import { describe, expect, it } from 'vitest'
import { canPullEnd, newWork, pathEndAt, pullEnd, resizeWork, startCutAt, workToDraft } from '../../src/renderer/effects/pathDraft'

const cuts = [80, 120, 100]
const shape = { ...newWork('effectShape'), name: '모양', points: [[-20, -10], [10, -20], [20, 10], [-5, 20]].map(([x, y], tMs) => ({ x, y, tMs })) }

describe('W116 길 직접 조작', () => {
  it('막대는 가장 가까운 컷의 시작에, 끝은 컷 끝에 붙는다', () => {
    expect([-50, 39, 41, 150, 900].map((ms) => startCutAt(cuts, ms))).toEqual([1, 1, 2, 3, 3])
    expect(startCutAt([], 100)).toBe(1)
    expect([113, 131, 219, 5, 99999].map((ms) => pathEndAt(cuts, 2, ms, 8))).toEqual([120, 130, 220, 20, 10_000])
    expect(pathEndAt([], 1, 133, 8)).toBe(130)
  })

  it('끝점을 시작점에 놓으면 합쳐 닫고, 끌어내면 새 끝점으로 열린다', () => {
    const closed = pullEnd(shape, { x: -20, y: -10 }, true)
    expect([closed.closed, closed.points]).toEqual([true, shape.points.slice(0, 3)])
    const draft = workToDraft(closed, null)
    expect(draft).toMatchObject({ ok: true, draft: { closed: true } })
    const open = pullEnd(closed, { x: 300, y: 5 }, false)
    expect([open.closed, open.points.at(-1)]).toEqual([false, { x: 24, y: 5, tMs: 3 }])
    expect(canPullEnd({ ...shape, points: shape.points.slice(0, 3) })).toBe(false)
    expect(pullEnd(closed, { x: 0, y: 0 }, true)).toBe(closed)
  })

  it('캔버스를 줄이면 밖의 점만 테두리로 옮긴다', () => {
    const { work, clipped } = resizeWork(shape, 32)
    expect([clipped, work.canvas.width, work.points.map(({ x, y }) => [x, y])]).toEqual([4, 32, [[-16, -10], [10, -16], [16, 10], [-5, 16]]])
    expect(resizeWork(shape, 64).work.points).toBe(shape.points)
  })
})
