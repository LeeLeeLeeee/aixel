import type { CellPoint } from '../../../shared/stages'
import type { TileWorkspaceEdit } from '../../../shared/tileWorkspace'

export const cellKey = (cut: string, cell: CellPoint): string => JSON.stringify([cut, cell.x, cell.y])

/** Keep a cell only at its last stroke, and only if the result differs from the original. */
export function pixelChanges(waiting: TileWorkspaceEdit[], before: Record<string, string>): TileWorkspaceEdit[] {
  const seen = new Set<string>()
  const changes: TileWorkspaceEdit[] = []
  for (const edit of [...waiting].reverse()) {
    if (edit.kind !== 'paint') throw new Error('다른 작업본에는 같은 조각의 칠하기만 다시 적용할 수 있습니다.')
    const cells = edit.cells.filter(cell => {
      const key = cellKey(edit.cut, cell)
      if (seen.has(key)) return false
      seen.add(key)
      if (!before[key]) throw new Error('처음 칠한 판의 색을 읽지 못했습니다.')
      return before[key] !== cell.color.toLowerCase()
    })
    if (cells.length) changes.unshift({ ...edit, cells })
  }
  return changes
}
