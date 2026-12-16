// W82 I5fix, I5fix2: 덩어리 edits wait as patches on one save line per asset and are sent one at a time on the newest
// sheet, so no order of edits, directions or leaving the screen loses paint or shapes. The server here is a small
// stand-in for window.aixelBlocks: it refuses an old hash and a list from another direction, and 'sw' is 'se' flipped
// (saved back into 'se').
import { beforeEach, expect, it } from 'vitest'
import type { BlockItem, BlockShape, BlockSheet, BlockView } from '../../src/shared/blocks'
import type { Direction } from '../../src/shared/rig'
import { addItem, diffSheet, newShapeId, paintCells, putShape, shapeFromDrag } from '../../src/renderer/workspace/assets/blocks/blockEdit'
import { blockSheet, blocksSaved, editBlocks, openBlocks, undoBlocks } from '../../src/renderer/workspace/assets/blocks/useBlocks'

const W = 4
const flip = (c: number): number => Math.floor(c / W) * W + (W - 1 - (c % W))
const flipBrush = (b: Record<number, string | null>): Record<number, string | null> =>
  Object.fromEntries(Object.entries(b).map(([c, id]) => [flip(Number(c)), id]))
const flipShapes = (shapes: BlockShape[]): BlockShape[] => shapes.map((x) => ({ ...x, center: { ...x.center, x: W - 1 - x.center.x } }))

let base: BlockSheet
let east: Record<number, string | null>
let n = 0
let saves: Direction[]
/** Per call: how long it answers (ms), or 'throw' for a failed call. */
let openDelay: number
let throwNext: boolean

const view = (): BlockView => {
  const dir = (direction: Direction, sheet: BlockSheet, mirrorOf?: Direction) =>
    ({ direction, sheet, width: W, ...(mirrorOf && { mirrorOf }) }) as unknown as BlockView['directions'][number]
  return {
    hash: `h${n}`, base: 'se', runId: null, candidate: null, accepted: false, touch: null as unknown as BlockView['touch'],
    directions: [
      dir('se', base),
      dir('sw', { items: base.items, paint: { brush: flipBrush(base.paint.brush), shapes: flipShapes(base.paint.shapes) } }, 'se'),
      dir('e', { items: base.items, paint: { brush: east, shapes: [] } })
    ]
  }
}
const sameItems = (a: BlockItem[], b: BlockItem[]): boolean => JSON.stringify(a) === JSON.stringify(b)
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

beforeEach(() => {
  base = { items: [{ id: 'head', name: '머리', parent: null }, { id: 'torso', name: '몸통', parent: null }], paint: { brush: {}, shapes: [] } }
  east = {}
  n += 1
  saves = []
  openDelay = 5
  throwNext = false
  const later = <T>(value: () => T, ms = 5): Promise<T> => new Promise((done) => setTimeout(() => done(value()), ms))
  ;(globalThis as unknown as { window: unknown }).window = {
    setTimeout, clearTimeout,
    aixelBlocks: {
      // The view is made when the call is answered... as the main process reads it when asked: made now, sent later.
      open: () => { const v = view(); return later(() => ({ ok: true, value: v }), openDelay) },
      save: (_t: unknown, req: { hash: string; direction: Direction; sheet: BlockSheet }) => {
        if (throwNext) {
          throwNext = false
          return Promise.reject(new Error('연결 끊김'))
        }
        if (req.hash !== `h${n}`) return later(() => ({ ok: false, error: '그림이나 덩어리가 바뀌었습니다. 다시 열어 주세요.' }))
        if (req.direction !== 'se' && !sameItems(req.sheet.items, base.items)) return later(() => ({ ok: false, error: '목록은 기준 방향에서 고칩니다.' }))
        saves.push(req.direction)
        if (req.direction === 'se') base = req.sheet
        else if (req.direction === 'sw') base = { ...base, paint: { brush: flipBrush(req.sheet.paint.brush), shapes: flipShapes(req.sheet.paint.shapes) } }
        else east = req.sheet.paint.brush
        n += 1
        const v = view()
        return later(() => ({ ok: true, value: v }))
      }
    }
  }
})

const asset = (): [string, string] => ['/tmp/library', `a${n}`]
// Waiting with nothing to save reads the view (as the screen does on opening).
const opened = async (root: string, id: string): Promise<void> => { await blocksSaved(root, id) }
const paint = (root: string, id: string, dir: Direction, cells: number[], block: string): number => {
  const before = blockSheet(root, id, dir)!
  return editBlocks(root, id, dir, diffSheet(before, paintCells(before, cells, block)))!
}

it('저장 중 더 칠하고 화면을 떠나도(훅 없이) 뒤 칠까지 차례로 저장된다 · 리뷰 1', async () => {
  const [root, id] = asset()
  await opened(root, id)
  paint(root, id, 'se', [0], 'head')
  paint(root, id, 'se', [1], 'torso')
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({ 0: 'head', 1: 'torso' })
  // One line, one edit at a time.
  expect(saves).toEqual(['se', 'se'])
})

