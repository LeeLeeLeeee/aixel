import rules from '../../../resources/rules/motionLocks.json'
import type { DrawnOver } from '../methods/pixel/celOverdraw'
import type { CellEdit } from '../methods/pixel/cells'
import type { Point } from '../methods/pixel/document'
import type { Rgba } from '../png'

export interface MotionPart {
  id: string
  bone: string
  image: Rgba
  /** The part this layer was split or copied from. */
  partOf?: string
  overdraw?: DrawnOver[]
  prop?: boolean
  center?: boolean
}

export function opaque(image: Rgba, i: number): boolean {
  return image.data[4 * i + 3] >= rules.opaqueAlpha
}

/** Revisit restored cells at the same point in draw order as the body renderer. */
export function overdrawMotion(parts: readonly MotionPart[], cover: MotionPart, draw: (part: MotionPart, cell: number) => void) {
  for (const { source, cells } of cover.overdraw ?? []) {
    const part = parts.find(p => p.id === source)
    if (!part) continue
    for (const cell of cells) if (opaque(part.image, cell)) draw(part, cell)
  }
}

/** Freeze the mask at issue time. Erasing an edge must not unlock its neighbours. */
export function motionLocks(parts: MotionPart[], anchors: Point[], feet: Record<string, Point>, allowed: Record<string, string[]>) {
  const layers = new Map(parts.map(({ id, image, bone }) => {
    const { width, height } = image
    const inside = new Set<number>()
    for (let i = 0; i < width * height; i++) {
      if (!opaque(image, i)) continue
      const x = i % width
      if (rules.interiorNeighbors.every(([dx, dy]) => x + dx >= 0 && x + dx < width && opaque(image, i + dy * width + dx))) inside.add(i)
    }
    return [id, { width, inside, sole: feet[bone]?.y, colors: new Set(allowed[id]) }] as const
  }))
  return { anchors, layers }
}

export type MotionLocks = ReturnType<typeof motionLocks>

export function assertMotionCells(locks: MotionLocks, layerId: string, cells: CellEdit[]): void {
  const layer = locks.layers.get(layerId)
  if (!layer) throw new Error('위치 잠금')
  for (const { x, y, before, after } of cells) {
    if (before === after) continue
    const fixed = locks.anchors.some(p => Math.max(Math.abs(x - p.x), Math.abs(y - p.y)) <= rules.anchorRadius)
    if (fixed || (layer.sole !== undefined && (rules.lockSoleRow ? y >= layer.sole : y > layer.sole))) throw new Error(`위치 잠금 (${x},${y})`)
    if (!after && layer.inside.has(y * layer.width + x)) throw new Error(`안쪽 삭제 (${x},${y})`)
    if (after && !layer.colors.has(after)) throw new Error(`허용색 (${x},${y})`)
  }
}
