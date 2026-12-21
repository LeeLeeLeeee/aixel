import type { Point } from '../core/methods/pixel/document'
import type { Direction } from './rig'
import type { GuideSpan } from './partGuides'
import type { InputVersionRef } from './stages'
import type { RunChoice } from './runs'
import type { PoseRecutDecision } from './characterTasks'
import type { MannequinTemplate } from './mannequin'

export type BlockTarget = { root: string; assetId: string }
export type BlockItem = { id: string; name: string; parent: string | null }
export type BlockShape = { id: string; blockId: string; kind: 'capsule' | 'circle' | 'rect'
  center: Point; width: number; height: number; angle: number }
export type BlockPaint = { brush: Record<number, string | null>; shapes: BlockShape[] }
export type BlockSheet = { items: BlockItem[]; paint: BlockPaint }
/**
 * What one edit changed, so it can be laid on a newer sheet of the same direction (리뷰 1–3, 5): the brush cells it set
 * (clear removes a brush override, null is an eraser), shapes, and the list if it changed.
 */
export interface SheetPatch {
  brush: Record<number, string | null>
  clear?: number[]
  order?: string[]
  put: BlockShape[]
  remove: string[]
  items: BlockItem[] | null
}

export type BlockWrite = {
  direction: Direction; picture: string; patch: SheetPatch; before?: BlockSheet; width?: number; from?: Direction; queueId: string
}
export type BlockCheck = {
  owners: (string | null)[]; counts: Record<string, number>
  empty: number[]; overlaps: { cell: number; ids: string[] }[]
  detached: { id: string; cells: number[] }[]
}
export type BlockDirection = {
  direction: Direction; source: InputVersionRef; frameId: string
  width: number; height: number; pictureUrl: string; ink: number[]
  sheet: BlockSheet; check: BlockCheck; touched: boolean
  state: 'base' | 'waiting' | 'transferred' | 'edited' | 'stale' | 'mirror'
  mirrorOf?: Direction; changedIds: string[]
}
export type BlockCandidate = {
  runId: string; hash: string; direction: Direction
  joints: { id: string; blockId: string; name: string; point: Point; parent: string | null }[]
  parts: { id: string; blockId: string; name: string; cells: number[] }[]
  outside: string[]; emptyParts: string[]; problems: string[]
}
export type BlockView = {
  hash: string; touch: InputVersionRef; base: Direction; directions: BlockDirection[]
  sidePairs?: MannequinTemplate['sidePairs']
  runId: string | null; candidate: BlockCandidate | null; accepted: boolean
}

export type BlockAnswer = {
  joints: { blockId: string; boneId: string; point: Point }[]
  parts: { blockId: string; slotId: string; spans: GuideSpan[] }[]
}
export type TransferAnswer = { direction: Direction; blocks: { blockId: string; spans: GuideSpan[] }[] }

export interface BlockRequests {
  open: undefined
  save: { hash: string; direction: Direction; sheet: BlockSheet }
  request: { hash: string; direction: Direction; choice: RunChoice }
  transfer: { hash: string; direction: Direction; choice: RunChoice; overwrite: boolean }
  accept: { hash: string; runId: string; candidateHash: string; decision?: PoseRecutDecision }
  discard: { hash: string; runId: string }
}
export type BlockApi = { [K in keyof BlockRequests]: (target: BlockTarget, ...args: K extends 'open' ? [] : [BlockRequests[K]]) =>
  Promise<{ ok: true; value: BlockView } | { ok: false; error: string }> } & {
  pending(target: BlockTarget): Promise<{ id: string; waiting: BlockWrite[] }>
  keep(target: BlockTarget, line: BlockWrite[]): Promise<void>
}

export function mirrorSheet(sheet: BlockSheet, width: number, pairs: BlockView['sidePairs'] = []): BlockSheet {
  const swap = (id: string) => {
    const pair = pairs.find(p => p.left === id || p.right === id)
    const other = pair ? (pair.left === id ? pair.right : pair.left) : id.replace(/_([lr])(?=_|$)/, (_, side) => side === 'l' ? '_r' : '_l')
    return sheet.items.some(i => i.id === other) ? other : id
  }
  const flip = (c: number) => c + width - 1 - 2 * (c % width)
  return { items: sheet.items, paint: {
    brush: Object.fromEntries(Object.entries(sheet.paint.brush).map(([c,id]) => [flip(Number(c)), id && swap(id)])),
    shapes: sheet.paint.shapes.map(s => ({ ...s, blockId: swap(s.blockId), angle: -s.angle, center: { ...s.center, x: width - 1 - s.center.x } }))
  } }
}

function covers(shape: BlockShape, x: number, y: number) {
  const a = shape.angle * Math.PI / 180
  const dx = x - shape.center.x, dy = y - shape.center.y
  const u = Math.abs(dx * Math.cos(a) + dy * Math.sin(a))
  const v = Math.abs(dy * Math.cos(a) - dx * Math.sin(a))
  const w = shape.width / 2, h = shape.height / 2
  if (shape.kind === 'rect') return u <= w + 1e-9 && v <= h + 1e-9
  const r = Math.min(w, h)
  return Math.max(0, u - w + r) ** 2 + Math.max(0, v - h + r) ** 2 <= r * r + 1e-9
}

export function checkBlocks(sheet: BlockSheet, width: number, height: number, ink: number[]): BlockCheck {
  const { items, paint } = sheet
  const owners = Array<string | null>(width * height).fill(null)
  const counts = Object.fromEntries(items.map(({ id }) => [id, 0]))
  const empty: number[] = [], overlaps: BlockCheck['overlaps'] = [], detached: BlockCheck['detached'] = []
  for (const cell of ink) {
    if (Object.hasOwn(paint.brush, cell)) owners[cell] = paint.brush[cell]
    else {
      const hit = new Set(paint.shapes.filter(s => covers(s, cell % width, Math.floor(cell / width))).map(s => s.blockId))
      const ids = items.map(i => i.id).filter(id => hit.has(id))
      owners[cell] = ids[0] ?? null
      if (ids.length > 1) overlaps.push({ cell, ids })
    }
    const id = owners[cell]
    if (id) counts[id]++
    else empty.push(cell)
  }
  const visited = new Set<number>()
  const biggest = new Map<string, number[]>()
  owners.forEach((id, start) => {
    if (!id || visited.has(start)) return
    const cells = [start]
    visited.add(start)
    for (const c of cells) {
      const x = c % width
      for (const n of [c - width, c + width, x ? c - 1 : -1, x < width - 1 ? c + 1 : -1]) {
        if (owners[n] !== id || visited.has(n)) continue
        cells.push(n)
        visited.add(n)
      }
    }
    const prior = biggest.get(id)
    if (prior && prior.length >= cells.length) return detached.push({ id, cells })
    if (prior) detached.push({ id, cells: prior })
    biggest.set(id, cells)
  })
  return { owners, counts, empty, overlaps, detached }
}

export function fillBlocks(sheet: BlockSheet, width: number, height: number, ink: number[]): BlockSheet {
  const { owners, empty } = checkBlocks(sheet, width, height, ink)
  const brush = { ...sheet.paint.brush }
  const seeds = sheet.items.flatMap(({ id }) => ink.filter(c => owners[c] === id))
  for (const cell of empty) {
    let distance = Infinity
    for (const c of seeds) {
      const d = (c % width - cell % width) ** 2 + (Math.floor(c / width) - Math.floor(cell / width)) ** 2
      if (d >= distance) continue
      distance = d
      brush[cell] = owners[c]
    }
  }
  return { ...sheet, paint: { ...sheet.paint, brush } }
}
