/**
 * W82 I5: the 덩어리 work of one character through `window.aixelBlocks` (contract-blocks.md).
 *
 * 2차 리뷰: one save line per asset. Every edit of any direction (paint, shape, list) is kept as the patch it made and
 * waits in that one line; the line sends one edit at a time, laid on its direction's newest saved sheet with the newest
 * hash. A refused edit alone leaves the line (its reason said once), the view is read again and the edits after it go
 * on. A failed call (IPC 예외) keeps the edit and the line tries again. The line lives outside the screen, so leaving
 * the screen does not drop edits. What the screen shows is the saved sheet with its direction's waiting edits on it.
 *
 * The line also keeps which cells, shapes and list each live edit touched (as the sheet they are saved to: a flipped
 * direction's cells are its source's flipped cells), so an undo takes back only what no later edit has covered.
 */
import { useCallback, useEffect, useState } from 'react'
import type { BlockSheet, BlockView } from '../../../../shared/blocks'
import type { Direction } from '../../../../shared/rig'
import type { RunView } from '../../../../shared/runs'
import { applyPatch, emptyPatch, type SheetPatch } from './blockEdit'

type Result = { ok: true; value: BlockView } | { ok: false; error: string }
const STALE = '다시 열어'
const RETRY_MS = 2000

interface Store {
  root: string
  assetId: string
  view: BlockView | null
  error: string | null
  /** An open has answered (the view or why not). */
  loaded: boolean
  /** Bumped whenever the view is replaced or must be read again: an open answered after that is dropped. */
  stamp: number
  line: { direction: Direction; patch: SheetPatch }[]
  sending: Promise<boolean> | null
  retry: number | null
  note: string | null
  /** Live edits: what each touched. An undone edit leaves; a redo comes back as a new one. */
  touched: Map<number, Set<string>>
  clock: number
  /** 2차 리뷰 (다): the 덩어리 tab was opened; the pose screen's automatic calculation waits. */
  entered: boolean
  listeners: Set<() => void>
}

const stores = new Map<string, Store>()

function storeOf(root: string, assetId: string): Store {
  const key = `${root}|${assetId}`
  let s = stores.get(key)
  if (!s) {
    s = { root, assetId, view: null, error: null, loaded: false, stamp: 0, line: [], sending: null, retry: null, note: null,
      touched: new Map(), clock: 0, entered: false, listeners: new Set() }
    stores.set(key, s)
  }
  return s
}

const emit = (s: Store): void => { for (const f of s.listeners) f() }

const setView = (s: Store, view: BlockView): void => {
  s.view = view
  s.error = null
  s.stamp += 1
}

const failed = (e: unknown): string => e instanceof Error ? e.message : String(e)

async function reopen(s: Store): Promise<void> {
  const stamp = s.stamp
  let result: Result
  try {
    result = await window.aixelBlocks.open({ root: s.root, assetId: s.assetId })
  } catch (e) {
    result = { ok: false, error: failed(e) }
  }
  s.loaded = true
  // 2차 리뷰 1: a save (or a request) answered meanwhile; its view is newer than this one.
  if (s.stamp === stamp) {
    if (result.ok) setView(s, result.value)
    else s.error = result.error
  }
  emit(s)
}

/** Reads the view again whatever was read before (after a refusal, a stale hash, a run's end). */
function readAgain(s: Store): Promise<void> {
  s.stamp += 1
  return reopen(s)
}

const savedSheet = (s: Store, direction: Direction): BlockSheet | null =>
  s.view?.directions.find((d) => d.direction === direction)?.sheet ?? null

/** What a patch of a direction touches, named on the sheet it is saved to. */
function touchedBy(s: Store, direction: Direction, patch: SheetPatch): Set<string> {
  const d = s.view?.directions.find((x) => x.direction === direction)
  const src = d?.mirrorOf ?? direction
  const w = d?.width ?? 0
  const cell = (c: number): number => d?.mirrorOf ? c + w - 1 - 2 * (c % w) : c
  return new Set([
    ...Object.keys(patch.brush).map((c) => `${src}:${cell(Number(c))}`),
    ...[...patch.put.map((x) => x.id), ...patch.remove].map((id) => `${src}:shape:${id}`),
    ...(patch.items ? ['items'] : [])
  ])
}

