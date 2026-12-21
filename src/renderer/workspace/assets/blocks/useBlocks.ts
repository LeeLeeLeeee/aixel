import { useEffect, useState, useSyncExternalStore } from 'react'
import { mirrorSheet, type BlockDirection, type BlockSheet, type BlockView } from '../../../../shared/blocks'
import type { Direction } from '../../../../shared/rig'
import type { RunView } from '../../../../shared/runs'
import { applyPatches, diffSheet, emptyPatch, type SheetPatch } from './blockEdit'
import { BlockHistory } from './blockHistory'

type Result = Awaited<ReturnType<typeof window.aixelBlocks.open>>
type Write = { direction: Direction; picture: string; patch: SheetPatch; before?: BlockSheet; width?: number; from?: Direction }
type PictureChoice = 'apply' | 'discard'
interface Store {
  root: string
  assetId: string
  view: BlockView | null
  reading: Promise<Result> | null
  readError: string | null
  sending: Promise<boolean> | null
  saveRevision: number
  acting: boolean
  saveError: string | null
  notice: string | null
  line: Write[]
  history: Map<Direction, BlockHistory>
  stored: string | null
  localError: boolean
}

const stores = new Map<string, Store>()
let revision = 0
const listeners = new Set<() => void>()
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => { listeners.delete(f) }
}
function emit(): void {
  revision++
  for (const f of listeners) f()
}

const key = (root: string, id: string) => 'blocks:pending:' + JSON.stringify([root, id])

function storeOf(root: string, assetId: string): Store {
  const k = key(root, assetId)
  const found = stores.get(k)
  if (found) return found
  let line: Write[] = []
  let stored = null
  try {
    stored = window.localStorage?.getItem(k) ?? null
    line = JSON.parse(stored ?? '[]')
  } catch {
    // The save itself still works when browser storage is unavailable.
  }
  const s: Store = {
    root, assetId, view: null, reading: null, readError: null, sending: null, saveRevision: 0, acting: false,
    saveError: line.length ? '저장하지 못한 편집이 남아 있습니다' : null, notice: null, line, history: new Map(), stored, localError: false
  }
  stores.set(k, s)
  return s
}

// Keep only unacknowledged changes, including an eraser (null) and clearing an override (clear).
function persist(s: Store): void {
  const k = key(s.root, s.assetId)
  s.localError = true
  try {
    const storage = window.localStorage
    if (!storage || (storage.getItem(k) ?? null) !== s.stored) return
    const next = s.line.length ? JSON.stringify(s.line) : null
    if (next) storage.setItem(k, next)
    else storage.removeItem(k)
    s.stored = next
    s.localError = false
  } catch {
    // A shorter queue can still be stale (e.g. the last stroke undid the first).
    try {
      if (s.stored && window.localStorage.getItem(k) === s.stored) {
        if (s.line.length) {
          window.localStorage.removeItem(k)
          s.stored = null
          return
        }
        window.localStorage.setItem(k, '[]')
        s.stored = '[]'
        s.localError = false
      }
    } catch {
      // Keep the live queue and the warning if storage itself is unavailable.
    }
  }
}

const target = (s: Store) => ({ root: s.root, assetId: s.assetId })
const find = (s: Store, dir: Direction) => s.view?.directions.find(d => d.direction === dir)
// Same book and drawing keys as load() in core/stages/blocks. Direction is stored separately.
const picture = (view: BlockView | null, d: BlockDirection) => `${view?.touch?.version}:${view?.touch?.hash}:${d.pictureUrl}`
const pictureError = '그림 판이 바뀜 · 덩어리에서 이전 편집 확인'

const editConflict = '같은 칸이나 도형, 목록이 바뀌어 저장 보류'

// Compare only the cells and shapes this edit will replace. Missing and erased (null) differ.
function affected(sheet: BlockSheet, patch: SheetPatch): BlockSheet {
  const cells = [...Object.keys(patch.brush).map(Number), ...patch.clear ?? []]
  const brush = Object.fromEntries(cells.filter(c => Object.hasOwn(sheet.paint.brush, c)).map(c => [c, sheet.paint.brush[c]]))
  const ids = new Set([...patch.remove, ...patch.put.map(shape => shape.id)])
  const shapes = sheet.paint.shapes.filter(shape => patch.order || ids.has(shape.id))
  const used = new Set([...Object.values(patch.brush), ...patch.put.map(shape => shape.blockId)])
  const items = patch.items ? sheet.items : sheet.items.filter(item => used.has(item.id))
  return { items, paint: { brush, shapes } }
}

