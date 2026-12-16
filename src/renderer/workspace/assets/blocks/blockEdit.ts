/**
 * W82 I5 덩어리 칠하기: pure changes to a direction's BlockSheet (contract-blocks.md). Each function returns a new sheet;
 * the screen puts the sheet before it on the undo list once per drag, fill or shape change.
 */
import type { BlockItem, BlockShape, BlockSheet } from '../../../../shared/blocks'

/** 결정 2: a block's colour comes from its id, so reordering the list keeps it. */
const FIXED: Record<string, string> = {
  head: '#f59e0b', torso: '#60a5fa', arm_r: '#f472b6', arm_l: '#34d399', leg_r: '#22d3ee', leg_l: '#a78bfa'
}
const MORE = ['#facc15', '#fb7185', '#4ade80', '#38bdf8', '#c084fc', '#f97316', '#2dd4bf', '#e879f9', '#a3e635', '#818cf8']

export function blockColor(id: string): string {
  if (FIXED[id]) return FIXED[id]
  let h = 0
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return MORE[h % MORE.length]
}

/** The ink cells of a square brush `size` wide around (x, y). */
export function brushCells(x: number, y: number, size: number, width: number, height: number, ink: ReadonlySet<number>): number[] {
  const from = -Math.floor((size - 1) / 2)
  const cells: number[] = []
  for (let dy = from; dy < from + size; dy++) {
    for (let dx = from; dx < from + size; dx++) {
      const cx = x + dx, cy = y + dy
      if (cx < 0 || cy < 0 || cx >= width || cy >= height) continue
      const c = cy * width + cx
      if (ink.has(c)) cells.push(c)
    }
  }
  return cells
}

/** The cells on the line from one pointer place to the next, so a fast drag leaves no gaps. */
export function lineCells(a: { x: number; y: number }, b: { x: number; y: number }): { x: number; y: number }[] {
  const n = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y))
  if (!n) return [b]
  return Array.from({ length: n + 1 }, (_, i) => ({ x: Math.round(a.x + (b.x - a.x) * i / n), y: Math.round(a.y + (b.y - a.y) * i / n) }))
}

/** 붓: the cells become `id`; 지우개: null (덩어리 없음, over a shape too). */
export function paintCells(sheet: BlockSheet, cells: number[], id: string | null): BlockSheet {
  if (!cells.length) return sheet
  const brush = { ...sheet.paint.brush }
  for (const c of cells) brush[c] = id
  return { ...sheet, paint: { ...sheet.paint, brush } }
}

/** 채우기: the ink cells joined (상하좌우) to `start` that have its owner now. */
export function connectedCells(start: number, owners: readonly (string | null)[], width: number, ink: ReadonlySet<number>): number[] {
  if (!ink.has(start)) return []
  const owner = owners[start]
  const seen = new Set([start])
  const cells = [start]
  for (const c of cells) {
    const x = c % width
    for (const n of [c - width, c + width, x ? c - 1 : -1, x < width - 1 ? c + 1 : -1]) {
      if (n < 0 || seen.has(n) || !ink.has(n) || owners[n] !== owner) continue
      seen.add(n)
      cells.push(n)
    }
  }
  return cells
}

/** 순서: the block moves one place up (-1) or down (+1); 결정 2 the upper one keeps the cells shapes share. */
export function moveItem(sheet: BlockSheet, id: string, step: -1 | 1): BlockSheet {
  const i = sheet.items.findIndex((item) => item.id === id)
  const j = i + step
  if (i < 0 || j < 0 || j >= sheet.items.length) return sheet
  const items = [...sheet.items]
  ;[items[i], items[j]] = [items[j], items[i]]
  return { ...sheet, items }
}

/** 덩어리 더하기: a new block joined to `parent`, with an id the saved list accepts. */
export function addItem(sheet: BlockSheet, name: string, parent: string): { sheet: BlockSheet; id: string } {
  let n = 1
  while (sheet.items.some((item) => item.id === `extra_${n}`)) n++
  const item: BlockItem = { id: `extra_${n}`, name: name.trim(), parent }
  return { sheet: { ...sheet, items: [...sheet.items, item] }, id: item.id }
}

/**
 * A new shape's id: unique beyond this sheet too (2차 리뷰 1, 2). A shape drawn on a sheet not yet holding a shape saved
 * from another direction or an older view must not take that shape's id, or laying it on the saved sheet replaces it.
 */
