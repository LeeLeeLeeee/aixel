import type { OverlapCell, RunCell, RunResult } from '../../shared/runs'
import type { CellPoint } from '../../shared/stages'
import type { PaintCell } from '../common/images'

/**
 * fix11 리뷰 2, 3: the cells accepting would paint on the stage draft's picture, as each place will show: the AI's
 * places, and the 겹친 칸 picked 「AI 것」. 「팔레트 밖」 is judged by the palette after accepting, as saving does (fix11c):
 * the AI's palette edit goes in with 받아들이기 when the rig change is not blocked and the finishing values can go in
 * too; otherwise only the cells go in (칸만 받기) and a place with a colour the draft's palette lacks stays as the draft
 * has it. `at` places a cell on the picture.
 */
export function runMergePaints(result: Pick<RunResult, 'aiCells' | 'overlaps' | 'rig' | 'finish'>, keep: (cell: OverlapCell) => 'mine' | 'ai' | undefined,
  at: (cell: RunCell) => CellPoint | null): PaintCell[] {
  const paletteIn = !!result.rig && !result.rig.blocked && (!result.finish || result.finish.takeable)
  const goesIn = (cell: RunCell): boolean => paletteIn || !cell.outside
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
