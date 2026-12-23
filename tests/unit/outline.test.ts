import { describe, expect, it } from 'vitest'
import { editsFor, outlineEdits, withEdits, type Grid, type OutlineOptions } from '../../src/core/methods/pixel/tools'
import { blankGrid } from './helpers'

const INK = '#202020'
const SHADE = '#808080'
const FILL = '#cccccc'
const options: OutlineOptions = { palette: [INK, SHADE, FILL], color: INK, neighbors: 4 }
const point = (x: number, y: number, color = FILL) => ({ x, y, color })
const draw = (grid: Grid, points: ReturnType<typeof point>[]) => withEdits(grid, editsFor(grid, points))
const coordinates = (edits: ReturnType<typeof outlineEdits>) => edits.map(({ x, y }) => `${x},${y}`).sort()

describe('outlineEdits', () => {
  it('draws one exterior cell with the chosen palette color and distinguishes corners', () => {
    const grid = draw(blankGrid(5, 5), [point(2, 2)])
    const four = outlineEdits(grid, options)
    expect(coordinates(four)).toEqual(['1,2', '2,1', '2,3', '3,2'])
    expect(four.every(({ before, after }) => before === null && after === INK)).toBe(true)
    expect(outlineEdits(grid, { ...options, neighbors: 8 })).toHaveLength(8)
    expect(outlineEdits(grid, { ...options, color: '#000000' })).toEqual([])
  })

  it('uses the neighboring fill shade and does not add a second ring', () => {
    const grid = draw(blankGrid(8, 5), [point(2, 2), point(5, 2, SHADE)])
    const auto: OutlineOptions = { ...options, color: null, neighbors: 8 }
    const edits = outlineEdits(grid, auto)
    expect(edits.filter(({ x }) => x < 4)).toHaveLength(8)
    expect(edits.filter(({ x }) => x < 4).every(({ after }) => after === SHADE)).toBe(true)
    expect(edits.filter(({ x }) => x >= 4)).toHaveLength(8)
    expect(edits.filter(({ x }) => x >= 4).every(({ after }) => after === INK)).toBe(true)
    expect(outlineEdits(withEdits(grid, edits), auto)).toEqual([])
    expect(outlineEdits(withEdits(grid, edits), { ...auto, color: INK })).toEqual([])
  })

  it('recognizes existing ink and leaves holes and pixels outside the selection alone', () => {
    const ring = Array.from({ length: 9 }, (_, i) => point(i % 3 + 2, Math.floor(i / 3) + 2)).filter(({ x, y }) => x !== 3 || y !== 3)
    const grid = draw(blankGrid(7, 7), [...ring, point(3, 1, INK)])
    const edits = outlineEdits(grid, { ...options, rect: { x: 2, y: 1, width: 4, height: 4 } })
    expect(coordinates(edits)).toEqual(['5,2', '5,3', '5,4'])
    const noShade = draw(blankGrid(3, 3), [point(1, 1, INK)])
    expect(outlineEdits(noShade, { ...options, color: null })).toEqual([])
  })

  it('can shade the selected side of a part seam without painting another part', () => {
    const grid = draw(blankGrid(8, 7), Array.from({ length: 15 }, (_, i) => point(i % 3 + 1, Math.floor(i / 3) + 1)))
    const otherParts = grid.cells.map((_, i) => i % 8 === 4 && i >= 8 && i < 48)
    const outside = { ...options, color: null, otherParts }
    expect(outlineEdits(grid, outside).some(({ x }) => x >= 3)).toBe(true)
    expect(outlineEdits(grid, outside).every(({ before }) => before === null)).toBe(true)
    const all = { ...outside, includeBoundaries: true }
    const edits = outlineEdits(grid, all)
    expect(coordinates(edits.filter(({ before }) => before !== null))).toEqual(['3,2', '3,3', '3,4'])
    expect(edits.every(({ x, y }) => !otherParts[y * grid.width + x])).toBe(true)
    expect(outlineEdits(withEdits(grid, edits), all)).toEqual([])
  })
})
