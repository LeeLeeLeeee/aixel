// W82 I5fix, I5fix2: 덩어리 edits wait as patches on one save line per asset and are sent one at a time on the newest
// sheet, so no order of edits, directions or leaving the screen loses paint or shapes. The server here is a small
// stand-in for window.aixelBlocks: it refuses an old hash and a list from another direction, and 'sw' is 'se' flipped
// (saved back into 'se').
import { beforeEach, expect, it, vi } from 'vitest'
import type { BlockWrite, BlockItem, BlockShape, BlockSheet, BlockView } from '../../src/shared/blocks'
import type { Direction } from '../../src/shared/rig'
import { addItem, diffSheet, newShapeId, paintCells, putShape, shapeFromDrag } from '../../src/renderer/workspace/assets/blocks/blockEdit'
import { blockSheet, blocksSaved, editBlocks, openBlocks, stepBlocks, retryBlocks, actBlocks, blocksHold, resolveBlockPicture } from '../../src/renderer/workspace/assets/blocks/useBlocks'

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
let offline: boolean
let reject: boolean
let attempts: number
let candidate: BlockView['candidate']
let sidePairs: BlockView['sidePairs']
let touchVersion: number
let pictureUrl: string
let width: number
let ink: number[]
let saveDelay: number

const view = (): BlockView => {
  const dir = (direction: Direction, sheet: BlockSheet, mirrorOf?: Direction) =>
    ({ direction, sheet, pictureUrl, width, ink, ...(mirrorOf && { mirrorOf }) }) as unknown as BlockView['directions'][number]
  return {
    hash: `h${n}`, base: 'se', runId: candidate?.runId ?? null, candidate, accepted: false, sidePairs,
    touch: { assetId: 'actor', stageId: '04-touch', version: touchVersion, hash: 'touch' },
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
  offline = false
  reject = false
  attempts = 0
  candidate = null
  sidePairs = undefined
  touchVersion = 1
  pictureUrl = 'first'
  width = W
  ink = Array.from({ length: 16 }, (_, i) => i)
  openDelay = 5
  saveDelay = 5
  throwNext = false
  const later = <T>(value: () => T, ms = 5): Promise<T> => new Promise((done) => setTimeout(() => done(value()), ms))
  const queues = new Map<string, BlockWrite[]>()
  let owner = 0
  ;(globalThis as unknown as { window: unknown }).window = {
    setTimeout, clearTimeout, addEventListener: vi.fn(),
    aixelBlocks: {
      pending: async ({ assetId }: { assetId: string }) => ({
        id: String(++owner),
        waiting: [...queues].filter(([key]) => key.startsWith(assetId + '/')).flatMap(([, line]) => line)
      }),
      keep: async ({ assetId }: { assetId: string }, line: BlockWrite[]) => {
        for (const key of new Set(line.map(w => w.queueId))) {
          queues.set(assetId + '/' + key, line.filter(w => w.queueId === key))
        }
        if (!line.length) for (const key of queues.keys()) if (key.startsWith(assetId + '/')) queues.delete(key)
      },
      // The view is made when the call is answered... as the main process reads it when asked: made now, sent later.
      open: () => { const v = view(); return later(() => offline ? { ok: false, error: '읽기 실패' } : { ok: true, value: v }, openDelay) },
      save: (_t: unknown, req: { hash: string; direction: Direction; sheet: BlockSheet }) => {
        attempts++
        if (reject) return later(() => ({ ok: false, error: '덩어리 실행을 마치거나 중단한 뒤 고쳐 주세요.' }))
        if (throwNext) {
          throwNext = false
          return Promise.reject(new Error('연결 끊김'))
        }
        if (req.hash !== `h${n}`) return later(() => ({ ok: false, error: '그림이나 덩어리가 바뀌었습니다. 다시 열어 주세요.' }))
        if (req.direction !== 'se' && !sameItems(req.sheet.items, base.items)) return later(() => ({ ok: false, error: '목록은 기준 방향에서 고칩니다.' }))
        const ids = new Set(req.sheet.items.map(item => item.id))
        const { brush, shapes } = req.sheet.paint
        if (Object.entries(brush).some(([c, id]) => !ink.includes(Number(c)) || (id && !ids.has(id))) ||
          shapes.some(shape => !ids.has(shape.blockId))) return later(() => ({ ok: false, error: '이름과 연결, 도형과 칠한 위치 확인' }))
        saves.push(req.direction)
        if (req.direction === 'se') base = req.sheet
        else if (req.direction === 'sw') base = { ...base, paint: { brush: flipBrush(req.sheet.paint.brush), shapes: flipShapes(req.sheet.paint.shapes) } }
        else east = req.sheet.paint.brush
        n += 1
        const v = view()
        return later(() => ({ ok: true, value: v }), saveDelay)
      }
    }
  }
})

