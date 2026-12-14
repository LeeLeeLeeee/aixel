import { describe, expect, it } from 'vitest'
import { comparePixelMerge, overlapCellKey, pixelOverlapPicks, resolvePixelMerge, type PixelMergeGrid } from '../../src/shared/pixelMerge'

const plane = { frameId: 'front', layerId: 'paint' }
const red = '#ff0000'
const blue = '#0000ff'
const green = '#00ff00'
const grid = (cells: PixelMergeGrid['cells']): PixelMergeGrid => ({ width: 3, height: 2, cells })

describe('pixel task three-way merge', () => {
  it('only reports collisions when both changed to different colors, including erasures', () => {
    const base = grid([red, red, red, red, red, null])
    const ai = grid([red, null, red, blue, blue, green])
    const mine = grid([red, red, null, blue, null, blue])
    const merge = comparePixelMerge(plane, base, ai, mine)
    expect(merge).toEqual({
      aiCells: [{ ...plane, x: 1, y: 0, base: red, ai: null }],
      mineCount: 1,
      overlaps: [
        { ...plane, x: 1, y: 1, base: red, ai: blue, mine: null },
        { ...plane, x: 2, y: 1, base: null, ai: green, mine: blue }
      ]
    })
    if (!merge) throw new Error('Expected a compatible grid')
    const [erased, colored] = merge.overlaps
    expect(resolvePixelMerge(merge)).toEqual([{ ...plane, x: 1, y: 0, before: red, after: null }])
    expect(resolvePixelMerge(merge, pixelOverlapPicks(merge.overlaps, new Map([[overlapCellKey(erased), 'ai']])))).toEqual([
      { ...plane, x: 1, y: 0, before: red, after: null },
      { ...plane, x: 1, y: 1, before: null, after: blue }
    ])
    expect(resolvePixelMerge(merge, pixelOverlapPicks(merge.overlaps, 'ai'))).toContainEqual({
      ...plane, x: colored.x, y: colored.y, before: blue, after: green
    })
  })

  it('keeps layer and frame separate when resolving picks at the same coordinates', () => {
    const base = grid([red, red, red, red, red, red])
    const ai = grid([null, red, red, red, red, red])
    const mine = grid([blue, red, red, red, red, red])
    const front = comparePixelMerge(plane, base, ai, mine)
    const side = comparePixelMerge({ ...plane, frameId: 'side' }, base, ai, mine)
    const shade = comparePixelMerge({ ...plane, layerId: 'shade' }, base, ai, mine)
    if (!front || !side || !shade) throw new Error('Expected compatible grids')
    const picks = pixelOverlapPicks([...front.overlaps, ...side.overlaps, ...shade.overlaps],
      new Map([[overlapCellKey(front.overlaps[0]), 'ai']]))
    expect(picks.map((pick) => pick.keep)).toEqual(['ai', 'mine', 'mine'])
    expect(resolvePixelMerge(front, picks)).toEqual([{ ...plane, x: 0, y: 0, before: blue, after: null }])
    expect(resolvePixelMerge(side, picks)).toEqual([])
    expect(resolvePixelMerge(shade, picks)).toEqual([])
  })

  it('blocks differently sized grids and incomplete grids', () => {
    const base = grid([null, null, null, null, null, null])
    expect(comparePixelMerge(plane, base, { ...base, width: 2, height: 3 }, base)).toBeNull()
    expect(comparePixelMerge(plane, base, base, grid([red]))).toBeNull()
  })
})
