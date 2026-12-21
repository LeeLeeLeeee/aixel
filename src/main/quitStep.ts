import { LOCK_WAIT_MS } from '../core/stageLock'

/** Runs get this long to stop when the app quits. */
export const QUIT_DEADLINE_MS = 10_000
/** Words still being saved may wait for a lock (`LOCK_WAIT_MS`) and then write: the app waits that long at most. */
export const QUIT_SAVE_LIMIT_MS = LOCK_WAIT_MS + QUIT_DEADLINE_MS

export interface QuitState {
  /** Since the quit was asked for. */
  elapsedMs: number
  /** Runs stopped (and saves written). */
  stopped: boolean
  /** Redo request words still being written. */
  saving: boolean
  /** Windows still open (a window waits for its map saves before it closes). */
  windows: number
}

/**
 * What a quit does now: wait, quit as usual, or exit at once. review-runrace2 10: past the runs' deadline it still waits
 * for words being saved and for windows finishing their map saves, but never past `QUIT_SAVE_LIMIT_MS`.
 */
export function quitStep({ elapsedMs, stopped, saving, windows }: QuitState): 'wait' | 'quit' | 'exit' {
  if (elapsedMs >= QUIT_SAVE_LIMIT_MS) return 'exit'
  if (stopped && !saving && !windows) return 'quit'
  return elapsedMs < QUIT_DEADLINE_MS || saving || windows ? 'wait' : 'exit'
}
