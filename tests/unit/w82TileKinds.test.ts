import { describe, expect, it } from 'vitest'
import {
  confirmedDesign, filledCells, goalBoxOf, markedPiece, marksOf, roomCutAt, targetOf, wallPieces, wallSheetPicture
} from '../../src/renderer/workspace/tiles/tileKindViews'
import type { StageCheck, StageView } from '../../src/shared/stages'
import type { TileKindSettings } from '../../src/shared/tileKinds'

// W82 Tfix3: the rules behind the tile kind boards (Tkind review).
describe('W82 Tfix3 타일 판 규칙', () => {
  it('결과 없음 틀: 16 px 재질도 두 줄이 들어가는 240 이상, 큰 목표는 520 × 440 안에서 비율 유지', () => {
    const material: TileKindSettings = { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } }
    const goal = targetOf(material)
    expect(goal).toEqual({ width: 16, height: 16, columns: 1, rows: 1 })
    expect(goalBoxOf(goal)).toEqual({ width: 240, height: 240 })
    const big = goalBoxOf({ width: 608, height: 448 })
    expect(big.width).toBeLessThanOrEqual(520)
    expect(big.height).toBeLessThanOrEqual(440)
    expect(Math.abs(big.width / big.height - 608 / 448)).toBeLessThan(0.01)
  })

  it('견본 방 쓰임: 연결 쌍을 보는 동안은 저장된 배치, 아니면 칸 배치로 바꾼 조각', () => {
    const placements = [{ x: 0, y: 0, cut: 'a' }, { x: 16, y: 0, cut: 'b' }]
    const placed = { 1: 'a' }
    const uses = (saved: boolean) => placements.filter((_, i) => roomCutAt(placements, placed, i, saved) === 'a').length
    expect(uses(false)).toBe(2)
    expect(uses(true)).toBe(1)
  })

  it('벽 막힘 안내의 그림: 받기 전 결과가 있으면 그 결과, 아니면 작업본(손질 중 후보)', () => {
    const pictures = { resultPicture: 'new-run', checkPicture: undefined, cutPicture: 'old-mended-draft' }
    expect(wallSheetPicture({ resultShown: true, ...pictures })).toBe('new-run')
    expect(wallSheetPicture({ resultShown: true, ...pictures, checkPicture: 'checked' })).toBe('checked')
    expect(wallSheetPicture({ resultShown: false, ...pictures })).toBe('old-mended-draft')
  })

  it('메운 칸: 투명했다가 칠해진 칸만 세고, 색만 바뀐 칸은 세지 않음', () => {
    const before = new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 0, 9, 9, 9, 255, 1, 1, 1, 255])
    const after = new Uint8ClampedArray([5, 5, 5, 255, 5, 5, 5, 255, 7, 7, 7, 255, 1, 1, 1, 255])
    expect(filledCells(before, after)).toBe(2)
    expect(filledCells(after, after)).toBe(0)
  })

  it('실패한 실행의 시안: 확정한 시안이고, 그 뒤에 고르기만 한 시안이 아님', () => {
    const candidate = (id: string, number: number) => ({ id, number, preview: `${id}.png` })
    const stage = { design: { candidates: [candidate('c1', 1), candidate('c2', 2)], pickedId: 'c2' },
      versions: [{ version: 1, candidateId: 'c1' }] } as unknown as Pick<StageView, 'design' | 'versions'>
    expect(confirmedDesign(stage)?.number).toBe(1)
    expect(confirmedDesign({ ...stage, versions: [] })).toBeUndefined()
  })

  it('벽 막힘 조각: 빨간 칸이 가장 많이 든 조각', () => {
    const wall: TileKindSettings = { kind: 'wall', wall: { view: 'quarter', tileSize: 16, height: 1, layout: 6, actor: null } }
    const pieces = wallPieces(wall)
    expect(pieces).toHaveLength(6)
    const at = pieces[2]
    const check = { areas: undefined, cells: [{ x: at.x + 3, y: at.y + 12 }, { x: at.x + 4, y: at.y + 12 }, { x: pieces[0].x, y: pieces[0].y }] } as unknown as StageCheck
    expect(markedPiece(pieces, marksOf(check))).toBe(2)
    expect(markedPiece(pieces, [])).toBe(-1)
  })
})
