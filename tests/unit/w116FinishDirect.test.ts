import { describe, expect, it } from 'vitest'
import { defaultPoseCut, measurePose, poseDepth, tipZone, toPainted } from '../../src/renderer/workspace/assets/poseMeasure'
import { draggedSize, floorCorners } from '../../src/renderer/workspace/assets/propEdges'
import { rebase, withChange, withUndo, type FinishStep } from '../../src/renderer/workspace/assets/useFinishQueue'
import type { CellPoint } from '../../src/shared/stages'

it('손에서 무기 아래 끝까지 발밑을 넘은 칸만 세고 가장 덜 묻히는 동작을 고른다', () => {
  expect(poseDepth(40, 20, 40, 60)).toBe(0)
  expect(poseDepth(43, 20, 40, 60)).toBe(3)
  expect(defaultPoseCut([])).toBe(0)
  expect(defaultPoseCut([{ motion: '웅크림', depth: 6 }, { motion: '듣기', depth: 2 }])).toBe(1)
  expect(defaultPoseCut([0, 0, 0, 0].map((depth, i) => ({ motion: i < 3 ? '꽂기' : '듣기', depth })))).toBe(1)
})

const row = ({ x, y }: CellPoint): boolean => y === 8 && x >= 2 && x <= 12

describe('W116 자세의 두 점', () => {
  it('자동 검사와 같은 기준으로 각도와 길이를 말한다', () => {
    const grip = { x: 3, y: 8 }
    expect(measurePose({ grip, tip: { x: 12, y: 8 } }, 0, 9, row)).toEqual({ problem: null, angle: '0° · 기준 0°', length: '9.0px · 아이콘 9.0px' })
    expect(measurePose({ grip, tip: { x: 12, y: 8 } }, 10, 9, row).problem).toBeNull()
    expect(measurePose({ grip, tip: { x: 12, y: 8 } }, 11, 9, row).problem).toBe('각도가 벗어남')
    expect(measurePose({ grip, tip: { x: 10, y: 8 } }, 0, 9, row).problem).toBeNull()
    expect(measurePose({ grip, tip: { x: 9, y: 8 } }, 0, 9, row).problem).toBe('길이가 벗어남')
    expect(measurePose({ grip, tip: { x: 9, y: 8 } }, 0, null, row).problem).toBeNull()
    expect(measurePose({ grip, tip: { x: 12, y: 7 } }, 0, 9, row).problem).toBe('빈 칸 위의 점')
    expect(measurePose({ grip, tip: grip }, 0, 9, row).problem).toBe('두 점이 같은 칸')
    expect(measurePose({ grip, tip: null }, -45, 9, row)).toMatchObject({ problem: '끝점 없음', angle: '기준 −45°' })
    // The two angles are compared across ±180°.
    expect(measurePose({ grip: { x: 12, y: 8 }, tip: { x: 3, y: 8 } }, -175, 9, row).problem).toBeNull()
  })

  it('놓은 점은 바로 옆의 칠한 칸에 붙고, 옆에 없으면 놓은 자리에 남는다', () => {
    expect(toPainted({ x: 5, y: 8 }, row)).toEqual({ x: 5, y: 8 })
    expect(toPainted({ x: 5, y: 7 }, row)).toEqual({ x: 5, y: 8 })
    expect(toPainted({ x: 13, y: 9 }, row)).toEqual({ x: 12, y: 8 })
    expect(toPainted({ x: 5, y: 5 }, row)).toEqual({ x: 5, y: 5 })
    expect(tipZone({ x: 3, y: 8 }, 0, 9)).toMatch(/^M10\.394 7\.284A7 7 0 0 0 10\.394 9\.716|^M10\.394 9\.716A7 7 0 0 0 10\.394 7\.284/)
  })
})

