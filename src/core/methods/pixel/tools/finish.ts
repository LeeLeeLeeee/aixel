// M14b temporary stand-in: only the outline step. M14a (m14a/finish-tools) replaces this file with the real rules.
import { outlineEdits } from './outline'
import type { CellEdit, Grid, Rect } from './grid'

export interface FinishSettings {
  outline: false | { neighbors: 4 | 8; color: 'auto' | string }
  shade: false | { light: 'top-left' | 'top-right' }
  antialias: false | { minRun: number }
}

export function finishEdits(grid: Grid, palette: readonly string[], settings: FinishSettings,
  scope?: { rect?: Rect; otherParts?: readonly boolean[]; includeBoundaries?: boolean }): CellEdit[] {
  if (!settings.outline) return []
  const { neighbors, color } = settings.outline
  return outlineEdits(grid, { palette, color: color === 'auto' ? null : color, neighbors, ...scope })
}
