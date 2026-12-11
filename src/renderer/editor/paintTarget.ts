import type { CellEdit } from '../../core/methods/pixel/tools'
import type { EditorCell, EditorLayer, EditorRigPart } from '../../shared/editor'
import { wordJosa } from '../../shared/korean'

type Placed = NonNullable<EditorRigPart['placed']>

/**
 * Where a cell edit goes: the chosen layer, or on the rig layer the chosen part's shape in this cut. `refused` carries
 * the words the editor shows instead. Each function checks in the order its refusals are shown.
 */
export type LayerTarget = { kind: 'layer'; layer: EditorLayer }
export type PartTarget = { kind: 'part'; part: EditorRigPart; placed: Placed }
export type PaintTarget = LayerTarget | PartTarget
export type Refused = { kind: 'refused'; why: string }

/** A layer-wide edit (the fill and colour-swap tools, an arrow key with no area chosen): never the rig layer. */
export function layerTarget(active: EditorLayer | null): LayerTarget | Refused {
  if (!active) return { kind: 'refused', why: '그릴 레이어가 없습니다. 레이어를 하나 만들어 주세요' }
  if (active.lockedWhy) return { kind: 'refused', why: active.lockedWhy }
  if (active.kind === 'rig-part') return { kind: 'refused', why: '부위 모양은 연필, 지우개, 외곽선 그리기로 고칩니다' }
  return { kind: 'layer', layer: active }
}

/** The chosen part's shape in this cut (the pencil and eraser on the rig layer). */
export function partTarget(part: EditorRigPart | null): PartTarget | Refused {
  if (!part) return { kind: 'refused', why: '고칠 부위를 먼저 고르세요' }
  if (!part.placed) return { kind: 'refused', why: `이 컷에 ${part.name}${wordJosa(part.name, '이', '가')} 없습니다` }
  return { kind: 'part', part, placed: part.placed }
}

/** An area action (M13a): the chosen layer, or on the rig layer the chosen part's shape in this cut. */
export function paintTarget(active: EditorLayer | null, part: EditorRigPart | null): PaintTarget | Refused {
  if (active?.kind !== 'rig-part') return layerTarget(active)
  if (active.lockedWhy) return { kind: 'refused', why: active.lockedWhy }
  return partTarget(part)
}

/** Picture cells moved into the shape's own coordinates, as a `rigPaint` action carries them. */
export function toShape(placed: Placed, cells: CellEdit[]): EditorCell[] {
  return cells.map((c) => ({ x: c.x - placed.x, y: c.y - placed.y, before: c.before, after: c.after }))
}
