import { describe, expect, it } from 'vitest'
import {
  areaCells, areaOf, clearOutside, clearRect, combineAreas, copyRect, fillRect, flipArea, flipRect, floodFill, loopArea, moveRect, pasteEdits,
  replaceColor, sameColorArea, withEdits, type Area, type Grid
} from '../../src/core/methods/pixel/tools'
import { ditherEdits } from '../../src/core/methods/pixel/tools/dither'

const A = '#111111'
const B = '#eeeeee'
const grid = (rows: string[]): Grid => ({ width: rows[0].length, height: rows.length, cells: rows.join('').split('').map((c) => c === 'a' ? A : c === 'b' ? B : null) })
const text = (g: Grid): string[] => Array.from({ length: g.height }, (_, y) => g.cells.slice(y * g.width, (y + 1) * g.width).map((c) => c === A ? 'a' : c === B ? 'b' : '.').join(''))
const shape = (g: Grid, area: Area | null): string[] => {
  const cells = new Set(area ? areaCells(g, area) : [])
  return Array.from({ length: g.height }, (_, y) => Array.from({ length: g.width }, (_, x) => cells.has(y * g.width + x) ? '#' : '.').join(''))
}
const G = grid(['aab.', 'bab.', 'baaa', '....'])

describe('W230 고른 모양', () => {
  it('이어진 같은 색을 고르고 더하고 뺀다', () => {
    const a = sameColorArea(G, { x: 0, y: 0 })
    expect(shape(G, a)).toEqual(['##..', '.#..', '.###', '....'])
    const more = combineAreas(G, a, sameColorArea(G, { x: 0, y: 1 }), 'add')
    expect(shape(G, more)).toEqual(['##..', '##..', '####', '....'])
    expect(shape(G, combineAreas(G, more, { x: 0, y: 0, width: 1, height: 4 }, 'subtract'))).toEqual(['.#..', '.#..', '.###', '....'])
    expect(combineAreas(G, a, a, 'subtract')).toBeNull()
    expect(combineAreas(G, null, a, 'subtract')).toBeNull()
    expect(combineAreas(G, null, a, 'add')).toEqual(a)
  })

  it('둘러 그린 선과 그 안을 고르고, 꽉 찬 사각형이면 칸 표시를 두지 않는다', () => {
    const size = { width: 6, height: 6 }
    expect(shape({ ...size, cells: [] }, loopArea(size, [{ x: 2, y: 0 }, { x: 4, y: 2 }, { x: 2, y: 4 }, { x: 0, y: 2 }])))
      .toEqual(['..#...', '.###..', '#####.', '.###..', '..#...', '......'])
    expect(loopArea(size, [{ x: 1, y: 1 }, { x: 3, y: 1 }, { x: 3, y: 3 }, { x: 1, y: 3 }])).toEqual({ x: 1, y: 1, width: 3, height: 3 })
    expect(loopArea(size, [{ x: -3, y: -3 }])).toBeNull()
    expect(areaOf(size, new Set([7]))).toEqual({ x: 1, y: 1, width: 1, height: 1 })
  })

  it('지우기, 채우기, 색 바꾸기, 섞기는 고른 칸만 바꾼다', () => {
    const area = sameColorArea(G, { x: 0, y: 0 })!
    const chosen = new Set(areaCells(G, area))
    const wide = combineAreas(G, area, sameColorArea(G, { x: 0, y: 1 }), 'add')!
    const outside = new Set(areaCells(G, wide))
    expect(text(withEdits(G, clearRect(G, area)))).toEqual(['..b.', 'b.b.', 'b...', '....'])
    expect(text(withEdits(G, clearOutside(G, area)))).toEqual(['aa..', '.a..', '.aaa', '....'])
    for (const edits of [fillRect(G, area, B), replaceColor(G, A, B, area), floodFill(G, 1, 1, B, area)]) expect(edits.map(({ x, y }) => y * 4 + x).every((i) => chosen.has(i))).toBe(true)
    expect(floodFill(G, 2, 0, A, area)).toEqual([])
    const mixed = ditherEdits(G, wide, [A, B], 4, 'check')
    expect(mixed.every(({ x, y }) => outside.has(y * 4 + x))).toBe(true)
  })

  it('복사해 붙이기, 옮기기, 뒤집기는 고른 칸만 나른다', () => {
    const area = sameColorArea(G, { x: 0, y: 1 })!
    expect(shape(G, area)).toEqual(['....', '#...', '#...', '....'])
    const ell = sameColorArea(G, { x: 0, y: 0 })!
    const clip = copyRect(G, ell)
    expect(clip.cells.filter(Boolean)).toHaveLength(6)
    expect(clip.cells.filter((c) => c === B)).toHaveLength(0)
    expect(pasteEdits(grid(['....', '....', '....', '....']), clip)).toHaveLength(6)
    const moved = moveRect(G, ell, 0, 1)
    if (!moved.ok) throw new Error(moved.reason)
    expect(text(withEdits(G, moved.edits))).toEqual(['..b.', 'aab.', 'ba..', '.aaa'])
    expect(shape(G, moved.rect)).toEqual(['....', '##..', '.#..', '.###'])
    expect(text(withEdits(G, flipRect(G, ell, 'x')))).toEqual(['..aa', 'b.a.', 'aaa.', '....'])
    expect(shape(G, flipArea(ell, 'x'))).toEqual(['..##', '..#.', '###.', '....'])
    expect(shape(G, flipArea(ell, 'y'))).toEqual(['.###', '.#..', '##..', '....'])
  })
})