export function newShapeId(sheet: BlockSheet): string {
  for (;;) {
    const id = `shape_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    if (!sheet.paint.shapes.some((s) => s.id === id)) return id
  }
}

/** A shape drawn by dragging from one pixel to another (both inside it). A circle keeps its width and height equal. */
export function shapeFromDrag(id: string, blockId: string, kind: BlockShape['kind'], a: { x: number; y: number }, b: { x: number; y: number }): BlockShape {
  let width = Math.abs(b.x - a.x) + 1
  let height = Math.abs(b.y - a.y) + 1
  if (kind === 'circle') width = height = Math.max(width, height)
  return { id, blockId, kind, center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, width, height, angle: 0 }
}

export function putShape(sheet: BlockSheet, shape: BlockShape): BlockSheet {
  const shapes = sheet.paint.shapes.some((s) => s.id === shape.id)
    ? sheet.paint.shapes.map((s) => s.id === shape.id ? shape : s) : [...sheet.paint.shapes, shape]
  return { ...sheet, paint: { ...sheet.paint, shapes } }
}

export function removeShape(sheet: BlockSheet, id: string): BlockSheet {
  return { ...sheet, paint: { ...sheet.paint, shapes: sheet.paint.shapes.filter((s) => s.id !== id) } }
}

/** 도형 복제: the same shape two pixels lower right. */
export function duplicateShape(sheet: BlockSheet, id: string): { sheet: BlockSheet; id: string } | null {
  const shape = sheet.paint.shapes.find((s) => s.id === id)
  if (!shape) return null
  const copy = { ...shape, id: newShapeId(sheet), center: { x: shape.center.x + 2, y: shape.center.y + 2 } }
  return { sheet: putShape(sheet, copy), id: copy.id }
}

/** The shape's corner handles in picture pixels (before the half-pixel of the cell centre), clockwise from top left. */
export function shapeCorners(shape: BlockShape): { x: number; y: number }[] {
  const a = shape.angle * Math.PI / 180
  const w = shape.width / 2, h = shape.height / 2
  return [[-w, -h], [w, -h], [w, h], [-w, h]].map(([u, v]) => ({
    x: shape.center.x + u * Math.cos(a) - v * Math.sin(a),
    y: shape.center.y + u * Math.sin(a) + v * Math.cos(a)
  }))
}

/** 크기: the corner opposite `corner` stays; the dragged one goes to `to`. Width and height are at least one pixel. */
export function resizeShape(shape: BlockShape, corner: number, to: { x: number; y: number }): BlockShape {
  const fixed = shapeCorners(shape)[(corner + 2) % 4]
  const a = shape.angle * Math.PI / 180
  const dx = to.x - fixed.x, dy = to.y - fixed.y
  let width = Math.max(1, Math.abs(dx * Math.cos(a) + dy * Math.sin(a)))
  let height = Math.max(1, Math.abs(dy * Math.cos(a) - dx * Math.sin(a)))
  if (shape.kind === 'circle') width = height = Math.max(width, height)
  const round = (n: number): number => Math.round(n * 2) / 2
  return { ...shape, width: round(width), height: round(height), center: { x: round((fixed.x + to.x) / 2), y: round((fixed.y + to.y) / 2) } }
}

/** 돌리기: the angle (시계 방향 도) from the centre to the pointer, with the handle above the shape at 0. */
export function rotateShape(shape: BlockShape, to: { x: number; y: number }): BlockShape {
  const angle = Math.round(Math.atan2(to.x - shape.center.x, shape.center.y - to.y) * 180 / Math.PI)
  return { ...shape, angle: ((angle % 360) + 360) % 360 }
}

export function moveShape(shape: BlockShape, dx: number, dy: number): BlockShape {
  return { ...shape, center: { x: shape.center.x + dx, y: shape.center.y + dy } }
}

/** The top shape under a pixel: the last drawn. */
export function shapeAt(sheet: BlockSheet, x: number, y: number): BlockShape | null {
  for (const shape of [...sheet.paint.shapes].reverse()) {
    const a = shape.angle * Math.PI / 180
    const dx = x - shape.center.x, dy = y - shape.center.y
    const u = Math.abs(dx * Math.cos(a) + dy * Math.sin(a))
    const v = Math.abs(dy * Math.cos(a) - dx * Math.sin(a))
    if (u <= shape.width / 2 + 0.5 && v <= shape.height / 2 + 0.5) return shape
  }
  return null
}

/**
 * What one edit changed, so it can be laid on a newer sheet of the same direction (리뷰 1–3, 5): the brush cells it set
 * (undefined: the cell left the brush), the shapes it put or took away, and the whole list when the list changed.
 */
export interface SheetPatch {
  brush: Record<number, string | null | undefined>
  put: BlockShape[]
  remove: string[]
  items: BlockItem[] | null
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

export function diffSheet(before: BlockSheet, after: BlockSheet): SheetPatch {
  const brush: SheetPatch['brush'] = {}
  const a = before.paint.brush, b = after.paint.brush
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const c = Number(key)
    const had = Object.hasOwn(a, key), has = Object.hasOwn(b, key)
    if (had === has && a[c] === b[c]) continue
    brush[c] = has ? b[c] : undefined
  }
  const old = new Map(before.paint.shapes.map((s) => [s.id, s]))
  const put = after.paint.shapes.filter((s) => !old.has(s.id) || !same(old.get(s.id), s))
  const kept = new Set(after.paint.shapes.map((s) => s.id))
  const remove = before.paint.shapes.filter((s) => !kept.has(s.id)).map((s) => s.id)
  return { brush, put, remove, items: same(before.items, after.items) ? null : after.items }
}

export function emptyPatch(p: SheetPatch): boolean {
  return !Object.keys(p.brush).length && !p.put.length && !p.remove.length && !p.items
}

export function applyPatch(sheet: BlockSheet, p: SheetPatch): BlockSheet {
  const brush = { ...sheet.paint.brush }
  for (const [key, id] of Object.entries(p.brush)) {
    if (id === undefined) delete brush[Number(key)]
    else brush[Number(key)] = id
  }
  const gone = new Set(p.remove)
  const put = new Map(p.put.map((s) => [s.id, s]))
  const shapes = sheet.paint.shapes.filter((s) => !gone.has(s.id)).map((s) => put.get(s.id) ?? s)
  for (const s of p.put) if (!shapes.some((x) => x.id === s.id)) shapes.push(s)
  return { items: p.items ?? sheet.items, paint: { brush, shapes } }
}
