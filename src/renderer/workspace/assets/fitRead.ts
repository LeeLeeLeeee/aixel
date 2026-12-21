/** A candidate's fit warnings as read for one key (the stage, its draft and its runs), or why they could not be read. */
export type FitRead = { key: string; warnings?: string[]; error?: string }

/**
 * issues-final 35: reads the newest drawn candidate's fit warnings for `key` and hands the outcome to `set`. Returns
 * the function that drops an outcome no longer wanted (the screen moved on). review-runrace2 7: the earlier outcome is
 * put away first, even for the same key, so a request waits for this read (warnings another process made since show).
 */
export function readFitWarnings(key: string, read: () => Promise<string[]>, set: (read: FitRead | null) => void): () => void {
  let live = true
  set(null)
  read().then(
    (warnings) => { if (live) set({ key, warnings }) },
    (error: unknown) => { if (live) set({ key, error: error instanceof Error ? error.message : String(error) }) })
  return () => { live = false }
}
