import { EditRefusedError } from '../../draftErrors'
import type { EditChange } from '../../edits'
import type { MethodContext } from '../../method'
import type { CellsChange } from './cells'
import type { PixelDocument } from './document'
import { layerGrid } from './grid'
import { clearRect, moveRect, replaceColor, type Area, type CellEdit, type Grid } from './tools'

/** One edit made on several cuts, or on every layer of a group, at once. */
export type CutEdit = { kind: 'recolor'; from: string; to: string } | { kind: 'move'; dx: number; dy: number } | { kind: 'clear' }

/**
 * The edit on each layer in each cut as one bundle. A cut or layer that cannot take it refuses the whole edit; one with
 * nothing to change is left as it is.
 */
export async function editCuts(
  doc: PixelDocument, ctx: MethodContext, layerIds: readonly string[], frameIds: readonly string[], edit: CutEdit, area?: Area
): Promise<{ changes: EditChange[]; count: number; cuts: number }> {
  if (edit.kind === 'clear' && !area) throw new EditRefusedError('지울 영역을 먼저 고르세요')
  const whole: Area = { x: 0, y: 0, width: doc.width, height: doc.height }
  const changes: CellsChange[] = []
  for (const layerId of layerIds) {
    const layer = doc.layers.find(({ id }) => id === layerId)
    if (!layer || (layer.kind !== 'pixel' && layer.kind !== 'fx')) throw new EditRefusedError('그림이나 이펙트 레이어만 여러 컷에서 함께 고칩니다')
    if (layer.locked) throw new EditRefusedError(`「${layer.name}」 레이어 잠김 · 잠금 풀기 먼저`)
    for (const frameId of frameIds) {
      const at = doc.frames.findIndex(({ id }) => id === frameId)
      if (at < 0) throw new Error('없는 컷입니다')
      if (!layer.cels[frameId]) continue
      const cells = editsOf(await layerGrid(doc, ctx, layer, frameId), edit, area ?? whole, `${at + 1}번 컷 「${layer.name}」`)
      if (cells.length) changes.push({ type: 'cells', layerId, frameId, cells })
    }
  }
  return { changes, count: changes.reduce((sum, { cells }) => sum + cells.length, 0), cuts: new Set(changes.map(({ frameId }) => frameId)).size }
}

function editsOf(grid: Grid, edit: CutEdit, area: Area, where: string): CellEdit[] {
  if (edit.kind === 'recolor') return replaceColor(grid, edit.from, edit.to, area)
  if (edit.kind === 'clear') return clearRect(grid, area)
  const moved = moveRect(grid, area, edit.dx, edit.dy)
  if (!moved.ok) throw new EditRefusedError(`${where} · ${moved.reason}`)
  return moved.edits
}