/** The patch without what a live edit after `since` touched. */
function uncovered(s: Store, direction: Direction, patch: SheetPatch, since: number): SheetPatch {
  const later = new Set<string>()
  for (const [seq, keys] of s.touched) if (seq > since) for (const k of keys) later.add(k)
  const hit = (p: Partial<SheetPatch>): boolean =>
    [...touchedBy(s, direction, { brush: {}, put: [], remove: [], items: null, ...p })].some((k) => later.has(k))
  const brush: SheetPatch['brush'] = {}
  for (const [c, id] of Object.entries(patch.brush)) if (!hit({ brush: { [Number(c)]: id } })) brush[Number(c)] = id
  return {
    brush,
    put: patch.put.filter((x) => !hit({ remove: [x.id] })),
    remove: patch.remove.filter((id) => !hit({ remove: [id] })),
    items: later.has('items') ? null : patch.items
  }
}

function queue(s: Store, direction: Direction, patch: SheetPatch): void {
  s.line.push({ direction, patch })
  emit(s)
  void send(s)
}

/** Sends the line in order; true when every edit was taken. */
function send(s: Store): Promise<boolean> {
  if (s.sending) return s.sending
  if (s.retry !== null) {
    window.clearTimeout(s.retry)
    s.retry = null
  }
  s.sending = (async () => {
    let all = true
    let retried = false
    if (!s.view) await reopen(s)
    while (s.line.length) {
      if (!s.view) {
        later(s)
        return false
      }
      const { direction, patch } = s.line[0]
      const base = savedSheet(s, direction)
      let result: Result
      try {
        result = base
          ? await window.aixelBlocks.save({ root: s.root, assetId: s.assetId }, { hash: s.view.hash, direction, sheet: applyPatch(base, patch) })
          : { ok: false, error: '방향을 찾지 못함' }
      } catch (e) {
        // 2차 리뷰 7 (바): the call failed, not the edit; it stays and the line goes again.
        s.note = `저장 잠시 못 함 · ${failed(e)} · 다시 저장함`
        later(s)
        return false
      }
      if (result.ok) {
        setView(s, result.value)
        s.line.shift()
        retried = false
        emit(s)
        continue
      }
      // Changed elsewhere: read again and lay the same edit on the new sheet once more.
      if (result.error.includes(STALE) && !retried) {
        retried = true
        await readAgain(s)
        continue
      }
      // 2차 리뷰 3 (라): this edit alone is refused; read again and lay the ones after it on that.
      all = false
      retried = false
      s.line.shift()
      s.note = `저장 못 함 · ${result.error}`
      await readAgain(s)
    }
    return all
  })().finally(() => {
    s.sending = null
    emit(s)
  })
  emit(s)
  return s.sending
}

function later(s: Store): void {
  if (s.retry !== null) return
  s.retry = window.setTimeout(() => {
    s.retry = null
    void send(s)
  }, RETRY_MS)
}

/** The sheet shown for a direction: the saved one with its waiting edits. */
export function blockSheet(root: string, assetId: string, direction: Direction): BlockSheet | null {
  const s = storeOf(root, assetId)
  const saved = savedSheet(s, direction)
  return saved && s.line.filter((p) => p.direction === direction).reduce((sheet, p) => applyPatch(sheet, p.patch), saved)
}

/** An edit: shown now, saved after every edit before it. Its number (for undo), or null when it changes nothing. */
export function editBlocks(root: string, assetId: string, direction: Direction, patch: SheetPatch): number | null {
  if (emptyPatch(patch)) return null
  const s = storeOf(root, assetId)
  s.clock += 1
  s.touched.set(s.clock, touchedBy(s, direction, patch))
  queue(s, direction, patch)
  return s.clock
}

/**
 * 2차 리뷰 4 (마): takes edit `seq` back with `back`, only where no later live edit (any direction) has covered it.
 * The edit stops being live; the time is returned for a redo.
 */
export function undoBlocks(root: string, assetId: string, direction: Direction, back: SheetPatch, seq: number): number {
  const s = storeOf(root, assetId)
  const patch = uncovered(s, direction, back, seq)
  s.touched.delete(seq)
  if (!emptyPatch(patch)) queue(s, direction, patch)
  return s.clock
}

