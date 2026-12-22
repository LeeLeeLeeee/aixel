import { useEffect, useState } from 'react'
import type { PixelTaskAction } from '../../shared/characterTasks'
import type { OverlapCell, OverlapPick, RunAcceptRequest, RunResult } from '../../shared/runs'
import { cellKey, overlapPicks } from './words'

type Keep = Map<string, 'mine' | 'ai'>
type PixelAccept = Extract<PixelTaskAction, { kind: 'accept' }>

export function pixelRunAcceptRequest(result: Pick<RunResult, 'runId' | 'aiHash' | 'draftHash'>, action: PixelAccept): RunAcceptRequest | null {
  if (action.proposalHash !== result.aiHash || action.draftHash !== result.draftHash) return null
  return { runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: action.picks, destination: 'cells' }
}

/**
 * An AI run's result waiting for the person (the stage screen and the motion screen): read when the run or `readKey`
 * changes and on 다시 읽기, and the cells both changed (겹친 칸) picked one by one before accepting.
 */
export interface RunReview {
  /** The result read last. It stays while the result is read again; `reading` says a newer read is on its way. */
  result: RunResult | null
  reading: boolean
  /** Why the latest read failed; cleared when a read starts. */
  error: string | null
  reload: () => void
  keep: Keep
  onKeep: (cell: OverlapCell, choice: 'mine' | 'ai') => void
  onKeepAll: (choice: 'mine' | 'ai') => void
  /** Every overlap with its pick, or null while one is not picked yet (or no result). */
  picks: OverlapPick[] | null
  picksMissing: number
  /** Accept the pixel task's cell choices only from the latest completed read. */
  pixelAccept: (action: PixelAccept) => RunAcceptRequest | null
}

export const errorText = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')

/** `runId`: the run whose result waits, or null. Picks start again when the result's AI draft or the draft changes. */
export function useRunReview(runId: string | null, readKey: string, cleanupHistory = false): RunReview {
  const [read, setRead] = useState<{ key: string; result: RunResult | null; error: string | null } | null>(null)
  const [again, setAgain] = useState(0)
  const [keep, setKeep] = useState<Keep>(new Map())
  const key = runId ? `${runId}|${readKey}|${again}|${cleanupHistory}` : ''
  useEffect(() => {
    if (!runId) return setRead(null)
    let live = true
    void window.aixelRuns.runResult(runId, cleanupHistory).then((r) => {
      if (live) setRead(r.ok ? { key, result: r.result, error: null } : { key, result: null, error: r.error })
    }, (error: unknown) => {
      if (live) setRead({ key, result: null, error: errorText(error) })
    })
    return () => {
      live = false
    }
  }, [key])
  const result = read?.result ?? null
  useEffect(() => setKeep(new Map()), [result?.aiHash, result?.draftHash])
  return {
    result,
    reading: !!runId && read?.key !== key,
    error: read?.key === key ? read.error : null,
    reload: () => setAgain((n) => n + 1),
    keep,
    onKeep: (cell, choice) => setKeep((current) => new Map(current).set(cellKey(cell), choice)),
    onKeepAll: (choice) => setKeep(new Map(result?.overlaps.map((cell) => [cellKey(cell), choice]))),
    picks: result ? overlapPicks(result.overlaps, keep) : null,
    picksMissing: result ? result.overlaps.filter((cell) => !keep.has(cellKey(cell))).length : 0,
    pixelAccept: (action) => result && read?.key === key ? pixelRunAcceptRequest(result, action) : null
  }
}
