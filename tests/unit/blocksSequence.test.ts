// A small board, two drawings and a mirror. The oracle knows no patches, save queue or IPC.
import { expect, it, vi } from 'vitest'
import type { BlockRequests, BlockShape, BlockSheet, BlockView } from '../../src/shared/blocks'
import { diffSheet, paintCells, putShape, removeShape } from '../../src/renderer/workspace/assets/blocks/blockEdit'
import { actBlocks, blockSheet, blocksSaved, editBlocks, openBlocks, stepBlocks, retryBlocks, resolveBlockPicture } from '../../src/renderer/workspace/assets/blocks/useBlocks'

const directions = ['se', 'sw', 'e'] as const
type Dir = typeof directions[number]
const source = (dir: Dir) => dir === 'sw' ? 'se' : dir
const flip = (cell: number) => cell ^ 3
const colors = ['head', 'torso', 'arm_l', 'arm_r']
const swap = (color: string) => color === 'arm_l' ? 'arm_r' : color === 'arm_r' ? 'arm_l' : color
const mirrorShape = (s: BlockShape) => ({ ...s, blockId: swap(s.blockId), center: { ...s.center, x: 3 - s.center.x }, angle: -s.angle })
const mirror = ({ items, paint }: BlockSheet): BlockSheet => ({ items, paint: {
  brush: Object.fromEntries(Object.entries(paint.brush).map(([c, v]) => [flip(+c), v && swap(v)])),
  shapes: paint.shapes.map(mirrorShape)
} })
const blank = (): BlockSheet => ({ items: colors.map(id => ({ id, name: id, parent: null })), paint: { brush: {}, shapes: [] } })
const read = (board: Record<'se' | 'e', BlockSheet>, d: Dir) => d === 'sw' ? mirror(board.se) : board[d]
const signature = (s: BlockSheet) => JSON.stringify([s.paint.brush, s.paint.shapes])

type Change = { cells: number[]; color: string | null } | { shape: BlockShape } | { remove: string }
function reference() {
  type Entry = { time: number; change: Change; dir: Dir }
  const stacks = () => ({ se: [] as Entry[], sw: [] as Entry[], e: [] as Entry[] })
  const undo = stacks(), redo = stacks()
  let time = 0
  function sheets() {
    const b = { se: blank(), e: blank() }
    for (const { dir, change } of Object.values(undo).flat().sort((a, b) => a.time - b.time)) {
      const { paint } = b[source(dir)]
      if ('cells' in change) {
        const id = change.color
        for (const c of change.cells) paint.brush[dir === 'sw' ? flip(c) : c] = dir === 'sw' && id ? swap(id) : id
      } else if ('remove' in change) {
        paint.shapes = paint.shapes.filter(s => s.id !== change.remove)
      } else {
        const s = dir === 'sw' ? mirrorShape(change.shape) : change.shape
        const index = paint.shapes.findIndex(x => x.id === s.id)
        if (index < 0) paint.shapes.push(s)
        else paint.shapes[index] = s
      }
    }
    return b
  }
  return {
    sheets,
    edit(dir: Dir, change: Change) {
      if ('cells' in change) {
        const brush = read(sheets(), dir).paint.brush
        const color = change.color
        const cells = change.cells.filter(c => brush[c] !== color)
        if (!cells.length) return
        change = { cells, color: change.color }
      }
      undo[dir].push({ time: time++, dir, change })
      redo[dir] = []
    },
    step(dir: Dir, back: boolean) {
      const e = (back ? undo : redo)[dir].pop()
      if (e) (back ? redo : undo)[dir].push(e)
    }
  }
}

const root = '/tmp/blocks-sequences'
function client(id: string) {
  return {
    returnToTab: () => openBlocks(root, id),
    edit(d: Dir, before: BlockSheet, after: BlockSheet) {
      editBlocks(root, id, d, diffSheet(before, after))
    },
    step(d: Dir, back: boolean) {
      stepBlocks(root, id, d, back)
    },
    async settle() {
      if (await blocksSaved(root, id) || await retryBlocks(root, id)) return
      // A lost reply and an identical edit from another window cannot be distinguished.
      expect(await resolveBlockPicture(root, id, 'apply')).toBe(true)
    }
  }
}

