/** A layer is viewed like a card turned around its vertical axis. */
export const LAYER_WIDTH = 0.65
export const LAYER_RISE = 0.25

export interface LayerBounds {
  left: number
  right: number
  top: number
  bottom: number
}

/** The visible pixels after narrowing and, if requested, mirroring the card. */
export function layerBounds(cells: (string | null)[], columns: number, zoom: number, flip: boolean): LayerBounds | null {
  let left = columns, right = 0, top = Infinity, bottom = 0
  cells.forEach((cell, index) => {
    if (!cell) return
    const x = index % columns, y = Math.floor(index / columns)
    left = Math.min(left, x)
    right = Math.max(right, x + 1)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y + 1)
  })
  if (top === Infinity) return null
  const width = columns * zoom
  const x1 = (flip ? columns - right : left) * zoom
  const x2 = (flip ? columns - left : right) * zoom
  return { left: width / 2 + (x1 - width / 2) * LAYER_WIDTH, right: width / 2 + (x2 - width / 2) * LAYER_WIDTH, top: top * zoom, bottom: bottom * zoom }
}

/** Fit all painted pixels into the picture, using a common shift before reducing the spacing. */
export function fitLayerSpacing(boxes: (LayerBounds | null)[], width: number, height: number, requested: number): { gap: number; rise: number; x: number; y: number } {
  let gap = Math.max(0, requested)
  boxes.forEach((a, i) => boxes.forEach((b, j) => {
    if (!a || !b || i === j) return
    if (i > j) gap = Math.min(gap, (width - a.right + b.left) / (i - j))
  }))
  gap = Math.max(0, gap)
  let rise = gap * LAYER_RISE
  boxes.forEach((a, i) => boxes.forEach((b, j) => {
    if (!a || !b || i >= j) return
    rise = Math.min(rise, (height - a.bottom + b.top) / (j - i))
  }))
  rise = gap ? Math.max(0, rise) / gap : LAYER_RISE
  const center = (boxes.length - 1) / 2
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  boxes.forEach((box, i) => {
    if (!box) return
    const dx = (i - center) * gap, dy = -dx * rise
    left = Math.min(left, box.left + dx)
    right = Math.max(right, box.right + dx)
    top = Math.min(top, box.top + dy)
    bottom = Math.max(bottom, box.bottom + dy)
  })
  if (left === Infinity) return { gap, rise, x: 0, y: 0 }
  return { gap, rise, x: Math.max(-left, Math.min(0, width - right)), y: Math.max(-top, Math.min(0, height - bottom)) }
}

/** Keep the dragged card inside the picture while moving along the same diagonal as the stack. */
export function fitLayerDrag(box: LayerBounds | null, width: number, height: number, dx: number, rise: number): number {
  if (!box) return 0
  const min = rise ? Math.max(-box.left, (box.bottom - height) / rise) : -box.left
  const max = rise ? Math.min(width - box.right, box.top / rise) : width - box.right
  return Math.max(min, Math.min(max, dx))
}
