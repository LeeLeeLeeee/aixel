import { describe, expect, it } from 'vitest'
import { editsFor, finishEdits, outlineEdits, withEdits, type FinishSettings, type Grid } from '../../src/core/methods/pixel/tools'
import { blankGrid } from './helpers'

const INK = '#202020'
const SHADE = '#808080'
const FILL = '#cccccc'
const palette = [INK, SHADE, FILL]
const none: FinishSettings = { outline: false, shade: false, antialias: false }

function picture(rows: string[]): Grid {
  const grid = blankGrid(rows[0].length, rows.length)
  const colors: Record<string, string> = { '#': INK, s: SHADE, m: '#a6a6a6', f: FILL, g: '#88aa44', d: '#445522' }
  return withEdits(grid, editsFor(grid, rows.flatMap((row, y) => [...row].flatMap((char, x) => colors[char] ? [{ x, y, color: colors[char] }] : []))))
}

const byCell = (edits: ReturnType<typeof finishEdits>) => Object.fromEntries(edits.map(({ x, y, after }) => [`${x},${y}`, after]))

describe('finishEdits', () => {
  it('uses the existing outline rule, leaves the input intact and honors the selection', () => {
    const grid = picture(['.......', '.......', '..ff...', '..ff...', '.......'])
    const before = [...grid.cells]
    const scope = { rect: { x: 1, y: 1, width: 4, height: 3 } }
    const settings: FinishSettings = { ...none, outline: { neighbors: 8, color: 'auto' } }
    expect(byCell(finishEdits(grid, palette, settings, scope))).toEqual(byCell(outlineEdits(grid, { ...scope, palette, neighbors: 8, color: null })))
    expect(grid.cells).toEqual(before)
    expect(finishEdits(grid, palette, none)).toEqual([])
  })

  it('shades lit silhouette edges from their inward fill and keeps the opposite side darkest', () => {
    const grid = picture(['.....', '.###.', '.#f#.', '.###.', '.....'])
    const left = byCell(finishEdits(grid, palette, { ...none, shade: { light: 'top-left' } }))
    const right = byCell(finishEdits(grid, palette, { ...none, shade: { light: 'top-right' } }))
    expect(left).toEqual({ '2,1': SHADE, '1,2': SHADE })
    expect(right).toEqual({ '2,1': SHADE, '3,2': SHADE })
  })

  it('keeps a newly drawn automatic outline darkest on the side away from the light', () => {
    const grid = picture(['.......', '.......', '..fff..', '..fff..', '..fff..', '.......', '.......'])
    const settings: FinishSettings = { ...none, outline: { neighbors: 4, color: 'auto' }, shade: { light: 'top-left' } }
    const result = byCell(finishEdits(grid, palette, settings))
    expect(result['3,1']).toBe(SHADE)
    expect(result['1,3']).toBe(SHADE)
    expect(result['3,5']).toBe(INK)
    expect(result['5,3']).toBe(INK)
  })

  it('preserves covered cells and limits changes to the selected rectangle', () => {
    const grid = picture(['.....', '.###.', '.#f#.', '.###.', '.....'])
    const otherParts = grid.cells.map((_, at) => at === 1 + 2 * grid.width)
    const result = finishEdits(grid, palette, { ...none, shade: { light: 'top-left' } }, { otherParts, rect: { x: 0, y: 1, width: 3, height: 2 } })
    expect(byCell(result)).toEqual({ '2,1': SHADE })
    expect(result.every(({ x, y }) => !otherParts[y * grid.width + x])).toBe(true)
  })

  it('puts an intermediate palette color inside a one-cell stair, at the long end only', () => {
    const grid = picture(['..........', '.###......', '.#ff##....', '.#ffff##..', '.########.', '..........'])
    const edits = finishEdits(grid, palette, { ...none, antialias: { minRun: 2 } })
    expect(byCell(edits)['3,2']).toBe(SHADE)
    expect(edits.every(({ before, after }) => before === FILL && after === SHADE)).toBe(true)
    expect(finishEdits(grid, [INK, FILL], { ...none, antialias: { minRun: 2 } })).toEqual([])
    expect(finishEdits(grid, palette, { ...none, antialias: { minRun: 20 } })).toEqual([])
  })

  it('skips an intermediate palette color farther from the midpoint than an endpoint', () => {
    const ink = '#974123', fill = '#ffb46a'
    const colors: Record<string, string> = { '#': ink, f: fill }
    const rows = ['..........', '.###......', '.#ff##....', '.#ffff##..', '.########.', '..........']
    const empty = blankGrid(rows[0].length, rows.length)
    const grid = withEdits(empty, editsFor(empty, rows.flatMap((row, y) => [...row].flatMap((char, x) => colors[char] ? [{ x, y, color: colors[char] }] : []))))
    const settings: FinishSettings = { ...none, antialias: { minRun: 2 } }
    // The fill may no longer be in the current palette; gray is nearer than ink, but farther than fill.
    expect(finishEdits(grid, [ink, '#919191'], settings)).toEqual([])
    expect(byCell(finishEdits(grid, [ink, '#cb7b47'], settings))['3,2']).toBe('#cb7b47')
  })

  it('handles mirrored and vertical stairs and respects the target scope', () => {
    const rows = ['..........', '.###......', '.#ff##....', '.#ffff##..', '.########.', '..........']
    const aa: FinishSettings = { ...none, antialias: { minRun: 2 } }
    const mirror = picture(rows.map((row) => [...row].reverse().join('')))
    const vertical = picture([...rows[0]].map((_, x) => rows.map((row) => row[x]).join('')))
    expect(byCell(finishEdits(mirror, palette, aa))['6,2']).toBe(SHADE)
    expect(byCell(finishEdits(vertical, palette, aa))['2,3']).toBe(SHADE)
    const grid = picture(rows)
    const rect = { x: 3, y: 2, width: 1, height: 1 }
    expect(byCell(finishEdits(grid, palette, aa, { rect }))).toEqual({ '3,2': SHADE })
    const finished = withEdits(grid, finishEdits(grid, palette, aa, { rect }))
    expect(finishEdits(finished, palette, aa, { rect })).toEqual([])
    const otherParts = grid.cells.map((_, at) => at === 3 + 2 * grid.width)
    expect(finishEdits(grid, palette, aa, { rect, otherParts })).toEqual([])
  })

  it('blends against the shaded outline when both effects are enabled', () => {
    const grid = picture(['..........', '.###......', '.#ff##....', '.#ffff##..', '.########.', '..........'])
    const colors = [INK, SHADE, '#a6a6a6', FILL]
    const settings: FinishSettings = { ...none, shade: { light: 'top-right' }, antialias: { minRun: 2 } }
    const edits = byCell(finishEdits(grid, colors, settings))
    expect(edits['3,1']).toBe(SHADE)
    expect(edits['3,2']).toBe('#a6a6a6')
  })

  it('keeps the existing option for outlining selected part seams', () => {
    const grid = picture(['........', '.fff....', '.fff....', '.fff....', '.fff....', '.fff....', '........'])
    const otherParts = grid.cells.map((_, at) => at % grid.width === 4 && at >= 8 && at < 48)
    const scope = { otherParts, includeBoundaries: true }
    const settings: FinishSettings = { ...none, outline: { neighbors: 4, color: 'auto' } }
    const edits = finishEdits(grid, palette, settings, scope)
    expect(edits.filter(({ before }) => before !== null).map(({ x, y }) => `${x},${y}`)).toEqual(['3,2', '3,3', '3,4'])
    expect(edits.every(({ x, y }) => !otherParts[y * grid.width + x])).toBe(true)
    const finished = withEdits(grid, edits)
    expect(finishEdits(finished, palette, settings, scope)).toEqual([])
  })

  it('runs the effects in order and consolidates every changed cell into one original-to-final edit', () => {
    const grid = picture(['.......', '.......', '..fff..', '..fff..', '..fff..', '.......'])
    const settings: FinishSettings = { outline: { neighbors: 4, color: INK }, shade: { light: 'top-left' }, antialias: { minRun: 2 } }
    const edits = finishEdits(grid, palette, settings)
    expect(byCell(edits)['3,1']).toBe(SHADE)
    expect(new Set(edits.map(({ x, y }) => `${x},${y}`)).size).toBe(edits.length)
    expect(edits.every(({ x, y, before, after }) => before === grid.cells[y * grid.width + x] && before !== after && after !== null && palette.includes(after))).toBe(true)
    expect(finishEdits(grid, palette, settings)).toEqual(edits)
  })

  it('does not change a finished picture when the same effects are applied again', () => {
    const colors = [INK, SHADE, '#a6a6a6', FILL, '#88aa44', '#445522']
    const pictures = [
      ['............', '....ffff....', '..ffffffff..', '.ffffffffff.', '.fffggggfff.', '..ffffffff..', '...ffffff...', '............'],
      ['..........', '..........', '...ffffg..', '..gggfgf..', '..ffffff..', '..ffgfff..', '..ffffff..', '...fffg...', '..........', '..........'],
      ['..........', '.###......', '.#ff##....', '.#ffff##..', '.########.', '..........'],
      ['..........', '.f........', '.ff.......', '.fff......', '.ffff.....', '.fffff....', '.ffffff...', '..........']
    ]
    const effects: FinishSettings[] = [
      { ...none, shade: { light: 'top-left' } },
      { ...none, antialias: { minRun: 2 } },
      ...(['auto', INK] as const).flatMap((color) =>
        ([4, 8] as const).flatMap((neighbors) =>
          (['top-left', 'top-right'] as const).map((light) => ({
            outline: { neighbors, color }, shade: { light }, antialias: { minRun: 2 }
          }))))
    ]
    for (const rows of pictures) for (const settings of effects) {
      const original = picture(rows)
      const finished = withEdits(original, finishEdits(original, colors, settings))
      expect(finishEdits(finished, colors, settings), JSON.stringify({ rows, settings })).toEqual([])
    }
  })

  it('settles changing rim recognition for small and disconnected color regions', () => {
    const colors: Record<string, string> = {
      A: '#101010', B: '#404040', C: '#707070', D: '#a0a0a0', E: '#d0d0d0', F: '#e05020', G: '#606020'
    }
    const cases: { rows: string[]; settings: FinishSettings }[] = [
      {
        rows: ['........', '........', '...AB...', '...D....', '........', '........', '........', '........'],
        settings: { ...none, shade: { light: 'top-left' } }
      },
      {
        rows: ['........', '.....AB.', '......G.', '........', '....F...', '........', '........', '........'],
        settings: { outline: { neighbors: 4, color: 'auto' }, shade: { light: 'top-left' }, antialias: { minRun: 2 } }
      },
      {
        rows: ['........', '........', '........', '........', '..D.....', '......B.', '....DC..', '........'],
        settings: { outline: { neighbors: 8, color: colors.A }, shade: { light: 'top-right' }, antialias: { minRun: 2 } }
      }
    ]
    for (const { rows, settings } of cases) {
      const empty = blankGrid(rows[0].length, rows.length)
      const original = withEdits(empty, editsFor(empty, rows.flatMap((row, y) => [...row].flatMap((char, x) => colors[char] ? [{ x, y, color: colors[char] }] : []))))
      const edits = finishEdits(original, Object.values(colors), settings)
      expect(edits.length).toBeGreaterThan(0)
      expect(finishEdits(withEdits(original, edits), Object.values(colors), settings)).toEqual([])
    }
  })

  it('does not add spikes outside the outlined silhouette when smoothing a two-color circle', () => {
    const colors = ['#000000', '#694c34', '#a46d42', '#999999', '#f0712a', '#ffb46a']
    const empty = blankGrid(26, 26)
    const fill = Array.from({ length: 26 * 26 }, (_, at) => {
      const x = at % 26, y = Math.floor(at / 26)
      return (x - 12.5) ** 2 + (y - 12) ** 2 <= 91.25
        ? [{ x, y, color: y < 12 ? '#ffb46a' : '#f0712a' }] : []
    }).flat()
    const original = withEdits(empty, editsFor(empty, fill))
    for (const neighbors of [4, 8] as const) for (const color of ['auto', '#000000'] as const) {
      const outline = { neighbors, color }
      const outlined = withEdits(original, finishEdits(original, colors, { ...none, outline }))
      if (neighbors === 4 && color === 'auto') {
        expect(outlined.cells.filter((pixel, at) => pixel !== null && original.cells[at] === null)).toHaveLength(58)
      }
      for (const shade of [false, { light: 'top-left' }] as const) for (const minRun of [2, 3]) {
        const settings: FinishSettings = { outline, shade, antialias: { minRun } }
        const finished = withEdits(original, finishEdits(original, colors, settings))
        expect(finished.cells.map((pixel) => pixel !== null), JSON.stringify(settings)).toEqual(outlined.cells.map((pixel) => pixel !== null))
        expect(finishEdits(finished, colors, settings), JSON.stringify(settings)).toEqual([])
        if (!shade) {
          expect(finished.cells.filter((_, at) => original.cells[at] === null), JSON.stringify(settings)).toEqual(outlined.cells.filter((_, at) => original.cells[at] === null))
        }
        if (!shade && minRun === 2) {
          expect(finished.cells.some((pixel, at) => original.cells[at] !== null && pixel !== original.cells[at]), JSON.stringify(settings)).toBe(true)
        }
      }
    }
  })

  it('outlines a three-color painted edge before applying antialiasing', () => {
    const colors = ['#000000', '#694c34', '#a46d42', '#999999', '#f0712a', '#ffb46a']
    const empty = blankGrid(11, 10)
    const pixels = Array.from({ length: 6 }, (_, row) =>
      ['#a46d42', '#f0712a', '#ffb46a', '#ffb46a', '#ffb46a'].map((color, col) => ({ x: col + 3, y: row + 2, color }))
    ).flat()
    const original = withEdits(empty, editsFor(empty, pixels))
    for (const color of ['auto', '#000000'] as const) {
      const outline = { neighbors: 4 as const, color }
      const outlined = withEdits(original, finishEdits(original, colors, { ...none, outline }))
      const settings: FinishSettings = { ...none, outline, antialias: { minRun: 2 } }
      const finished = withEdits(original, finishEdits(original, colors, settings))
      expect(Array.from({ length: 6 }, (_, row) => outlined.cells[(row + 2) * 11 + 2])).not.toContain(null)
      expect(finished.cells.map((pixel) => pixel !== null), color).toEqual(outlined.cells.map((pixel) => pixel !== null))
      expect(finished.cells.filter((_, at) => original.cells[at] === null), color).toEqual(outlined.cells.filter((_, at) => original.cells[at] === null))
      expect(finishEdits(finished, colors, settings), color).toEqual([])
    }
  })

  it('keeps the outline silhouette around a concavity and adjoining part boundaries', () => {
    const colors = ['#000000', '#694c34', '#a46d42', '#999999', '#f0712a', '#ffb46a']
    const rows = [
      '..................', '..................', '..................',
      '.....ff....ff.....', '.....ff....ff.....', '.....fff..fff.....',
      '.....fff..fff.....', '.....ffffffff.....', '.....ffffffff.....',
      '......ffffff......', '..................', '..................', '..................'
    ]
    const empty = blankGrid(rows[0].length, rows.length)
    const original = withEdits(empty, editsFor(empty, rows.flatMap((row, y) =>
      [...row].flatMap((pixel, x) => pixel === 'f' ? [{ x, y, color: '#ffb46a' }] : [])
    )))
    const otherParts = original.cells.map((_, at) => {
      const x = at % original.width, y = Math.floor(at / original.width)
      return (x === 4 || x === 13) && y >= 3 && y <= 9
    })
    const scopes = [
      {},
      { otherParts, includeBoundaries: true },
      { otherParts, includeBoundaries: true, rect: { x: 2, y: 1, width: 14, height: 11 } }
    ]
    for (const scope of scopes) for (const neighbors of [4, 8] as const) for (const color of ['auto', '#000000'] as const) {
      const outline = { neighbors, color }
      const outlineEdits = finishEdits(original, colors, { ...none, outline }, scope)
      const outlined = withEdits(original, outlineEdits)
      for (const shade of [false, { light: 'top-left' }] as const) for (const minRun of [2, 3]) {
        const settings: FinishSettings = { outline, shade, antialias: { minRun } }
        const edits = finishEdits(original, colors, settings, scope)
        const finished = withEdits(original, edits)
        const context = JSON.stringify({ settings, scope })
        expect(finished.cells.map((pixel) => pixel !== null), context).toEqual(outlined.cells.map((pixel) => pixel !== null))
        if (!shade) {
          expect(finished.cells.filter((_, at) => original.cells[at] === null), context).toEqual(outlined.cells.filter((_, at) => original.cells[at] === null))
          expect(outlineEdits.every(({ x, y }) => finished.cells[y * original.width + x] === outlined.cells[y * original.width + x]), context).toBe(true)
        }
        expect(finishEdits(finished, colors, settings, scope), context).toEqual([])
        expect(edits.every(({ x, y }) => !scope.otherParts?.[y * original.width + x]), context).toBe(true)
        if (scope.rect) {
          expect(edits.every(({ x, y }) => x >= scope.rect.x && x < scope.rect.x + scope.rect.width && y >= scope.rect.y && y < scope.rect.y + scope.rect.height), context).toBe(true)
        }
      }
    }
    const outline = { neighbors: 4 as const, color: 'auto' as const }
    const finished = withEdits(original, finishEdits(original, colors, { ...none, outline, antialias: { minRun: 2 } }))
    expect(finished.cells[3 * original.width + 8]).toBeNull()
    expect(finished.cells[3 * original.width + 9]).toBeNull()
  })

  it('does not change a part boundary when the effects are reapplied', () => {
    const colors = ['#000000', '#694c34', '#a46d42', '#999999', '#f0712a', '#ffb46a']
    const empty = blankGrid(10, 10)
    const original = withEdits(empty, editsFor(empty, [
      { x: 3, y: 1, color: '#ffb46a' }, { x: 6, y: 1, color: '#999999' },
      { x: 5, y: 2, color: '#ffb46a' }, { x: 5, y: 3, color: '#ffb46a' }
    ]))
    const otherParts = original.cells.map((_, at) => at % 10 === 6 && Math.floor(at / 10) >= 2 && Math.floor(at / 10) <= 7)
    const scope = { otherParts, includeBoundaries: true }
    const settings: FinishSettings = { outline: { neighbors: 4, color: 'auto' }, shade: { light: 'top-left' }, antialias: { minRun: 2 } }
    const first = finishEdits(original, colors, settings, scope)
    expect(first.length).toBeGreaterThan(0)
    expect(finishEdits(withEdits(original, first), colors, settings, scope)).toEqual([])
  })
})
