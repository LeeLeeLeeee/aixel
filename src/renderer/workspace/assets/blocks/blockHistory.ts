import type { BlockSheet } from '../../../../shared/blocks'
import type { Direction } from '../../../../shared/rig'
import { applyPatches, emptyPatch, type SheetPatch } from './blockEdit'

// Directions share the original drawing, but each has its own undo/redo cursor.
// Redo restores a stroke at its original time, below anything painted over it.
interface Stroke {
  direction: Direction | null
  patch: SheetPatch
  active: boolean
}

export class BlockHistory {
  private strokes: Stroke[] = []

  constructor(private original: BlockSheet) {}

  // Changes read from another editor stay in the drawing, outside our undo stacks.
  add(direction: Direction | null, patch: SheetPatch): void {
    this.strokes = this.strokes.filter(s => s.direction !== direction || s.active)
    this.strokes.push({ direction, patch, active: true })
  }

  prepend(edits: { direction: Direction; patch: SheetPatch }[]): void {
    this.strokes.unshift(...edits.map(edit => ({ ...edit, active: true })))
  }

  replace(patch: SheetPatch, next: SheetPatch): void {
    const index = this.strokes.findIndex(s => s.patch === patch)
    if (index < 0) return
    if (emptyPatch(next)) this.strokes.splice(index, 1)
    else this.strokes[index].patch = next
  }

  next(direction: Direction, undo: boolean): Stroke | undefined {
    return undo
      ? this.strokes.findLast(s => s.direction === direction && s.active)
      : this.strokes.find(s => s.direction === direction && !s.active)
  }

  toggled(stroke: Stroke): BlockSheet {
    const live = this.strokes.filter(s => s === stroke ? !s.active : s.active)
    return applyPatches(this.original, live.map(s => s.patch))
  }
}