const asset = (): [string, string] => ['/tmp/library', `a${n}`]
// Waiting with nothing to save reads the view (as the screen does on opening).
const opened = async (root: string, id: string): Promise<void> => { await blocksSaved(root, id) }
const paint = (root: string, id: string, dir: Direction, cells: number[], block: string): boolean => {
  const before = blockSheet(root, id, dir)!
  return editBlocks(root, id, dir, diffSheet(before, paintCells(before, cells, block)))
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
  expect(blockSheet(root, id, 'sw')!.paint.brush).toEqual({ [flip(0)]: 'head' })
  paint(root, id, 'sw', [1], 'torso')
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({ 0: 'head', [flip(1)]: 'torso' })
  expect(saves).toEqual(['se', 'se'])
})

it('원본 도형 저장 중 뒤집은 방향에 도형을 그려도 둘 다 남는다 · 2차 리뷰 2', async () => {
  const [root, id] = asset()
  await opened(root, id)
  const s0 = blockSheet(root, id, 'se')!
  editBlocks(root, id, 'se', diffSheet(s0, putShape(s0, shapeFromDrag(newShapeId(s0), 'head', 'rect', { x: 0, y: 0 }, { x: 1, y: 1 }))))
  const m0 = blockSheet(root, id, 'sw')!
  expect(m0.paint.shapes).toHaveLength(1)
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
  expect(blockSheet(root, id, 'e')!.items).toHaveLength(3)
  paint(root, id, 'e', [5], 'head')
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.items.map((i) => i.id)).toEqual(['head', 'torso', 'extra_1'])
  expect(east).toEqual({ 5: 'head' })
  expect(blockSheet(root, id, 'e')!.items).toHaveLength(3)
})

it('다른 방향의 목록 변경만 거절하고 뒤 변경은 다시 읽은 판에 얹혀 저장한다 · 2차 리뷰 3', async () => {
  const [root, id] = asset()
  await opened(root, id)
  paint(root, id, 'e', [3], 'head')
  const e0 = blockSheet(root, id, 'e')!
  // A list change only 'se' may make, sent for 'e': refused alone.
  expect(editBlocks(root, id, 'e', { brush: {}, put: [], remove: [], items: [...e0.items, { id: 'x', name: 'x', parent: 'head' }] })).toBe(false)
  paint(root, id, 'e', [4], 'torso')
  expect(await blocksSaved(root, id)).toBe(true)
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
  editBlocks(root, id, 'se', diffSheet(s0, a))
  await blocksSaved(root, id)
  // 'sw' paints over the flipped cell 0 (and a cell of its own).
  paint(root, id, 'sw', [flip(0), 1], 'torso')
  await blocksSaved(root, id)
  expect(base.paint.brush).toEqual({ 0: 'torso', 4: 'head', [flip(1)]: 'torso' })
  // Undo A: cell 4 goes back, cell 0 (covered by the later stroke) and 'sw''s own cell stay.
  stepBlocks(root, id, 'se', true)
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({ 0: 'torso', [flip(1)]: 'torso' })
})