function changedPicture(s: Store) {
  const first = s.line[0]
  if (!first || !s.view || s.view.runId || s.readError || s.sending) return null
  const d = find(s, first.direction)
  const same = !!d && !d.mirrorOf && picture(s.view, d) === first.picture
  if (same && s.saveError !== editConflict) return null
  const matches = (w: Write) => w.direction === first.direction && w.picture === first.picture
  const writes = s.line.filter(matches)
  const list = writes.some(w => w.patch.items)
  // A brush can be reapplied at the same coordinates. An item or shape ID may now mean something else.
  const canApply = !!d && !d.mirrorOf && (same ? writes.every(({ patch, before }) =>
    before && !patch.items && !patch.order && !patch.put.length && !patch.remove.length &&
    !diffSheet(affected(before, patch), affected(d.sheet, patch)).items
  ) : !list || d.direction === s.view.base)
  return { same, list, direction: first.direction, count: writes.length, canApply, matches }
}

// Paths and raw IPC errors belong only in the error dialog.
function reason(error: string): string {
  if (error.includes('다시 열어')) return '그림이나 덩어리가 바뀜'
  if (error.includes('덩어리 실행')) return '덩어리 실행 중'
  if (error.includes('다른 방향에서')) return '다른 방향에서 이 덩어리를 사용 중'
  if (error.includes('이름과 연결')) return '이름과 연결, 도형과 칠한 위치 확인'
  if (error.includes('ENOSPC')) return '저장 공간 부족'
  if (/EACCES|EPERM/.test(error)) return '접근 권한 없음'
  return '작업 거절 · 위쪽 오류에서 원인 확인'
}

function setView(s: Store, view: BlockView, saved = false): void {
  s.reading = null
  if (!saved) s.readError = null
  for (const d of view.directions) {
    const old = find(s, d.direction)
    const history = s.history.get(d.direction)
    if (!history) continue
    if (!old || d.mirrorOf || picture(view, d) !== picture(s.view, old)) {
      s.history.delete(d.direction)
      continue
    }
    if (saved || view.hash === s.view?.hash) continue
    // Project pending edits on both sides. A lost save reply is not a new stroke.
    const change = diffSheet(original(s, old), original(s, d))
    if (emptyPatch(change)) continue
    if (d.touched === false && !s.line.some(w => w.direction === d.direction)) s.history.delete(d.direction)
    else history.add(null, change)
  }
  s.view = view
}

async function fetchView(s: Store): Promise<Result> {
  try {
    return await window.aixelBlocks.open(target(s))
  } catch {
    return { ok: false, error: '연결 끊김' }
  }
}

async function read(s: Store): Promise<boolean> {
  const reading = fetchView(s)
  s.reading = reading
  emit()
  const result = await reading
  if (s.reading !== reading) return false
  s.reading = null
  if (result.ok) setView(s, result.value)
  else {
    s.readError = result.error === '연결 끊김' ? result.error : reason(result.error)
    if (s.line.length && !s.sending) s.saveError ??= '덩어리 읽기 실패'
  }
  emit()
  return result.ok
}

export async function openBlocks(root: string, assetId: string): Promise<void> {
  await read(storeOf(root, assetId))
}

// Earlier writes may have added an item, so check against the list at this point in the queue.
function withoutDeletedItems(patch: SheetPatch, sheet: BlockSheet): SheetPatch {
  const ids = new Set((patch.items ?? sheet.items).map(i => i.id))
  const cells = Object.entries(patch.brush)
  const kept = cells.filter(([, id]) => id === null || ids.has(id))
  const put = patch.put.filter(shape => ids.has(shape.blockId))
  if (cells.length === kept.length && put.length === patch.put.length) return patch
  return { ...patch, brush: Object.fromEntries(kept), put }
}

