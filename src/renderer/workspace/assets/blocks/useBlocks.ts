/**
 * W82 I5: the 덩어리 work of one character through `window.aixelBlocks` (contract-blocks.md).
 *
 * 리뷰 1–3, 5: an edit is kept as the patch it made (blockEdit `SheetPatch`), not as a whole sheet. The patches wait in
 * one queue per asset that lives outside the screen, so leaving the screen does not drop them. Each save lays the
 * waiting patches of one direction on that direction's newest saved sheet and sends it with the newest hash, so a save
 * never carries an older list or an older copy of the other side of a mirror. What the screen shows is the saved sheet
 * with its direction's waiting patches on it.
 */
import { useCallback, useEffect, useState } from 'react'
import type { BlockSheet, BlockView } from '../../../../shared/blocks'
import type { Direction } from '../../../../shared/rig'
import type { RunView } from '../../../../shared/runs'
import { applyPatch, emptyPatch, type SheetPatch } from './blockEdit'

type Result = { ok: true; value: BlockView } | { ok: false; error: string }
const STALE = '다시 열어'

interface Store {
  root: string
  assetId: string
  view: BlockView | null
  error: string | null
  pending: { direction: Direction; patch: SheetPatch }[]
  saving: Promise<boolean> | null
  /** A refusal said once on the screen (also one that came after the screen was left). */
  note: string | null
  listeners: Set<() => void>
}

const stores = new Map<string, Store>()

function storeOf(root: string, assetId: string): Store {
  const key = `${root}|${assetId}`
  let s = stores.get(key)
  if (!s) {
    s = { root, assetId, view: null, error: null, pending: [], saving: null, note: null, listeners: new Set() }
    stores.set(key, s)
  }
  return s
}

const emit = (s: Store): void => { for (const f of s.listeners) f() }

async function reopen(s: Store): Promise<void> {
  const result = await window.aixelBlocks.open({ root: s.root, assetId: s.assetId })
  if (result.ok) {
    s.view = result.value
    s.error = null
  } else s.error = result.error
  emit(s)
}

const savedSheet = (s: Store, direction: Direction): BlockSheet | null =>
  s.view?.directions.find((d) => d.direction === direction)?.sheet ?? null

/** Saves the waiting patches in order; true when all were taken. */
function drain(s: Store): Promise<boolean> {
  if (s.saving) return s.saving
  s.saving = (async () => {
    let all = true
    let retried = false
    if (!s.view) await reopen(s)
    while (s.pending.length) {
      if (!s.view) await reopen(s)
      const view = s.view
      if (!view) return false
      const { direction } = s.pending[0]
      let n = 1
      while (n < s.pending.length && s.pending[n].direction === direction) n++
      const batch = s.pending.slice(0, n)
      const base = savedSheet(s, direction)
      const result: Result = base
        ? await window.aixelBlocks.save({ root: s.root, assetId: s.assetId },
          { hash: view.hash, direction, sheet: batch.reduce((sheet, p) => applyPatch(sheet, p.patch), base) })
        : { ok: false, error: '방향을 찾지 못함' }
      if (result.ok) {
        s.view = result.value
        s.pending.splice(0, n)
        retried = false
        emit(s)
        continue
      }
      // Changed elsewhere: read again and lay the same patches on the new sheets once more.
      if (result.error.includes(STALE) && !retried) {
        retried = true
        await reopen(s)
        continue
      }
      // Refused (the list of another direction, a block painted elsewhere): only these patches go, and why is said.
      all = false
      s.pending.splice(0, n)
      s.note = `저장 못 함 · ${result.error}`
      await reopen(s)
    }
    return all
  })().finally(() => {
    s.saving = null
    emit(s)
  })
  emit(s)
  return s.saving
}

/** The sheet shown for a direction: the saved one with its waiting patches. */
export function blockSheet(root: string, assetId: string, direction: Direction): BlockSheet | null {
  const s = storeOf(root, assetId)
  const saved = savedSheet(s, direction)
  return saved && s.pending.filter((p) => p.direction === direction).reduce((sheet, p) => applyPatch(sheet, p.patch), saved)
}

/** An edit of a direction: shown now, saved after the edits before it, also when the screen is left. */
export function editBlocks(root: string, assetId: string, direction: Direction, patch: SheetPatch): void {
  if (emptyPatch(patch)) return
  const s = storeOf(root, assetId)
  s.pending.push({ direction, patch })
  emit(s)
  void drain(s)
}

/** Waits for every save: true when all were taken. */
export function blocksSaved(root: string, assetId: string): Promise<boolean> {
  return drain(storeOf(root, assetId))
}

export interface BlocksData {
  view: BlockView | null
  error: string | null
  /** The sheet shown for a direction: the saved one with its waiting patches. */
  sheetOf: (direction: Direction) => BlockSheet | null
  /** An edit of a direction: shown now, saved after the edits before it. */
  edit: (direction: Direction, patch: SheetPatch) => void
  saving: boolean
  /** Waits for every save; the hash they left, or null when one was refused. */
  afterSaves: () => Promise<string | null>
  /** Replaces the view with a call's result; the refusal's words otherwise. */
  apply: (result: Result) => string | null
  reopen: () => Promise<void>
  /** A save refused (maybe after the screen was left), said once. */
  takeNote: () => string | null
  run: RunView | null
}

export function useBlocks(root: string, assetId: string, runs: RunView[]): BlocksData {
  const s = storeOf(root, assetId)
  const [, setTick] = useState(0)
  useEffect(() => {
    const store = storeOf(root, assetId)
    const changed = (): void => setTick((n) => n + 1)
    store.listeners.add(changed)
    // A screen opened again while saves still go on keeps the queue's view; otherwise it reads the saved state.
    if (!store.pending.length && !store.saving) void reopen(store)
    else changed()
    return () => { store.listeners.delete(changed) }
  }, [root, assetId])

  const again = useCallback(() => reopen(storeOf(root, assetId)), [root, assetId])
  const sheetOf = (direction: Direction): BlockSheet | null => blockSheet(root, assetId, direction)
  const edit = (direction: Direction, patch: SheetPatch): void => editBlocks(root, assetId, direction, patch)
  const afterSaves = async (): Promise<string | null> => (await drain(s)) ? s.view?.hash ?? null : null
  const apply = (result: Result): string | null => {
    if (!result.ok) return result.error
    s.view = result.value
    emit(s)
    return null
  }
  const takeNote = (): string | null => {
    const note = s.note
    s.note = null
    return note
  }

  // The run of the view: its end opens the view again (the candidate, or the kept sheets after a failure).
  const run = s.view?.runId ? runs.find((r) => r.runId === s.view?.runId) ?? null : null
  const ended = !!run && run.state !== 'queued' && run.state !== 'running'
  useEffect(() => { if (ended) void again() }, [ended, again])

  return { view: s.view, error: s.error, sheetOf, edit, saving: !!s.saving || s.pending.length > 0, afterSaves, apply, reopen: again, takeNote, run }
}

const going = (run: RunView): boolean => run.state === 'queued' || run.state === 'running'

/**
 * 리뷰 6: true while a 덩어리 request runs or its candidate waits. The pose screen's automatic calculation holds off
 * then: a calculation would change the work the candidate was made from, and the candidate could not be taken.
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
    if (!store.pending.length && !store.saving) void reopen(store)
    return () => { store.listeners.delete(changed) }
  }, [active, root, assetId, ended])
  return runningNow || !!s.view?.candidate
}
