// One close request waits for saves from every editor, even after leaving its screen.
type Pending = { name: string; stored: boolean }
const readers = new Set<() => Pending | null>()
const busy = new Set<Promise<unknown>>()
let asking = false
let closing = false

function pending(): Pending[] {
  return [...readers].map(read => read()).filter(item => item !== null)
}

async function requestClose(): Promise<void> {
  asking = true
  try {
    while (busy.size) await Promise.allSettled([...busy])
    const edits = pending()
    if (edits.length && !await window.aixelStages.confirmPendingClose(edits.map(edit => edit.name), edits.every(edit => edit.stored))) return
    closing = true
    window.close()
  } finally {
    asking = false
  }
}

function beforeClose(event: BeforeUnloadEvent): void {
  if (closing && !busy.size) return
  if (!asking && !busy.size && !pending().length) return
  event.preventDefault()
  event.returnValue = ''
  if (!asking) void requestClose().catch(console.error)
}

export function watchPendingEdits(read: () => Pending | null): void {
  readers.add(read)
  window.addEventListener('beforeunload', beforeClose)
}

export function untilSaved<T>(work: Promise<T>): Promise<T> {
  busy.add(work)
  void work.then(() => busy.delete(work), () => busy.delete(work))
  window.addEventListener('beforeunload', beforeClose)
  return work
}