describe('W116 그림판 변 끌기', () => {
  const from = { cols: 2, rows: 1, heightAllowance: 1 }
  it('옆에서 본 그림판은 끈 변의 쪽으로 칸이 늘고 준다', () => {
    expect(draggedSize(from, 'left', -20, 0, 16, false, false)).toEqual({ size: { ...from, cols: 3 }, side: 'left' })
    expect(draggedSize(from, 'right', 20, 0, 16, false, false)).toEqual({ size: { ...from, cols: 3 }, side: 'right' })
    expect(draggedSize(from, 'right', 32, 0, 16, false, true)).toEqual({ size: { ...from, cols: 4 }, side: 'both' })
    expect(draggedSize(from, 'up', 0, -32, 16, false, false)).toEqual({ size: { ...from, heightAllowance: 3 }, side: null })
    expect(draggedSize(from, 'rows', 0, -16, 16, false, false)).toEqual({ size: { ...from, rows: 2 }, side: null })
    expect(draggedSize(from, 'right', -200, 0, 16, false, false).size.cols).toBe(1)
    expect(draggedSize(from, 'up', 0, 200, 16, false, false).size.heightAllowance).toBe(0)
    expect(draggedSize(from, 'up', 0, -999, 16, false, false).size.heightAllowance).toBe(8)
  })

  it('쿼터뷰는 바닥 마름모의 위쪽 두 변을 바깥으로 끈다', () => {
    // One cell along the columns' edge is half a tile left and a quarter tile up.
    expect(draggedSize(from, 'cols', -8, -4, 16, true, false)).toEqual({ size: { ...from, cols: 3 }, side: 'left' })
    expect(draggedSize(from, 'rows', 8, -4, 16, true, false)).toEqual({ size: { ...from, rows: 2 }, side: 'right' })
    expect(draggedSize(from, 'rows', 16, -8, 16, true, true)).toEqual({ size: { ...from, rows: 3 }, side: 'both' })
    expect(floorCorners(from, 16, true)).toEqual([[8, 16], [24, 24], [16, 28], [0, 20]])
    expect(floorCorners(from, 16, false)).toEqual([[0, 16], [32, 16], [32, 32], [0, 32]])
  })
})

describe('W116 저장하는 사이의 입력', () => {
  it('바뀐 칸만 다른 값 위에 옮긴다', () => {
    const from = { anchor: { x: 8, y: 8 }, loop: true }
    expect(rebase(from, { ...from, loop: false }, { anchor: { x: 1, y: 2 }, loop: true }, false)).toEqual({ anchor: { x: 1, y: 2 }, loop: false })
    // An arrow key moves by one from wherever the value is; a drag puts it where it was dropped.
    const to = { ...from, anchor: { x: 8, y: 7 } }
    expect(rebase(from, to, { ...from, anchor: { x: 1, y: 2 } }, true)).toEqual({ anchor: { x: 1, y: 1 }, loop: true })
    expect(rebase(from, to, { ...from, anchor: { x: 1, y: 2 } }, false)).toEqual({ anchor: { x: 1, y: 7 }, loop: true })
    expect(rebase({ at: { x: 1 } }, { at: null }, { at: { x: 5 } }, true)).toEqual({ at: null })
    expect(rebase({ at: null }, { at: { x: 1 } }, { at: null }, true)).toEqual({ at: { x: 1 } })
    expect(rebase({ grip: 1, hold: 'left' }, { grip: 1 }, { grip: 2, hold: 'left' }, false)).toEqual({ grip: 2 })
  })

  it('보내지 않은 방향키만 합치고, 되돌리기는 기다리는 것을 먼저 뺀다', () => {
    const key = (from: number, to: number) => ({ from, to, relative: true })
    const drop = { from: 3, to: 9, relative: false }
    const first = withChange([], 0, key(0, 1))
    // The first is being sent: it stays as it is.
    const two = withChange(first, 1, key(1, 2))
    expect(two).toEqual([key(0, 1), key(1, 2)])
    expect(withChange(two, 1, key(2, 3))).toEqual([key(0, 1), key(1, 3)])
    const dropped = withChange(two, 1, drop)
    expect(dropped).toEqual([key(0, 1), key(1, 2), drop])
    expect(withUndo(dropped, 1)).toEqual(two)
    expect(withUndo(first, 1)).toEqual([key(0, 1), 'undo'])
    const undone: FinishStep[] = ['undo']
    expect(withUndo(undone, 0)).toEqual(['undo', 'undo'])
    expect(withChange(undone, 0, key(2, 3))).toEqual(['undo', key(2, 3)])
  })
})
