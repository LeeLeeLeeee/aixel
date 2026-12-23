import { describe, expect, it } from 'vitest'
import { ditherEdits, ditherPairEdges } from '../../src/core/methods/pixel/tools/dither'
import { cellAt, type Grid } from '../../src/core/methods/pixel/tools/grid'

const DARK = '#282030'
const LIGHT = '#906080'
const BLUE = '#344260'
const pair = [DARK, LIGHT] as const

function boundary(): Grid {
  const width = 12, height = 10
  return { width, height, cells: Array.from({ length: width * height }, (_, i) => i % width < 6 ? DARK : LIGHT) }
}

describe('two-colour dithering', () => {
  it('orders palette pairs by how many edges they share inside the selection', () => {
    const grid = boundary()
    grid.cells[2 * grid.width + 2] = BLUE
    grid.cells[2 * grid.width + 3] = '#ffffff'
    const rect = { x: 1, y: 1, width: 10, height: 8 }
    expect(ditherPairEdges(grid, rect, [DARK, LIGHT, BLUE]).map((entry) => entry.pair)).toEqual([pair, [DARK, BLUE]])
    expect(ditherPairEdges(grid, { x: 5, y: 1, width: 1, height: 8 }, [DARK, LIGHT])).toEqual([])
    const alt = ditherEdits(grid, rect, [DARK, BLUE], 2, 'check')
    expect(alt.length).toBeGreaterThan(0)
    expect(alt.every(({ before, after }) => before !== LIGHT && after !== LIGHT && before !== '#ffffff')).toBe(true)
  })

  it('extends from the contact on both sides and keeps a 50% checker on either side', () => {
    const grid = boundary()
    const rect = { x: 1, y: 1, width: 10, height: 8 }
    for (const width of [1, 2, 3, 4]) {
      const edits = ditherEdits(grid, rect, pair, width, 'check')
      expect(edits).toHaveLength(2 * width * rect.height)
      expect(edits.every(({ x, y, before, after }) =>
        x >= 6 - width && x < 6 + width && y >= 1 && y <= 8 &&
        before === cellAt(grid, x, y) && pair.some((color) => color === after))).toBe(true)
      expect(edits.filter(({ x, before, after }) => x < 6 && before !== after)).toHaveLength(width * rect.height / 2)
      expect(edits.filter(({ x, before, after }) => x >= 6 && before !== after)).toHaveLength(width * rect.height / 2)
    }
  })

  it('keeps three quarters of each outer band and mixes half of each inner band', () => {
    const edits = ditherEdits(boundary(), { x: 1, y: 1, width: 10, height: 8 }, pair, 4, 'steps')
    const bands = [[2, 3], [4, 5], [6, 7], [8, 9]]
    expect(bands.map((xs) => edits.filter(({ x, after }) => xs.includes(x) && after === DARK).length)).toEqual([12, 8, 8, 4])
  })

  it('protects transparent edges and respects a per-cell editing limit', () => {
    const grid = boundary()
    grid.cells[5 * grid.width + 4] = null
    const rect = { x: 0, y: 0, width: grid.width, height: grid.height }
    const edits = ditherEdits(grid, rect, pair, 4, 'check', (x) => x < 6)
    expect(edits.length).toBeGreaterThan(0)
    expect(edits.every(({ x, y }) =>
      x < 6 && y > 0 && y < grid.height - 1 && (Math.abs(x - 4) > 1 || Math.abs(y - 5) > 1))).toBe(true)
    const diagonal: Grid = { width: 2, height: 2, cells: [DARK, null, null, LIGHT] }
    expect(ditherPairEdges(diagonal, { x: 0, y: 0, width: 2, height: 2 }, pair)).toEqual([])
  })
})
