import type { OverlapCell, OverlapPick, RunCell } from './runs'

type Color = string | null
type Location = Pick<RunCell, 'frameId' | 'layerId'>
type CellLocation = Pick<RunCell, 'frameId' | 'layerId' | 'x' | 'y'>
type Keep = OverlapPick['keep']

export interface PixelMergeGrid {
  width: number
  height: number
  cells: readonly Color[]
}

export interface PixelMergeComparison {
  aiCells: RunCell[]
  mineCount: number
  overlaps: OverlapCell[]
}

export const overlapCellKey = ({ layerId, frameId, x, y }: CellLocation): string =>
  JSON.stringify([layerId, frameId, x, y])

/** Compare canvas-sized grids for one matching frame and layer. The caller matches the document layout. */
export function comparePixelMerge(
  location: Location, base: PixelMergeGrid, ai: PixelMergeGrid, mine: PixelMergeGrid
): PixelMergeComparison | null {
  const { width, height } = base
  const count = width * height
  if ([base, ai, mine].some((grid) => grid.width !== width || grid.height !== height || grid.cells.length !== count)) return null

  const comparison: PixelMergeComparison = { aiCells: [], mineCount: 0, overlaps: [] }
  for (let i = 0; i < count; i++) {
    const was = base.cells[i]
    const suggested = ai.cells[i]
    const painted = mine.cells[i]
    if (suggested === painted) continue
    if (suggested === was) {
      comparison.mineCount++
      continue
    }
    const cell = { ...location, x: i % width, y: Math.floor(i / width), base: was, ai: suggested }
    if (painted === was) comparison.aiCells.push(cell)
    else comparison.overlaps.push({ ...cell, mine: painted })
  }
  return comparison
}

/** Build one pick per shown overlap. Unselected cells keep the current hand-painted color. */
export function pixelOverlapPicks(overlaps: readonly OverlapCell[], choices: ReadonlyMap<string, Keep> | Keep = 'mine'): OverlapPick[] {
  return overlaps.map(({ layerId, frameId, x, y }) => {
    const location = { layerId, frameId, x, y }
    const keep = typeof choices === 'string' ? choices : choices.get(overlapCellKey(location)) ?? 'mine'
    return { ...location, keep }
  })
}

/** The edits to apply to the current grid, including picked erasures. Defaults to keeping manual overlaps. */
export function resolvePixelMerge(
  { aiCells, overlaps }: PixelMergeComparison, picks: readonly OverlapPick[] = []
): (CellLocation & { before: Color; after: Color })[] {
  const keep = new Map(picks.map((pick) => [overlapCellKey(pick), pick.keep]))
  return [
    ...aiCells.map(({ layerId, frameId, x, y, base, ai }) => ({ layerId, frameId, x, y, before: base, after: ai })),
    ...overlaps.filter((cell) => keep.get(overlapCellKey(cell)) === 'ai')
      .map(({ layerId, frameId, x, y, mine, ai }) => ({ layerId, frameId, x, y, before: mine, after: ai }))
  ]
}
