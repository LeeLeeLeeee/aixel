import { describe, expect, it } from 'vitest'
import { FOX as face } from '../fixtures/faceFixture'
import { earLength, earTip } from '../../src/shared/faceShape'
import { dragFace, dragWords, faceHandles, partAt } from '../../src/renderer/workspace/face/faceDrag'

const room = { width: 140, height: 140, together: false }
const handle = (part: Parameters<typeof faceHandles>[1], id: string) => faceHandles(face, part).find((one) => one.id === id)!

describe('W245 표정 끌기', () => {
  it('귀 끝이 끈 자리로 가고 뿌리는 그대로이며 말로 얼마나 옮겼는지 보인다', () => {
    const tip = handle('ear_l', 'tip')
    const next = dragFace(face, tip, -4, 12, room)
    const [before, after] = [face.ears[0]!, next.ears[0]!]
    expect([after[0], after.at(-1)]).toEqual([before[0], before.at(-1)])
    const [x, y] = before[earTip(before)]
    expect(Math.hypot(after[earTip(after)][0] - (x - 4), after[earTip(after)][1] - (y + 12))).toBeLessThan(0.5)
    expect(next.ears[1]).toEqual(face.ears[1])
    expect(dragWords(face, next, tip)).toBe('왼쪽 귀 끝 12칸 아래 4칸 왼쪽')
  })
  it('정점의 귀는 평온보다 길어지지 않고 절반보다 짧아지지 않는다', () => {
    const at = (dx: number, dy: number): number => earLength(dragFace(face, handle('ear_l', 'tip'), dx, dy, { ...room, ears: face.ears }).ears[0]!)
    const rest = earLength(face.ears[0]!)
    expect(at(-6, -15)).toBeLessThan(rest + 0.5)
    expect(at(24, 14)).toBeGreaterThan(rest / 2 - 0.5)
  })
  it('귀가 그림 가장자리에서 두 칸을 남긴다', () => {
    const next = dragFace(face, handle('ear_l', 'tip'), -60, 10, room)
    expect(Math.min(...next.ears[0]!.map(([x]) => x))).toBeGreaterThanOrEqual(2)
  })
  it('함께 켜면 반대쪽이 거울처럼 움직인다', () => {
    const next = dragFace(face, handle('brow_l', 'inner'), 3, 5, { ...room, together: true })
    expect(next.eyes[0].brow.at(-1)).toEqual([63, 49])
    expect(next.eyes[1].brow[0]).toEqual([77, 49])
    expect(next.eyes[0].brow[0]).toEqual(face.eyes[0].brow[0])
  })
  it('윗눈꺼풀은 아랫눈꺼풀을 넘지 않고 두 눈이 함께 감긴다', () => {
    const next = dragFace(face, handle('eye_l', 'upper'), 0, 40, room)
    expect(next.eyes.map(({ upper }) => upper[1][1])).toEqual([66, 66])
  })
  it('다문 입은 아래로 끌어야 벌어진다', () => {
    const open = handle('mouth', 'open')
    expect(dragFace(face, open, 0, -4, room)).toBe(face)
    expect(dragFace(face, open, 0, 9, room).mouth.map((line) => line[1])).toEqual([[70, 84], [70, 93]])
  })
  it('볼은 바깥으로 끈 만큼 부풀고 고개는 15도에서 멈춘다', () => {
    expect(dragFace(face, handle('cheek_l', 'puff'), -3, 0, room).puff).toEqual([3, 0])
    expect(dragFace(face, handle('head', 'tilt'), 90, 0, room).head[2]).toBe(15)
  })
  it('누른 자리의 부위를 고른다', () => {
    expect([[50, 58], [50, 41], [70, 83], [22, 24], [46, 77], [5, 130]].map(([x, y]) => partAt(face, [x, y]))).toEqual(['eye_l', 'brow_l', 'mouth', 'ear_l', 'cheek_l', null])
  })
})