// The whole book has one hash. Send on the original drawing, one write at a time.
async function drain(s: Store): Promise<boolean> {
  let refreshed = false
  while (s.line.length && s.view && !s.saveError && !s.readError) {
    const write = s.line[0]
    const { direction, picture: expected } = write
    const d = find(s, direction)
    if (!d || d.mirrorOf || picture(s.view, d) !== expected) {
      s.saveError = pictureError
      return false
    }
    if (s.view.runId) {
      s.saveError = s.view.candidate ? '후보를 받거나 「덩어리 고치기」 먼저' : '덩어리 실행 중'
      return false
    }
    const patch = withoutDeletedItems(write.patch, d.sheet)
    if (patch !== write.patch) {
      s.notice = '지운 덩어리에 대한 편집은 건너뛰었습니다'
      s.history.get(direction)?.replace(write.patch, patch)
      write.patch = patch
      const skipped = emptyPatch(patch)
      if (skipped) s.line.shift()
      persist(s)
      if (skipped) continue
    }
    const sheet = applyPatches(d.sheet, [patch])
    if (emptyPatch(diffSheet(d.sheet, sheet))) {
      s.line.shift()
      persist(s)
      continue
    }
    if (!write.before || !emptyPatch(diffSheet(affected(write.before, patch), affected(d.sheet, patch)))) {
      s.saveError = editConflict
      return false
    }
    const hash = s.view.hash
    let result: Result
    try {
      result = await window.aixelBlocks.save(target(s), { hash, direction, sheet })
    } catch {
      s.saveError = '연결 끊김'
      return false
    }
    if (!result.ok) {
      if (!refreshed && result.error.includes('다시 열어')) {
        refreshed = true
        if (await read(s) && !s.view.runId) continue
      }
      s.saveError = reason(result.error)
      return false
    }
    // Keep our stroke pending while a tab reads. A candidate can share the saved book's hash.
    while (s.reading) await s.reading
    if (!s.view.runId && !s.view.candidate && s.view.hash === hash) setView(s, result.value, true)
    s.saveRevision++
    s.line.shift()
    persist(s)
    refreshed = false
    emit()
  }
  return !s.line.length
}

function send(s: Store): Promise<boolean> {
  if (s.sending) return s.sending
  if (!s.line.length || s.saveError || s.readError) return Promise.resolve(!s.line.length)
  s.sending = drain(s).finally(() => {
    s.sending = null
    emit()
  })
  return s.sending
}

export async function blocksSaved(root: string, assetId: string): Promise<boolean> {
  const s = storeOf(root, assetId)
  if (!s.view && !await read(s)) return false
  return send(s)
}

export async function retryBlocks(root: string, assetId: string): Promise<boolean> {
  const s = storeOf(root, assetId)
  if (s.reading || s.sending || s.acting || !await read(s)) return false
  s.saveError = null
  const saving = send(s)
  emit()
  return saving
}

// Cell indices depend on width. Shapes already use (x, y) coordinates.
function onPicture(w: Write, d: BlockDirection, ink: Set<number>): SheetPatch {
  const width = w.width ?? d.width
  const cell = (c: number) => {
    const x = c % width
    const next = Math.floor(c / width) * d.width + x
    return x < d.width && ink.has(next) ? next : null
  }
  const brush: SheetPatch['brush'] = {}
  for (const [c, id] of Object.entries(w.patch.brush)) {
    const next = cell(Number(c))
    if (next !== null) brush[next] = id
  }
  const clear = w.patch.clear?.map(cell).filter(c => c !== null)
  return { ...w.patch, brush, clear }
}

