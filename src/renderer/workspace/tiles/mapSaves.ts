/**
 * The save line of one asset's map, kept outside the screen: leaving the screen and opening it again while a save is
 * on its way joins the same line, so every stroke is saved in the order it was drawn, from the revision the last save
 * gave back.
 *
 * W82 Tfix2: a save that fails (a refusal, or the call itself failing) keeps the painted map and its reason on the line,
 * so the screen opened again shows the edit with 「저장 못 함 · 다시 시도」 instead of the older map on disk. A save
 * that fails never stops the line.
 */
export interface MapSaves<F> {
  queue: Promise<void>
  /** The map as painted, which can be ahead of the last saved revision. */
  latest: F | null
  /** The revision on disk after the last save that came back. */
  saved: number
  /** Why the last save failed; null once a save goes through. */
  failed: string | null
}

type SaveReply<F> = { ok: true; map: F } | { ok: false; error: string }
type SaveState = (saving: boolean, failed: string | null) => void

const lines = new Map<string, MapSaves<unknown>>()

export function mapSavesOf<F>(kind: string, root: string, assetId: string): MapSaves<F> {
  const key = `${kind}\n${root}\n${assetId}`
  let line = lines.get(key)
  if (!line) {
    line = { queue: Promise.resolve(), latest: null, saved: 0, failed: null }
    lines.set(key, line)
  }
  return line as MapSaves<F>
}

export const failureWords = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause)

// Saves on their way when the window is asked to close: the close waits for them, then the window closes.
const busy = new Set<Promise<unknown>>()
let listening = false

/** Work the window's close waits for (a save on its way). */
export function untilSaved<T>(work: Promise<T>): Promise<T> {
  busy.add(work)
  void work.then(() => busy.delete(work), () => busy.delete(work))
  if (!listening) {
    listening = true
    window.addEventListener('beforeunload', (event) => {
      if (!busy.size) return
      event.preventDefault()
      event.returnValue = ''
      void Promise.allSettled([...busy]).then(() => window.close())
    })
  }
  return work
}

async function sendLatest<F extends { revision: number }>(line: MapSaves<F>, file: F, send: (file: F) => Promise<SaveReply<F>>,
  state: SaveState, revision?: () => Promise<number>): Promise<void> {
  state(true, line.failed)
  try {
    if (revision) line.saved = await revision()
    const reply = await send({ ...file, revision: line.saved })
    if (reply.ok) {
      line.saved = reply.map.revision
      line.failed = null
    } else line.failed = reply.error
  } catch (cause) {
    line.failed = failureWords(cause)
  }
  state(false, line.failed)
}

/** Saves `changed` after the saves before it; `state` hears 저장 중 and the failure (null when it went through). */
export function saveInLine<F extends { revision: number }>(line: MapSaves<F>, changed: F, send: (file: F) => Promise<SaveReply<F>>, state: SaveState): void {
  line.queue = untilSaved(line.queue.then(() => sendLatest(line, changed, send, state)))
}

/** 다시 시도: the painted map saved over the revision on disk now. */
export function retryInLine<F extends { revision: number }>(line: MapSaves<F>, revision: () => Promise<number>,
  send: (file: F) => Promise<SaveReply<F>>, state: SaveState): void {
  line.queue = untilSaved(line.queue.then(() => line.latest ? sendLatest(line, line.latest, send, state, revision) : undefined))
}