async function sequence(seed: number) {
  let x = seed
  function pick(n: number) {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    return (x >>> 0) % n
  }
  const model = reference(), disk = { se: blank(), e: blank() }
  const id = 'seq' + seed, ui = client(id)
  let revision = 0, fault = '', offline = false, candidate = false
  const hash = () => String(revision)
  const view = () => ({
    hash: hash(), base: 'se', accepted: false, runId: candidate ? 'r' : null, candidate: candidate ? { runId: 'r', direction: 'se' } : null,
    directions: directions.map(direction => ({
      direction, sheet: read(disk, direction), width: 4, height: 4, mirrorOf: direction === 'sw' ? 'se' : undefined
    }))
  }) as BlockView
  vi.stubGlobal('window', {
    setTimeout: () => 1, clearTimeout: () => {},
    addEventListener: () => {},
    aixelBlocks: {
      pending: async () => ({ id, waiting: [] }),
      keep: async () => {},
      async open() {
        const value = view()
        await Promise.resolve()
        return offline ? { ok: false, error: '읽기 실패' } : { ok: true, value }
      },
      async save(_: unknown, req: BlockRequests['save']) {
        await Promise.resolve()
        if (fault === 'ipc') throw Error('연결 끊김')
        if (fault === 'reject') return { ok: false, error: '저장 거절' }
        if (req.hash !== hash()) return { ok: false, error: '그림이나 덩어리가 바뀌었습니다. 다시 열어 주세요.' }
        const d = req.direction as Dir
        disk[source(d)] = d === 'sw' ? mirror(req.sheet) : req.sheet
        revision++
        if (fault === 'lost reply') throw Error('응답 끊김')
        return { ok: true, value: view() }
      }
    }
  })
  const trace: string[] = []
  let screen = '', saved = ''
  function check(onDisk = false) {
    const expected = model.sheets()
    for (const d of directions) {
      const want = signature(read(expected, d))
      if (!screen && signature(blockSheet(root, id, d)!) !== want) screen = trace.join(' ')
      if (onDisk && !saved && signature(read(disk, d)) !== want) saved = trace.join(' ')
    }
  }
  async function flush() {
    await blocksSaved(root, id)
    fault = ''
    offline = false
    await ui.settle()
    check(true)
  }
  await openBlocks(root, id)
  for (let i = 0; i < 24; i++) {
    const d = directions[pick(3)], op = pick(16)
    if (op === 15) {
      await flush()
      fault = ['stale', 'reject', 'ipc', 'lost reply'][pick(4)]
      trace.push(fault)
      if (fault === 'stale') { revision++; offline = true }
    } else if (op === 14) {
      await flush()
      candidate = true
      revision++
      await openBlocks(root, id)
      const decision = pick(2) ? 'accept' : 'discard'
      trace.push(decision)
      const error = await actBlocks(root, id, async seen => {
        if (seen !== hash() || !candidate) return { ok: false, error: '후보가 바뀜' }
        candidate = false
        revision++
        return { ok: true, value: { ...view(), accepted: decision === 'accept' } }
      })
      if (error) throw Error(seed + ' ' + error)
    } else if (op === 13) {
      trace.push('leave/return')
      await ui.returnToTab()
    } else if (op >= 9) {
      const back = op <= 11
      trace.push(d + (back ? '-' : '+'))
      model.step(d, back)
      ui.step(d, back)
    } else {
      const before = blockSheet(root, id, d)!
      const color = colors[pick(colors.length)]
      const shapes = read(model.sheets(), d).paint.shapes
      const selected = shapes[pick(shapes.length || 1)]
      let change: Change, after: BlockSheet
      if (op === 8 && selected) {
        change = { remove: selected.id }
        after = removeShape(before, selected.id)
      } else if (op >= 6) {
        const shape: BlockShape = op === 7 && selected ? { ...selected, angle: selected.angle + 15 } :
          { id: 's' + i, kind: 'rect', center: { x: pick(4), y: 1 }, width: 2, height: 1, angle: 30, blockId: color }
        change = { shape }
        after = putShape(before, shape)
      } else {
        const cells = [pick(4)]
        if (op === 2) cells.push(pick(4) + 4)
        change = { cells, color: op === 0 ? null : color }
        after = paintCells(before, cells, change.color)
      }
      trace.push(d + JSON.stringify(change))
      model.edit(d, change)
      ui.edit(d, before, after)
    }
    if (pick(3) === 0) await flush()
    check()
  }
  await flush()
  return { screen, saved }
}

for (const start of [82, 158197, 932471, 2041689]) {
  it('저장·방향·편집·되돌리기 순서 600개 · ' + start, async () => {
    let screen = 0, saved = 0, either = 0
    let first = ''
    try {
      for (let seed = start; seed < start + 600; seed++) {
        const result = await sequence(seed)
        if (result.screen) screen++
        if (result.saved) saved++
        if (result.screen || result.saved) either++
        if (!first && (result.saved || result.screen)) first = seed + ' ' + (result.saved || result.screen)
      }
    } finally {
      vi.unstubAllGlobals()
    }
    console.log({ start, screen, saved, either, first })
    expect(either).toBe(0)
  }, 60000)
}
