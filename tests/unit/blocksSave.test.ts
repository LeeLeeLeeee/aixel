// W82 I5fix (리뷰 1–3, 5): 덩어리 edits wait as patches and are saved in order on the newest sheet, so no order of
// edits, directions or leaving the screen loses paint. The server here is a small stand-in for window.aixelBlocks:
// it refuses an old hash and a list from another direction, and 'sw' is 'se' flipped (saved back into 'se').
import { beforeEach, expect, it } from 'vitest'
import type { BlockItem, BlockSheet, BlockView } from '../../src/shared/blocks'
import type { Direction } from '../../src/shared/rig'
import { addItem, diffSheet, paintCells } from '../../src/renderer/workspace/assets/blocks/blockEdit'
import { blockSheet, blocksSaved, editBlocks } from '../../src/renderer/workspace/assets/blocks/useBlocks'

const W = 4
const flip = (c: number): number => Math.floor(c / W) * W + (W - 1 - (c % W))
const flipBrush = (b: Record<number, string | null>): Record<number, string | null> =>
  Object.fromEntries(Object.entries(b).map(([c, id]) => [flip(Number(c)), id]))

let base: BlockSheet
let east: Record<number, string | null>
let n = 0
let saves: Direction[]

const view = (): BlockView => {
  const dir = (direction: Direction, sheet: BlockSheet) => ({ direction, sheet }) as unknown as BlockView['directions'][number]
  return {
    hash: `h${n}`, base: 'se', runId: null, candidate: null, accepted: false, touch: null as unknown as BlockView['touch'],
    directions: [
      dir('se', base),
      dir('sw', { items: base.items, paint: { brush: flipBrush(base.paint.brush), shapes: [] } }),
      dir('e', { items: base.items, paint: { brush: east, shapes: [] } })
    ]
  }
}
const sameItems = (a: BlockItem[], b: BlockItem[]): boolean => JSON.stringify(a) === JSON.stringify(b)

beforeEach(() => {
  base = { items: [{ id: 'head', name: '머리', parent: null }, { id: 'torso', name: '몸통', parent: null }], paint: { brush: {}, shapes: [] } }
  east = {}
  n += 1
  saves = []
  const later = <T>(value: T): Promise<T> => new Promise((done) => setTimeout(() => done(value), 5))
  ;(globalThis as unknown as { window: unknown }).window = {
    aixelBlocks: {
      open: () => later({ ok: true, value: view() }),
      save: (_t: unknown, req: { hash: string; direction: Direction; sheet: BlockSheet }) => {
        if (req.hash !== `h${n}`) return later({ ok: false, error: '그림이나 덩어리가 바뀌었습니다. 다시 열어 주세요.' })
        if (req.direction !== 'se' && !sameItems(req.sheet.items, base.items)) return later({ ok: false, error: '목록은 기준 방향에서 고칩니다.' })
        saves.push(req.direction)
        if (req.direction === 'se') base = req.sheet
        else if (req.direction === 'sw') base = { ...base, paint: { brush: flipBrush(req.sheet.paint.brush), shapes: [] } }
        else east = req.sheet.paint.brush
        n += 1
        return later({ ok: true, value: view() })
      }
    }
  }
})

const asset = (): [string, string] => ['/tmp/library', `a${n}`]
// Waiting with nothing to save reads the view (as the screen does on opening).
const opened = async (root: string, id: string): Promise<void> => { await blocksSaved(root, id) }

it('저장 중 더 칠하고 화면을 떠나도(훅 없이) 뒤 칠까지 차례로 저장된다 · 리뷰 1', async () => {
  const [root, id] = asset()
  await opened(root, id)
  expect(await blocksSaved(root, id)).toBe(true)
  const s0 = blockSheet(root, id, 'se')!
  const a = paintCells(s0, [0], 'head')
  editBlocks(root, id, 'se', diffSheet(s0, a))
  const b = paintCells(a, [1], 'torso')
  editBlocks(root, id, 'se', diffSheet(a, b))
  // No screen is left to wait; the queue still saves both, the second with the hash the first left.
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({ 0: 'head', 1: 'torso' })
  expect(saves).toEqual(['se', 'se'])
})

it('원본 저장 중 뒤집은 방향을 칠해도 원본 칠이 남는다 · 리뷰 2', async () => {
  const [root, id] = asset()
  await opened(root, id)
  const s0 = blockSheet(root, id, 'se')!
  editBlocks(root, id, 'se', diffSheet(s0, paintCells(s0, [0], 'head')))
  // 'sw' still shows the sheet before A was saved; B is laid on the sheet A leaves.
  const m0 = blockSheet(root, id, 'sw')!
  expect(m0.paint.brush).toEqual({})
  editBlocks(root, id, 'sw', diffSheet(m0, paintCells(m0, [1], 'torso')))
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({ 0: 'head', [flip(1)]: 'torso' })
  expect(saves).toEqual(['se', 'sw'])
})

it('기준 목록 저장 중 다른 방향을 칠해도 거절되지 않고 칠이 남는다 · 리뷰 3', async () => {
  const [root, id] = asset()
  await opened(root, id)
  const s0 = blockSheet(root, id, 'se')!
  editBlocks(root, id, 'se', diffSheet(s0, addItem(s0, '무기', 'torso').sheet))
  const e0 = blockSheet(root, id, 'e')!
  expect(e0.items).toHaveLength(2)
  editBlocks(root, id, 'e', diffSheet(e0, paintCells(e0, [5], 'head')))
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.items.map((i) => i.id)).toEqual(['head', 'torso', 'extra_1'])
  expect(east).toEqual({ 5: 'head' })
  expect(blockSheet(root, id, 'e')!.items).toHaveLength(3)
})

it('원본에서 되돌리면 그 칠만 돌아가고 뒤집은 방향의 나중 칠은 남는다 · 리뷰 5', async () => {
  const [root, id] = asset()
  await opened(root, id)
  const s0 = blockSheet(root, id, 'se')!
  const a = paintCells(s0, [0], 'head')
  editBlocks(root, id, 'se', diffSheet(s0, a))
  await blocksSaved(root, id)
  const m0 = blockSheet(root, id, 'sw')!
  editBlocks(root, id, 'sw', diffSheet(m0, paintCells(m0, [1], 'torso')))
  await blocksSaved(root, id)
  // The undo step of A is A taken back, laid on the newest 'se' sheet (which has B).
  editBlocks(root, id, 'se', diffSheet(a, s0))
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({ [flip(1)]: 'torso' })
})

it('다른 곳에서 바뀌면 다시 읽어 같은 칠을 새 판에 올리고, 거절된 칠만 빠지고 이유가 남는다', async () => {
  const [root, id] = asset()
  await opened(root, id)
  const s0 = blockSheet(root, id, 'se')!
  n += 1 // changed elsewhere: the next save meets an old hash
  editBlocks(root, id, 'se', diffSheet(s0, paintCells(s0, [2], 'head')))
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({ 2: 'head' })
  // A list change only 'se' may make, sent for 'e', is refused alone; the paint after it is still saved.
  const e0 = blockSheet(root, id, 'e')!
  editBlocks(root, id, 'e', { brush: {}, put: [], remove: [], items: [...e0.items, { id: 'x', name: 'x', parent: 'head' }] })
  await blocksSaved(root, id)
  const e1 = blockSheet(root, id, 'e')!
  editBlocks(root, id, 'e', diffSheet(e1, paintCells(e1, [4], 'torso')))
  expect(await blocksSaved(root, id)).toBe(true)
  expect(east).toEqual({ 4: 'torso' })
})