/** A redo: the edit again where nothing after its undo (`since`) has covered it. Its new number. */
export function redoBlocks(root: string, assetId: string, direction: Direction, forward: SheetPatch, since: number): number | null {
  return editBlocks(root, assetId, direction, uncovered(storeOf(root, assetId), direction, forward, since))
}

/** Reads the view as a screen does on opening (an answer after a newer view is dropped). */
export function openBlocks(root: string, assetId: string): Promise<void> {
  return reopen(storeOf(root, assetId))
}

/** Waits for the line: true when every edit was taken. */
export function blocksSaved(root: string, assetId: string): Promise<boolean> {
  return send(storeOf(root, assetId))
}

export interface BlocksData {
  view: BlockView | null
  error: string | null
  /** 2차 리뷰 (나): this screen's open has answered; until then the picture takes no edit. */
  ready: boolean
  sheetOf: (direction: Direction) => BlockSheet | null
  saving: boolean
  /** Waits for every save; the hash they left, or null when one was refused or could not be sent. */
  afterSaves: () => Promise<string | null>
  /** Replaces the view with a call's result; the refusal's words otherwise. */
  apply: (result: Result) => string | null
  reopen: () => Promise<void>
  /** A save refused or failed (maybe after the screen was left), said once. */
  takeNote: () => string | null
  /** The candidate was taken: the pose screen's automatic calculation may go on again. */
  release: () => void
  run: RunView | null
}

export function useBlocks(root: string, assetId: string, runs: RunView[]): BlocksData {
  const s = storeOf(root, assetId)
  const [, setTick] = useState(0)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const store = storeOf(root, assetId)
    let live = true
    const changed = (): void => setTick((n) => n + 1)
    store.listeners.add(changed)
    store.entered = true
    setReady(false)
    void openBlocks(root, assetId).then(() => {
      if (live) setReady(true)
      // Edits left waiting (a failed call) go again.
      if (store.line.length) void send(store)
    })
    return () => {
      live = false
      store.listeners.delete(changed)
    }
  }, [root, assetId])

  const again = useCallback(() => readAgain(storeOf(root, assetId)), [root, assetId])
  const afterSaves = async (): Promise<string | null> => (await send(s)) ? s.view?.hash ?? null : null
  const apply = (result: Result): string | null => {
    if (!result.ok) return result.error
    setView(s, result.value)
    emit(s)
    return null
  }
  const takeNote = (): string | null => {
    const note = s.note
    s.note = null
    return note
  }
  const release = (): void => {
    s.entered = false
    emit(s)
  }

  // The run of the view: its end opens the view again (the candidate, or the kept sheets after a failure).
  const run = s.view?.runId ? runs.find((r) => r.runId === s.view?.runId) ?? null : null
  const ended = !!run && run.state !== 'queued' && run.state !== 'running'
  useEffect(() => { if (ended) void again() }, [ended, again])

  return {
    view: s.view, error: s.error, ready, sheetOf: (direction) => blockSheet(root, assetId, direction),
    saving: !!s.sending || s.line.length > 0, afterSaves, apply, reopen: again, takeNote, release, run
  }
}

const going = (run: RunView): boolean => run.state === 'queued' || run.state === 'running'

/**
 * True while the pose screen's automatic calculation must wait: from the moment the 덩어리 tab was opened until its
 * candidate is taken, while a 덩어리 run goes, while a candidate waits, and until the first reading has answered
 * (2차 리뷰 5). A calculation would change the work the candidate was made from, and it could not be taken.
 */
export function useBlocksHold(root: string, assetId: string, runs: RunView[], active: boolean): boolean {
  const s = storeOf(root, assetId)
  const [, setTick] = useState(0)
  const blockRuns = runs.filter((run) => run.task.kind === 'blocks')
  const runningNow = blockRuns.some(going)
  const ended = blockRuns.filter((run) => !going(run)).map((run) => run.runId).join()
  useEffect(() => {
    if (!active) return
    const store = storeOf(root, assetId)
    const changed = (): void => setTick((n) => n + 1)
    store.listeners.add(changed)
    if (!store.line.length && !store.sending) void readAgain(store)
    return () => { store.listeners.delete(changed) }
  }, [active, root, assetId, ended])
  return s.entered || runningNow || !!s.view?.candidate || !s.loaded
}
