/**
 * W82 I5: the 덩어리 work of one character through `window.aixelBlocks` (contract-blocks.md). The local sheet of each
 * direction is what the person sees; saves go one after another with the last BlockView.hash and the whole result
 * replaces the view. A run is found in the asset's runs by its id; when it ends the view is opened again.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BlockSheet, BlockView } from '../../../../shared/blocks'
import type { Direction } from '../../../../shared/rig'
import type { RunView } from '../../../../shared/runs'

type Result = { ok: true; value: BlockView } | { ok: false; error: string }

export interface BlocksData {
  view: BlockView | null
  error: string | null
  /** The sheet shown for a direction: the person's unsaved one, else the saved one. */
  sheetOf: (direction: Direction) => BlockSheet | null
  /** A change of the shown sheet: shown now, saved after the saves before it. */
  change: (direction: Direction, sheet: BlockSheet) => void
  /** Saving or waiting to save. */
  saving: boolean
  /** Waits for every save, then calls `act` with the hash they left (null: a save was refused). */
  afterSaves: () => Promise<string | null>
  /** Replaces the view with a call's result; the refusal's words otherwise. */
  apply: (result: Result) => string | null
  reopen: () => Promise<void>
  run: RunView | null
}

export function useBlocks(root: string, assetId: string, runs: RunView[], setNote: (text: string) => void): BlocksData {
  const target = { root, assetId }
  const [view, setView] = useState<BlockView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [local, setLocal] = useState<Partial<Record<Direction, BlockSheet>>>({})
  const [saving, setSaving] = useState(false)
  const hash = useRef<string | null>(null)
  /** Sheets to save, the newest per direction; `chain` saves them in order. */
  const queue = useRef(new Map<Direction, BlockSheet>())
  const chain = useRef<Promise<string | null>>(Promise.resolve(null))
  const live = useRef(true)
  useEffect(() => () => { live.current = false }, [])

  const show = useCallback((next: BlockView): void => {
    hash.current = next.hash
    setView(next)
  }, [])
  const reopen = useCallback(async (): Promise<void> => {
    const result = await window.aixelBlocks.open({ root, assetId })
    if (!live.current) return
    if (!result.ok) {
      setError(result.error)
      return
    }
    setError(null)
    show(result.value)
  }, [root, assetId, show])
  useEffect(() => { void reopen() }, [reopen])

  const drain = useCallback((): Promise<string | null> => {
    chain.current = chain.current.then(async () => {
      while (queue.current.size) {
        const [direction, sheet] = queue.current.entries().next().value as [Direction, BlockSheet]
        queue.current.delete(direction)
        const result = await window.aixelBlocks.save(target, { hash: hash.current ?? '', direction, sheet })
        if (!live.current) return null
        if (!result.ok) {
          // 오래된 저장: the unsaved sheets go, the saved state is read again and the refusal is said.
          queue.current.clear()
          setLocal({})
          setNote(`저장 못 함 · ${result.error}`)
          await reopen()
          return null
        }
        show(result.value)
        // The shown sheet stays the person's until no newer change waits for this direction.
        if (!queue.current.has(direction)) setLocal((all) => all[direction] === sheet ? omit(all, direction) : all)
      }
      return hash.current
    })
    void chain.current.finally(() => { if (live.current && !queue.current.size) setSaving(false) })
    return chain.current
  }, [root, assetId, reopen, show, setNote])

  const change = useCallback((direction: Direction, sheet: BlockSheet): void => {
    setLocal((all) => ({ ...all, [direction]: sheet }))
    queue.current.set(direction, sheet)
    setSaving(true)
    void drain()
  }, [drain])

  const sheetOf = (direction: Direction): BlockSheet | null =>
    local[direction] ?? view?.directions.find((d) => d.direction === direction)?.sheet ?? null

  const apply = (result: Result): string | null => {
    if (!result.ok) return result.error
    show(result.value)
    return null
  }

  // The run of the view: its end opens the view again (the candidate, or the kept sheets after a failure).
  const run = view?.runId ? runs.find((r) => r.runId === view.runId) ?? null : null
  const ended = !!run && run.state !== 'queued' && run.state !== 'running'
  useEffect(() => { if (ended) void reopen() }, [ended, reopen])

  return { view, error, sheetOf, change, saving, afterSaves: () => { void drain(); return chain.current }, apply, reopen, run }
}

function omit<T extends object, K extends keyof T>(all: T, key: K): T {
  const { [key]: _gone, ...rest } = all
  return rest as T
}
