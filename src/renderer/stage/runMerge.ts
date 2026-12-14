import type { OverlapCell, RunCell, RunResult } from '../../shared/runs'
import type { CellPoint } from '../../shared/stages'
import type { PaintCell } from '../common/images'

/**
 * fix11 리뷰 2, 3: the cells accepting would paint on the stage draft's picture, as each place will show: the AI's
 * places, and the 겹친 칸 picked 「AI 것」. A place with a colour the draft's palette lacks stays as the draft has it,
 * even when the AI's palette edit goes in with it (fix11b 리뷰 1). `at` places a cell on the picture.
 */
export function runMergePaints(result: Pick<RunResult, 'aiCells' | 'overlaps'>, keep: (cell: OverlapCell) => 'mine' | 'ai' | undefined,
  at: (cell: RunCell) => CellPoint | null): PaintCell[] {
  const goesIn = (cell: RunCell): boolean => !cell.outside
  const paint = (cell: RunCell, color: string | null): PaintCell[] => {
    const place = at(cell)
    return place ? [{ x: place.x, y: place.y, color }] : []
  }
  return [
    ...result.aiCells.filter(goesIn).flatMap((cell) => paint(cell, cell.shown !== undefined ? cell.shown : cell.ai)),
    ...result.overlaps.filter((cell) => keep(cell) === 'ai' && goesIn(cell)).flatMap((cell) => paint(cell, cell.ai))
  ]
}

/** Places a cell on the picture of one cut at its size (`RunResult.merge`); cells of other cuts are not on it. */
export const onCut = (frameId: string) => (cell: RunCell): CellPoint | null => (cell.frameId === frameId ? { x: cell.x, y: cell.y } : null)
