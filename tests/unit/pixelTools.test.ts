import { describe, expect, it } from 'vitest'
import {
  blankGrid,
  clearOutside,
  copyRect,
  fillRect,
  flipRect,
  floodFill,
  linePoints,
  moveRect,
  nearestColor,
  normalizeHex,
  pasteEdits,
  pixelPerfect,
  replaceColor,
  strokeEdits,
  underlayColors,
  withEdits,
  type Grid
} from '../../src/core/methods/pixel/tools'

const A = '#14121a'
const B = '#c0602e'

function gridOf(rows: string[]): Grid {
  const cells = rows.flatMap((r) => [...r].map((c) => (c === 'a' ? A : c === 'b' ? B : null)))
  return { width: rows[0].length, height: rows.length, cells }
}

function rowsOf(grid: Grid): string[] {
  const out: string[] = []
  for (let y = 0; y < grid.height; y++) {
    out.push(grid.cells.slice(y * grid.width, (y + 1) * grid.width).map((c) => (c === A ? 'a' : c === B ? 'b' : '.')).join(''))
  }
  return out
}

describe('pixel tools', () => {
  it('draws an unbroken line and pixel-perfect drops L corners', () => {
    expect(linePoints({ x: 0, y: 0 }, { x: 3, y: 1 })).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 1 },
      { x: 3, y: 1 }
    ])
    const staircase = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 2, y: 2 }
    ]
    expect(pixelPerfect(staircase)).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 2, y: 2 }
    ])
  })

  it('pencil fills gaps between pointer samples and records each cell before', () => {
    const grid = gridOf(['.....', '.....'])
    grid.cells[2] = B
    const edits = strokeEdits(grid, [{ x: 0, y: 0 }, { x: 4, y: 0 }], A)
    expect(edits.map((e) => e.x)).toEqual([0, 1, 2, 3, 4])
    expect(edits.find((e) => e.x === 2)?.before).toBe(B)
    expect(rowsOf(withEdits(grid, edits))).toEqual(['aaaaa', '.....'])
  })

  it('fills only joined cells of the same colour, and stops at the selection', () => {
    const grid = gridOf(['..a..', '..a..', '..a..'])
    expect(rowsOf(withEdits(grid, floodFill(grid, 0, 0, B)))).toEqual(['bba..', 'bba..', 'bba..'])
    expect(rowsOf(withEdits(grid, floodFill(grid, 4, 0, B, { x: 3, y: 0, width: 2, height: 2 })))).toEqual(['..abb', '..abb', '..a..'])
    expect(floodFill(grid, 2, 0, A)).toEqual([])
  })

  it('replaces a colour on the whole layer or inside a rectangle', () => {
    const grid = gridOf(['a.a', 'a.a'])
    expect(rowsOf(withEdits(grid, replaceColor(grid, A, B)))).toEqual(['b.b', 'b.b'])
    expect(rowsOf(withEdits(grid, replaceColor(grid, A, B, { x: 2, y: 0, width: 1, height: 2 })))).toEqual(['a.b', 'a.b'])
  })

  it('moves a selection one cell and refuses to push paint off the canvas', () => {
    const grid = gridOf(['ab..', '....'])
    const moved = moveRect(grid, { x: 0, y: 0, width: 2, height: 1 }, 1, 1)
    expect(moved.ok).toBe(true)
    if (!moved.ok) return
    expect(rowsOf(withEdits(grid, moved.edits))).toEqual(['....', '.ab.'])
    expect(moved.rect).toEqual({ x: 1, y: 1, width: 2, height: 1 })
    expect(moveRect(grid, { x: 0, y: 0, width: 2, height: 1 }, -1, 0)).toMatchObject({ ok: false })
  })

  it('copies and pastes without painting the clip’s transparent cells', () => {
    const grid = gridOf(['a.', '..', 'bb'])
    const clip = copyRect(grid, { x: 0, y: 0, width: 2, height: 1 })
    expect(rowsOf(withEdits(grid, pasteEdits(grid, clip, { x: 0, y: 2 })))).toEqual(['a.', '..', 'ab'])
  })

  it('suggests the nearest palette colour and reads typed colours', () => {
    expect(nearestColor('#96a662', ['#14121a', '#8ea26a', '#e8c45a'])).toBe('#8ea26a')
    expect(normalizeHex('FA0')).toBe('#ffaa00')
    expect(normalizeHex('#12345g')).toBeNull()
    expect(blankGrid(2, 1).cells).toEqual([null, null])
  })

  it('paints from the frontmost opaque underlay, matching the palette and skipping transparent cells', () => {
    const back: Grid = { width: 4, height: 1, cells: ['#96a662', B, null, A] }
    const front: Grid = { width: 4, height: 1, cells: [null, '#bd5f2e', null, null] }
    const source = underlayColors([back, front], [A, B, '#8ea26a'])
    const empty = blankGrid(4, 1)
    const expected = ['#8ea26a', B, null, A]
    expect(withEdits(empty, strokeEdits(empty, [{ x: 0, y: 0 }, { x: 3, y: 0 }], source)).cells).toEqual(expected)
    expect(withEdits(empty, floodFill(empty, 0, 0, source)).cells).toEqual(expected)
    expect(withEdits(empty, fillRect(empty, { x: 0, y: 0, width: 4, height: 1 }, source)).cells).toEqual(expected)
    expect(underlayColors([], [A])(0, 0)).toBeUndefined()
  })

  it('region edits: clear outside, flip each way and fill stay inside their area', () => {
    const grid = gridOf(['ab..', 'a...', '...b'])
    const rect = { x: 0, y: 0, width: 2, height: 2 }
    expect(rowsOf(withEdits(grid, clearOutside(grid, rect)))).toEqual(['ab..', 'a...', '....'])
    expect(rowsOf(withEdits(grid, flipRect(grid, rect, 'x')))).toEqual(['ba..', '.a..', '...b'])
    expect(rowsOf(withEdits(grid, flipRect(grid, rect, 'y')))).toEqual(['a...', 'ab..', '...b'])
    expect(rowsOf(withEdits(grid, fillRect(grid, { x: 1, y: 1, width: 2, height: 1 }, B)))).toEqual(['ab..', 'abb.', '...b'])
    expect(fillRect(grid, { x: 0, y: 0, width: 1, height: 2 }, A)).toEqual([])
  })
})