it('원본 저장 중 뒤집은 방향을 칠해도 원본 칠이 남는다 · 리뷰 2', async () => {
  const [root, id] = asset()
  await opened(root, id)
  paint(root, id, 'se', [0], 'head')
  expect(blockSheet(root, id, 'sw')!.paint.brush).toEqual({})
  paint(root, id, 'sw', [1], 'torso')
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({ 0: 'head', [flip(1)]: 'torso' })
  expect(saves).toEqual(['se', 'sw'])
})

it('원본 도형 저장 중 뒤집은 방향에 도형을 그려도 둘 다 남는다 · 2차 리뷰 2', async () => {
  const [root, id] = asset()
  await opened(root, id)
  const s0 = blockSheet(root, id, 'se')!
  editBlocks(root, id, 'se', diffSheet(s0, putShape(s0, shapeFromDrag(newShapeId(s0), 'head', 'rect', { x: 0, y: 0 }, { x: 1, y: 1 }))))
  // 'sw' does not hold A yet; B's id is still its own.
  const m0 = blockSheet(root, id, 'sw')!
  expect(m0.paint.shapes).toEqual([])
  editBlocks(root, id, 'sw', diffSheet(m0, putShape(m0, shapeFromDrag(newShapeId(m0), 'torso', 'rect', { x: 0, y: 2 }, { x: 1, y: 3 }))))
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.shapes.map((x) => x.blockId).sort()).toEqual(['head', 'torso'])
})

it('늦게 온 열기 응답이 그 사이 저장한 도형을 지우지 않는다 · 2차 리뷰 1', async () => {
  const [root, id] = asset()
  await opened(root, id)
  openDelay = 60
  const reading = openBlocks(root, id) // the screen opened again: an old view is on its way
  const s0 = blockSheet(root, id, 'se')!
  editBlocks(root, id, 'se', diffSheet(s0, putShape(s0, shapeFromDrag(newShapeId(s0), 'head', 'rect', { x: 0, y: 0 }, { x: 1, y: 1 }))))
  expect(await blocksSaved(root, id)).toBe(true)
  await reading
  expect(blockSheet(root, id, 'se')!.paint.shapes).toHaveLength(1)
})

it('기준 목록 저장 중 다른 방향을 칠해도 거절되지 않고 칠이 남는다 · 리뷰 3', async () => {
  const [root, id] = asset()
  await opened(root, id)
  const s0 = blockSheet(root, id, 'se')!
  editBlocks(root, id, 'se', diffSheet(s0, addItem(s0, '무기', 'torso').sheet))
  expect(blockSheet(root, id, 'e')!.items).toHaveLength(2)
  paint(root, id, 'e', [5], 'head')
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.items.map((i) => i.id)).toEqual(['head', 'torso', 'extra_1'])
  expect(east).toEqual({ 5: 'head' })
  expect(blockSheet(root, id, 'e')!.items).toHaveLength(3)
})

it('거절된 변경 하나만 빠지고 그 뒤 변경은 다시 읽은 판에 얹혀 저장된다 · 2차 리뷰 3', async () => {
  const [root, id] = asset()
  await opened(root, id)
  paint(root, id, 'e', [3], 'head')
  const e0 = blockSheet(root, id, 'e')!
  // A list change only 'se' may make, sent for 'e': refused alone.
  editBlocks(root, id, 'e', { brush: {}, put: [], remove: [], items: [...e0.items, { id: 'x', name: 'x', parent: 'head' }] })
  paint(root, id, 'e', [4], 'torso')
  expect(await blocksSaved(root, id)).toBe(false)
  expect(east).toEqual({ 3: 'head', 4: 'torso' })
  expect(blockSheet(root, id, 'e')!.items).toHaveLength(2)
  // Changed elsewhere: read again and the same edit goes on the new sheet.
  n += 1
  paint(root, id, 'se', [2], 'head')
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({ 2: 'head' })
})

it('되돌리기는 그 칠이 바꾼 칸 중 뒤에 다른 칠이 덮지 않은 칸만 되돌린다 · 리뷰 5, 2차 리뷰 4', async () => {
  const [root, id] = asset()
  await opened(root, id)
  const s0 = blockSheet(root, id, 'se')!
  const a = paintCells(s0, [0, 4], 'head')
  const seqA = editBlocks(root, id, 'se', diffSheet(s0, a))!
  await blocksSaved(root, id)
  // 'sw' paints over the flipped cell 0 (and a cell of its own).
  paint(root, id, 'sw', [flip(0), 1], 'torso')
  await blocksSaved(root, id)
  expect(base.paint.brush).toEqual({ 0: 'torso', 4: 'head', [flip(1)]: 'torso' })
  // Undo A: cell 4 goes back, cell 0 (covered by the later stroke) and 'sw''s own cell stay.
  undoBlocks(root, id, 'se', diffSheet(a, s0), seqA)
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({ 0: 'torso', [flip(1)]: 'torso' })
})

it('저장 호출이 예외로 끝나도 변경은 남고 줄이 다시 돈다 · 2차 리뷰 7', async () => {
  const [root, id] = asset()
  await opened(root, id)
  throwNext = true
  paint(root, id, 'se', [0], 'head')
  expect(await blocksSaved(root, id)).toBe(false)
  expect(blockSheet(root, id, 'se')!.paint.brush).toEqual({ 0: 'head' })
  // No new edit: the line goes again by itself.
  await wait(2300)
  expect(base.paint.brush).toEqual({ 0: 'head' })
})
