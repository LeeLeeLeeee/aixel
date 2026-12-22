import { describe, expect, it } from 'vitest'
import { measurePose, tipZone, toPainted } from '../../src/renderer/workspace/assets/poseMeasure'
import { draggedSize, floorCorners } from '../../src/renderer/workspace/assets/propEdges'
import type { CellPoint } from '../../src/shared/stages'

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