it('저장 호출이 끊기면 편집을 남기고 다시 시도를 기다린다 · 2차 리뷰 7', async () => {
  const [root, id] = asset()
  await opened(root, id)
  throwNext = true
  paint(root, id, 'se', [0], 'head')
  expect(await blocksSaved(root, id)).toBe(false)
  expect(blockSheet(root, id, 'se')!.paint.brush).toEqual({ 0: 'head' })
  await wait(2100)
  expect(attempts).toBe(1)
  expect(await retryBlocks(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({ 0: 'head' })
})

it('직접 만든 몸 틀의 좌우 이름도 저장 전에 양쪽 화면에 맞게 바꾼다', async () => {
  const [root, id] = asset()
  sidePairs = [{ left: 'wingLeft', right: 'wingRight', word: '날개' }]
  base.items.push(...['wingLeft', 'wingRight'].map(id => ({ id, name: id, parent: null })))
  await opened(root, id)
  paint(root, id, 'se', [0], 'wingLeft')
  expect(blockSheet(root, id, 'sw')!.paint.brush[flip(0)]).toBe('wingRight')
  paint(root, id, 'sw', [flip(1)], 'wingLeft')
  expect(blockSheet(root, id, 'se')!.paint.brush[1]).toBe('wingRight')
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({ 0: 'wingLeft', 1: 'wingRight' })
})

it('저장 전 뒤집은 칸의 마지막 선택을 살리고, 되돌리면 직전 칠이 보인다 · 3차 1', async () => {
  const [root, id] = asset()
  base.paint.brush[0] = 'head'
  await opened(root, id)
  paint(root, id, 'se', [0], 'torso')
  expect(paint(root, id, 'sw', [flip(0)], 'head')).toBe(true)
  await blocksSaved(root, id)
  expect(base.paint.brush[0]).toBe('head')
  stepBlocks(root, id, 'sw', true)
  await blocksSaved(root, id)
  expect(base.paint.brush[0]).toBe('torso')
})

it('겹친 두 칠은 다시 해도 순서를 지키고 양쪽을 되돌리면 빈다 · 3차 2, 3', async () => {
  const [root, id] = asset()
  await opened(root, id)
  paint(root, id, 'se', [0], 'head')
  paint(root, id, 'sw', [flip(0)], 'torso')
  stepBlocks(root, id, 'se', true)
  stepBlocks(root, id, 'se', false)
  expect(blockSheet(root, id, 'se')!.paint.brush[0]).toBe('torso')
  stepBlocks(root, id, 'se', true)
  stepBlocks(root, id, 'sw', true)
  await blocksSaved(root, id)
  expect(base.paint.brush).toEqual({})
})

it('해시 충돌 후 읽기 실패가 계속되면 줄을 그대로 멈춘다 · 3차 4', async () => {
  const [root, id] = asset()
  await opened(root, id)
  n++
  offline = true
  paint(root, id, 'se', [0], 'head')
  paint(root, id, 'sw', [1], 'torso')
  expect(await blocksSaved(root, id)).toBe(false)
  expect(await retryBlocks(root, id)).toBe(false)
  expect(attempts).toBe(1)
  offline = false
  expect(await retryBlocks(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({ 0: 'head', 2: 'torso' })
})

it.each(['touch', 'picture'])('저장 대기 중 %s가 바뀌면 원래 그림을 열 때까지 칠과 목록을 따로 둔다', async changed => {
  const [root, id] = asset()
  await opened(root, id)
  throwNext = true
  const first = blockSheet(root, id, 'se')!
  editBlocks(root, id, 'se', diffSheet(first, addItem(first, '모자', 'head').sheet))
  paint(root, id, 'sw', [flip(2)], 'head')
  expect(await blocksSaved(root, id)).toBe(false)
  if (changed === 'touch') touchVersion++
  else pictureUrl = 'second'
  n++
  expect(await retryBlocks(root, id)).toBe(false)
  expect(attempts).toBe(1)
  expect(blockSheet(root, id, 'se')).toEqual(first)
  expect(blockSheet(root, id, 'e')!.items).toEqual(first.items)
  touchVersion = 1
  pictureUrl = 'first'
  n++
  expect(await retryBlocks(root, id)).toBe(true)
  expect(base.items).toHaveLength(3)
  expect(base.paint.brush).toEqual({ 2: 'head' })
})

it.each(['apply', 'discard'] as const)('판이 바뀌면 이전 편집만 선택해 처리하고 새 판의 칠을 저장한다 · %s · 4차 2', async choice => {
  const [root, id] = asset()
  await opened(root, id)
  throwNext = true
  paint(root, id, 'se', [1, 5, 7], 'head')
  paint(root, id, 'sw', [flip(0)], 'torso')
  expect(await blocksSaved(root, id)).toBe(false)
  touchVersion++
  width = 3
  ink = [0, 2, 4, 7]
  n++
  expect(await retryBlocks(root, id)).toBe(false)
  paint(root, id, 'se', [2], 'torso')
  expect(await resolveBlockPicture(root, id, choice)).toBe(true)
  // The same (1, 1) is now cell 4. Cell 1 is transparent and (3, 1) is outside.
  const earlier = choice === 'apply' ? { 0: 'torso', 4: 'head' } : {}
  expect(base.paint.brush).toEqual({ ...earlier, 2: 'torso' })
  expect(stepBlocks(root, id, 'se', true)).toBe(true)
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual(earlier)
  expect(stepBlocks(root, id, 'sw', true)).toBe(choice === 'apply')
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual(choice === 'apply' ? { 4: 'head' } : {})
})

it('지운 덩어리의 칠과 도형만 빼고 뒤 칠을 저장하고 되돌린다 · 4차 3', async () => {
  const [root, id] = asset()
  const initial = base
  base = addItem(base, '모자', 'head').sheet
  await opened(root, id)
  throwNext = true
  paint(root, id, 'sw', [flip(0)], 'extra_1')
  const sheet = blockSheet(root, id, 'se')!
  const shape = shapeFromDrag('hat', 'extra_1', 'circle', { x: 0, y: 0 }, { x: 1, y: 1 })
  editBlocks(root, id, 'se', diffSheet(sheet, putShape(sheet, shape)))
  paint(root, id, 'se', [1], 'head')
  paint(root, id, 'e', [2], 'torso')
  expect(await blocksSaved(root, id)).toBe(false)
  base = initial
  n++
  expect(await retryBlocks(root, id)).toBe(false)
  expect(blockSheet(root, id, 'se')!.paint.brush[0]).toBe('extra_1')
  expect(await resolveBlockPicture(root, id, 'apply')).toBe(false)
  expect(await resolveBlockPicture(root, id, 'discard')).toBe(true)
  expect(saves).toEqual(['se', 'e'])
  expect(base.paint).toEqual({ brush: { 1: 'head' }, shapes: [] })
  expect(east).toEqual({ 2: 'torso' })
  expect(stepBlocks(root, id, 'se', true)).toBe(true)
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({})
  expect(stepBlocks(root, id, 'sw', true)).toBe(false)
  expect(stepBlocks(root, id, 'se', true)).toBe(false)
})

it('한 편집 안에서도 지운 덩어리만 빼고 유효한 칠과 되돌리기를 보존한다 · 4차 3', async () => {
  const [root, id] = asset()
  const initial = base
  base = addItem(base, '모자', 'head').sheet
  await opened(root, id)
  throwNext = true
  editBlocks(root, id, 'se', { brush: { 0: 'extra_1', 1: 'head', 2: null }, put: [], remove: [], items: null })
  expect(await blocksSaved(root, id)).toBe(false)
  base = initial
  n++
  expect(await retryBlocks(root, id)).toBe(false)
  expect(blockSheet(root, id, 'se')!.paint.brush[0]).toBe('extra_1')
  expect(await resolveBlockPicture(root, id, 'apply')).toBe(false)
  expect(await resolveBlockPicture(root, id, 'discard')).toBe(true)
  expect(base.paint.brush).toEqual({ 1: 'head', 2: null })
  expect(stepBlocks(root, id, 'se', true)).toBe(true)
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({})
  expect(stepBlocks(root, id, 'se', false)).toBe(true)
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({ 1: 'head', 2: null })
})

it('외부 실행으로 거절된 칠은 다시 시도할 수 있고 이전 칠의 되돌리기를 막지 않는다 · 3차 7', async () => {
  const [root, id] = asset()
  await opened(root, id)
  paint(root, id, 'se', [0], 'head')
  await blocksSaved(root, id)
  reject = true
  paint(root, id, 'sw', [flip(0)], 'torso')
  expect(await blocksSaved(root, id)).toBe(false)
  reject = false
  expect(stepBlocks(root, id, 'se', true)).toBe(true)
  expect(await retryBlocks(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({ 0: 'torso' })
  stepBlocks(root, id, 'sw', true)
  await blocksSaved(root, id)
  expect(base.paint.brush).toEqual({})
})

it('해시 충돌로 다시 읽은 다른 사람의 칠은 내 편집을 되돌려도 남는다', async () => {
  const [root, id] = asset()
  await opened(root, id)
  paint(root, id, 'se', [0], 'head')
  await blocksSaved(root, id)
  base = paintCells(base, [3], 'torso')
  n++
  paint(root, id, 'se', [1], 'head')
  expect(await blocksSaved(root, id)).toBe(true)
  stepBlocks(root, id, 'se', true)
  stepBlocks(root, id, 'se', true)
  await blocksSaved(root, id)
  expect(base.paint.brush).toEqual({ 3: 'torso' })
})

it.each(['sw', 'e'] as const)('%s에서 쓰는 덩어리는 추가를 되돌리기 전에 칠을 먼저 되돌린다', async dir => {
  const [root, id] = asset()
  await opened(root, id)
  const first = blockSheet(root, id, 'se')!
  editBlocks(root, id, 'se', diffSheet(first, addItem(first, '모자', 'head').sheet))
  paint(root, id, dir, [2], 'extra_1')
  expect(stepBlocks(root, id, 'se', true)).toBe(false)
  expect(stepBlocks(root, id, dir, true)).toBe(true)
  expect(stepBlocks(root, id, 'se', true)).toBe(true)
  expect(stepBlocks(root, id, dir, false)).toBe(false)
  expect(stepBlocks(root, id, 'se', false)).toBe(true)
  expect(stepBlocks(root, id, dir, false)).toBe(true)
  expect(await blocksSaved(root, id)).toBe(true)
  expect(blockSheet(root, id, dir)!.paint.brush).toEqual({ 2: 'extra_1' })
})

const waiting = (): BlockView['candidate'] => ({
  runId: 'r', hash: 'c', direction: 'se', joints: [], parts: [], outside: [], emptyParts: [], problems: []
})

it.each([1, 60])('저장보다 나중에 시작한 읽기의 후보를 지킨다 · 읽기 %dms · 4차 6', async delay => {
  const [root, id] = asset()
  await opened(root, id)
  saveDelay = 25
  paint(root, id, 'se', [0], 'head')
  const saving = blocksSaved(root, id)
  candidate = waiting()
  // A candidate can share the hash of the acknowledged paint.
  openDelay = delay
  const reading = openBlocks(root, id)
  await saving
  expect(blocksHold(root, id)).toBe(true)
  await reading
  expect(blocksHold(root, id)).toBe(true)
  candidate = null
  expect(await actBlocks(root, id, async () => ({ ok: true, value: view() }))).toBeNull()
  expect(blocksHold(root, id)).toBe(false)
})

it('저장 중 다시 읽기가 실패하면 저장 성공 뒤에도 보류하고 재확인 뒤에만 푼다 · 4차 6', async () => {
  const [root, id] = asset()
  await opened(root, id)
  saveDelay = 25
  paint(root, id, 'se', [0], 'head')
  offline = true
  await openBlocks(root, id)
  expect(await blocksSaved(root, id)).toBe(true)
  expect(blocksHold(root, id)).toBe(true)
  offline = false
  await openBlocks(root, id)
  expect(blocksHold(root, id)).toBe(false)
  expect(stepBlocks(root, id, 'se', true)).toBe(true)
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush).toEqual({})
})

it.each([true, false])('외부 후보에 대기 중인 칠을 섞지 않고 후보를 처리한 뒤 저장한다 · 받기 %s', async accepted => {
  const [root, id] = asset()
  await opened(root, id)
  reject = true
  paint(root, id, 'sw', [flip(2)], 'head')
  expect(await blocksSaved(root, id)).toBe(false)
  candidate = waiting()
  expect(await retryBlocks(root, id)).toBe(false)
  expect(blockSheet(root, id, 'se')!.paint.brush).toEqual({})
  expect(await actBlocks(root, id, async hash => {
    expect(hash).toBe(view().hash)
    candidate = null
    n++
    return { ok: true, value: { ...view(), accepted } }
  })).toBeNull()
  reject = false
  expect(blockSheet(root, id, 'se')!.paint.brush).toEqual({ 2: 'head' })
  expect(await retryBlocks(root, id)).toBe(true)
  expect(saves).toEqual(['se'])
  expect(base.paint.brush).toEqual({ 2: 'head' })
})

it.each([true, false])('첫 읽기 실패와 후보는 계산을 막고 해결하면 풀린다 · 받기 %s · 3차 6, 9', async accepted => {
  const [root, id] = asset()
  offline = true
  candidate = waiting()
  expect(blocksHold(root, id)).toBe(true)
  await openBlocks(root, id)
  expect(blocksHold(root, id)).toBe(true)
  offline = false
  await retryBlocks(root, id)
  expect(blocksHold(root, id)).toBe(true)
  await actBlocks(root, id, async () => {
    candidate = null
    return { ok: true, value: { ...view(), accepted } }
  })
  expect(blocksHold(root, id)).toBe(false)
  const returning = openBlocks(root, id)
  expect(blocksHold(root, id)).toBe(true)
  await returning
  expect(blocksHold(root, id)).toBe(false)
})

it('다시 읽는 동안과 읽기 실패 후에는 이전 후보로 작업하지 못한다 · 3차 8, 10', async () => {
  const [root, id] = asset()
  candidate = waiting()
  await opened(root, id)
  const act = vi.fn(async () => ({ ok: true as const, value: view() }))
  offline = true
  const reading = openBlocks(root, id)
  expect(await actBlocks(root, id, act)).toBeTruthy()
  await reading
  expect(await actBlocks(root, id, act)).toBeTruthy()
  expect(act).not.toHaveBeenCalled()
  offline = false
  await retryBlocks(root, id)
  expect(await actBlocks(root, id, act)).toBeNull()
})

it('앱을 닫았다 다시 열면 남은 도형을 한 번만 저장한다 · 3차 5, 11', async () => {
  const [root, id] = asset()
  const data = new Map<string, string>()
  const storage = { getItem: (k: string) => data.get(k), setItem: (k: string, v: string) => data.set(k, v), removeItem: (k: string) => data.delete(k) }
  Object.assign(window, { localStorage: storage })
  await opened(root, id)
  throwNext = true
  const sheet = blockSheet(root, id, 'se')!
  const shape = shapeFromDrag(newShapeId(sheet), 'head', 'circle', { x: 0, y: 0 }, { x: 1, y: 1 })
  editBlocks(root, id, 'se', diffSheet(sheet, putShape(sheet, shape)))
  expect(await blocksSaved(root, id)).toBe(false)
  vi.resetModules()
  const fresh = await import('../../src/renderer/workspace/assets/blocks/useBlocks')
  await fresh.openBlocks(root, id)
  expect(fresh.blockSheet(root, id, 'sw')!.paint.shapes).toHaveLength(1)
  expect(await fresh.retryBlocks(root, id)).toBe(true)
  expect(base.paint.shapes).toEqual([shape])
  expect(data.size).toBe(0)
})

it('저장 재시도는 다른 창이 같은 칸에 칠한 값을 덮지 않는다', async () => {
  const [root, id] = asset()
  await opened(root, id)
  throwNext = true
  paint(root, id, 'se', [0], 'head')
  expect(await blocksSaved(root, id)).toBe(false)
  base = paintCells(base, [0], 'torso')
  n++
  expect(await retryBlocks(root, id)).toBe(false)
  expect(base.paint.brush).toEqual({ 0: 'torso' })
  expect(await resolveBlockPicture(root, id, 'apply')).toBe(true)
  expect(base.paint.brush[0]).toBe('head')
  expect(stepBlocks(root, id, 'se', true)).toBe(true)
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush[0]).toBe('torso')
})

it('목록을 고친 사이에 같은 ID가 생기면 재시도는 멈추고 최신으로 열 수 있다', async () => {
  const [root, id] = asset()
  await opened(root, id)
  throwNext = true
  editBlocks(root, id, 'se', diffSheet(base, addItem(base, '모자', 'head').sheet))
  expect(await blocksSaved(root, id)).toBe(false)
  paint(root, id, 'e', [3], 'extra_1')
  base = addItem(base, '가방', 'torso').sheet
  n++
  expect(await retryBlocks(root, id)).toBe(false)
  expect(base.items.at(-1)?.name).toBe('가방')
  expect(await resolveBlockPicture(root, id, 'apply')).toBe(false)
  expect(await resolveBlockPicture(root, id, 'discard')).toBe(false)
  expect(await resolveBlockPicture(root, id, 'apply')).toBe(false)
  expect(await resolveBlockPicture(root, id, 'discard')).toBe(true)
  expect(east).toEqual({})
  expect(blockSheet(root, id, 'se')!.items).toEqual(base.items)
})

it('대기열 갱신에 실패하면 그 전의 칠만 되살리지 않는다', async () => {
  const [root, id] = asset()
  const data = new Map<string, string>()
  Object.assign(window, { localStorage: {
    getItem: (k: string) => data.get(k),
    setItem: (k: string, v: string) => {
      if (data.has(k)) throw new Error('quota')
      data.set(k, v)
    },
    removeItem: (k: string) => data.delete(k)
  } })
  await opened(root, id)
  throwNext = true
  paint(root, id, 'se', [0], 'head')
  expect(await blocksSaved(root, id)).toBe(false)
  paint(root, id, 'se', [0], 'torso')
  expect(await blocksSaved(root, id)).toBe(false)
  vi.resetModules()
  const fresh = await import('../../src/renderer/workspace/assets/blocks/useBlocks')
  await fresh.openBlocks(root, id)
  expect(fresh.blockSheet(root, id, 'se')!.paint.brush[0]).not.toBe('head')
  expect(await retryBlocks(root, id)).toBe(true)
  expect(base.paint.brush[0]).toBe('torso')
})

it('저장 후 대기열을 지울 수 없으면 빈 목록을 써서 다시 열 때 옛 칠을 막는다', async () => {
  const [root, id] = asset()
  let stored: string | null = JSON.stringify([{ direction: 'se', picture: '1:touch:first',
    patch: { brush: { 0: 'head' }, put: [], remove: [], items: null } }])
  Object.assign(window, { localStorage: {
    getItem: () => stored, setItem: (_: string, v: string) => { stored = v },
    removeItem: () => { throw new Error('denied') }
  } })
  await openBlocks(root, id)
  expect(await retryBlocks(root, id)).toBe(false)
  expect(await resolveBlockPicture(root, id, 'apply')).toBe(true)
  expect(await blocksSaved(root, id)).toBe(true)
  expect(base.paint.brush[0]).toBe('head')
  expect(JSON.parse(stored ?? 'null')).toEqual([])
})

it('무작위 칠과 외부 칠이 겹칠 때만 재시도가 멈추고 최신 칠을 남긴다', async () => {
  let seed = 711
  const cell = () => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 16) % 16
  saveDelay = openDelay = 0
  for (let i = 0; i < 24; i++) {
    base = { ...base, paint: { brush: {}, shapes: [] } }
    n++
    const [root, id] = asset()
    await opened(root, id)
    const mine = [cell(), cell(), cell()]
    const other = i % 2 ? cell() : mine[0]
    throwNext = true
    paint(root, id, 'se', mine, 'head')
    expect(await blocksSaved(root, id)).toBe(false)
    base = paintCells(base, [other], 'torso')
    n++
    const collision = mine.includes(other)
    expect(await retryBlocks(root, id)).toBe(!collision)
    if (collision) expect(await resolveBlockPicture(root, id, 'discard')).toBe(true)
    expect(base.paint.brush[other]).toBe('torso')
    if (!collision) for (const c of mine) expect(base.paint.brush[c]).toBe('head')
  }
})

it('같은 칸의 첫 대기 획과 외부 저장이 같아도 그 뒤의 획을 자동으로 덮지 않는다', async () => {
  const [root, id] = asset()
  await opened(root, id)
  throwNext = true
  paint(root, id, 'se', [0], 'head')
  paint(root, id, 'se', [0], 'torso')
  expect(await blocksSaved(root, id)).toBe(false)
  base = paintCells(base, [0], 'head')
  n++
  expect(await retryBlocks(root, id)).toBe(false)
  expect(base.paint.brush[0]).toBe('head')
  expect(await resolveBlockPicture(root, id, 'apply')).toBe(true)
  expect(base.paint.brush[0]).toBe('torso')
})

it('이전 버전 대기열의 칠은 사용자가 다시 적용할 수 있다', async () => {
  const [root, id] = asset()
  const patch = { brush: { 0: 'head' }, put: [], remove: [], items: null }
  let old = JSON.stringify([{ direction: 'se', picture: '1:touch:first', patch }])
  Object.assign(window, { localStorage: { getItem: () => old, removeItem: () => { old = '' } } })
  await openBlocks(root, id)
  expect(await retryBlocks(root, id)).toBe(false)
  expect(await resolveBlockPicture(root, id, 'apply')).toBe(true)
  expect(base.paint.brush[0]).toBe('head')
  expect(old).toBe('')
})

it.each([false, true])('보관된 획과 다음 획이 모두 남는다 · 다른 창 %s', async separate => {
  const [root, id] = asset()
  const data = new Map<string, string>()
  Object.assign(window, { localStorage: {
    getItem: (k: string) => data.get(k),
    setItem: (k: string, v: string) => {
      if (data.has(k)) throw new Error('quota')
      data.set(k, v)
    },
    removeItem: (k: string) => data.delete(k)
  } })
  await opened(root, id)
  vi.resetModules()
  const other = await import('../../src/renderer/workspace/assets/blocks/useBlocks')
  await other.openBlocks(root, id)
  reject = true
  paint(root, id, 'se', [0], 'head')
  expect(await blocksSaved(root, id)).toBe(false)
  const patch = { brush: { 1: 'torso' }, put: [], remove: [], items: null }
  if (separate) {
    other.editBlocks(root, id, 'se', patch)
    expect(await other.blocksSaved(root, id)).toBe(false)
  } else {
    editBlocks(root, id, 'se', patch)
    expect(await blocksSaved(root, id)).toBe(false)
  }
  vi.resetModules()
  const fresh = await import('../../src/renderer/workspace/assets/blocks/useBlocks')
  await fresh.openBlocks(root, id)
  expect(fresh.blockSheet(root, id, 'se')!.paint.brush).toEqual({ 0: 'head', 1: 'torso' })
})