export async function resolveBlockPicture(root: string, assetId: string, choice: PictureChoice): Promise<boolean> {
  const s = storeOf(root, assetId)
  const change = changedPicture(s)
  if (!change || !s.view || s.reading || s.acting) return Promise.resolve(false)
  if (choice === 'discard') {
    if (change.same && !await read(s)) return false
    if (change.same) s.history.delete(change.direction)
    s.line = s.line.filter(w => !change.matches(w))
  } else {
    const d = find(s, change.direction)
    if (!d || !change.canApply) return Promise.resolve(false)
    const ink = new Set(d.ink)
    const next = picture(s.view, d)
    let prior = d.sheet
    const moved: { direction: Direction; patch: SheetPatch }[] = []
    s.line = s.line.flatMap(w => {
      if (!change.matches(w)) return [w]
      const patch = change.same ? w.patch : onPicture(w, d, ink)
      if (emptyPatch(patch)) return []
      moved.push({ direction: w.from ?? d.direction, patch })
      const before = affected(prior, patch)
      prior = applyPatches(prior, [patch])
      return [{ ...w, picture: next, width: d.width, patch, before }]
    })
    if (change.same) s.history.delete(d.direction)
    const history = s.history.get(d.direction) ?? new BlockHistory(d.sheet)
    history.prepend(moved)
    s.history.set(d.direction, history)
  }
  persist(s)
  s.saveError = null
  const saving = send(s)
  emit()
  return saving
}

function original(s: Store, d: BlockDirection): BlockSheet {
  if (!s.line.length) return d.sheet
  const expected = picture(s.view, d)
  const patches = s.line.filter(w => w.direction === d.direction && w.picture === expected).map(w => w.patch)
  const sheet = applyPatches(d.sheet, patches)
  const base = s.view?.directions[0]
  const items = base && s.line.findLast(w => w.patch.items && w.picture === picture(s.view, base))?.patch.items
  return items ? { ...sheet, items } : sheet
}

export function blockSheet(root: string, assetId: string, direction: Direction): BlockSheet | null {
  const s = storeOf(root, assetId)
  const d = find(s, direction)
  if (!d) return null
  if (s.view?.candidate) return d.sheet
  if (!d.mirrorOf) return original(s, d)
  const src = find(s, d.mirrorOf)!
  return mirrorSheet(original(s, src), d.width, s.view?.sidePairs)
}

function queue(s: Store, d: BlockDirection, from: Direction, patch: SheetPatch): void {
  if (!emptyPatch(patch)) {
    s.notice = null
    s.line.push({ direction: d.direction, picture: picture(s.view, d), width: d.width, from, patch, before: affected(original(s, d), patch) })
    persist(s)
    void send(s)
  }
  emit()
}

export function editBlocks(root: string, assetId: string, direction: Direction, change: SheetPatch): boolean {
  const s = storeOf(root, assetId)
  const d = find(s, direction)
  if (!d || emptyPatch(change) || s.acting || s.view?.runId) return false
  if (change.items && direction !== s.view?.base) return false
  const src = d.mirrorOf ? find(s, d.mirrorOf)! : d
  const before = original(s, src)
  let patch = change
  if (d.mirrorOf) {
    const shown = mirrorSheet(before, d.width, s.view?.sidePairs)
    const after = applyPatches(shown, [change])
    patch = diffSheet(before, mirrorSheet(after, d.width, s.view?.sidePairs))
  }
  const history = s.history.get(src.direction) ?? new BlockHistory(before)
  history.add(direction, patch)
  s.history.set(src.direction, history)
  queue(s, src, direction, patch)
  return true
}

export function stepBlocks(root: string, assetId: string, direction: Direction, undo: boolean): boolean {
  const s = storeOf(root, assetId)
  const src = find(s, find(s, direction)?.mirrorOf ?? direction)
  if (!src || s.acting || s.view?.runId) return false
  const history = s.history.get(src.direction)
  const stroke = history?.next(direction, undo)
  if (!stroke || !history) return false
  const before = original(s, src)
  const replay = history.toggled(stroke)
  const after = src.direction === s.view?.base ? replay : { ...replay, items: before.items }
  // The item list belongs to the base, while its users can be in other directions.
  const ids = new Set(after.items.map(i => i.id))
  const missing = ({ paint }: BlockSheet) => paint.shapes.some(x => !ids.has(x.blockId)) ||
    Object.values(paint.brush).some(id => id && !ids.has(id))
  if (missing(after)) return false
  if (stroke.patch.items && s.view?.directions.some(d => d !== src && !d.mirrorOf &&
    (d.touched !== false || s.line.some(w => w.direction === d.direction)) && missing(original(s, d)))) return false
  stroke.active = !stroke.active
  queue(s, src, direction, diffSheet(before, after))
  return true
}

// Requests must use the acknowledged hash. An external candidate can be resolved
// before retrying local edits that were refused while that run was active.
export async function actBlocks(root: string, assetId: string, call: (hash: string) => Promise<Result>): Promise<string | null> {
  const s = storeOf(root, assetId)
  if (!s.view || s.reading || s.readError || s.acting) return '불러오는 중'
  s.acting = true
  emit()
  try {
    if (!s.view.candidate && !await send(s)) return '덩어리 저장 실패'
    if (s.reading || s.readError) return '덩어리 다시 읽기 필요'
    const result = await call(s.view.hash)
    if (!result.ok) {
      if (result.error.includes('다시 열어')) await read(s)
      return result.error
    }
    setView(s, result.value)
    return null
  } catch {
    await read(s)
    return '연결 끊김'
  } finally {
    s.acting = false
    emit()
  }
}

const going = (run: RunView): boolean => run.state === 'queued' || run.state === 'running'
const snapshot = () => revision

export function useBlockSaveRevision(root: string, assetId: string): number {
  return useSyncExternalStore(subscribe, () => stores.get(key(root, assetId))?.saveRevision ?? 0)
}

export function useBlocks(root: string, assetId: string, runs: RunView[]) {
  const s = storeOf(root, assetId)
  useSyncExternalStore(subscribe, snapshot)
  const [opened, setOpened] = useState<Store | null>(null)
  const run = runs.find(r => r.runId === s.view?.runId) ?? null
  const ended = run && !going(run) && !s.view?.candidate ? run.runId : null
  useEffect(() => {
    if (opened === s && !ended) return
    setOpened(s)
    void read(s)
  }, [s, ended])

  return {
    view: s.view, run, ready: opened === s && !!s.view && !s.reading && !s.readError,
    error: s.readError, saving: !!s.sending || !!s.line.length, saveError: s.saveError, localError: s.localError, acting: s.acting,
    notice: s.notice,
    conflict: changedPicture(s),
    resolvePicture: (choice: PictureChoice) => resolveBlockPicture(root, assetId, choice),
    sheetOf: (direction: Direction) => blockSheet(root, assetId, direction),
    canStep: (direction: Direction, undo: boolean) => !!s.history.get(find(s, direction)?.mirrorOf ?? direction)?.next(direction, undo),
    retry: () => retryBlocks(root, assetId),
    act: (call: (hash: string) => Promise<Result>) => actBlocks(root, assetId, call)
  }
}

// The status bar outlives the tab that made the edit.
export function useBlocksIssue(root: string | null) {
  useSyncExternalStore(subscribe, snapshot)
  const s = [...stores.values()].find(s => s.root === root && (s.saveError || s.readError))
  if (!s) return null
  const error = s.saveError ? '덩어리 저장 실패 · ' + (changedPicture(s)?.same === false ? pictureError : s.saveError) : '덩어리 읽기 실패 · ' + s.readError
  return {
    message: s.localError ? error + ' · 앱을 닫기 전에 저장 필요' : error,
    busy: !!s.sending || !!s.reading || s.acting,
    retry: () => retryBlocks(s.root, s.assetId)
  }
}

// Only the joints/pose screen runs the calculation. A failed read cannot rule
// out a candidate. On returning, check again even if the previous visit was clear.
export function blocksHold(root: string, assetId: string): boolean {
  const s = storeOf(root, assetId)
  return !!s.reading || !!s.readError || s.acting || !s.view || !!s.view.runId || !!s.view.candidate
}

export function useBlocksHold(root: string, assetId: string, runs: RunView[], active: boolean): boolean {
  const s = storeOf(root, assetId)
  useSyncExternalStore(subscribe, snapshot)
  const blocks = runs.filter(r => r.task.kind === 'blocks')
  const ended = blocks.filter(r => !going(r)).map(r => r.runId).join()
  useEffect(() => {
    if (active) void read(s)
  }, [active, s, ended])
  return !active || blocks.some(going) || blocksHold(root, assetId)
}
