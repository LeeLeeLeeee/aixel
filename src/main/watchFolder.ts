import { statSync, watch, type FSWatcher } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'

/**
 * How often the JSON files themselves are looked at. While macOS is busy fs.watch loses signals for good (17 of 100 had
 * not come after 4 s), and an open screen stayed as it was. A look at the largest asset (785 files) takes 19 ms.
 */
const CHECK_MS = 3000

const stampOf = (file: { ino: number; size: number; mtimeMs: number }): string => `${file.ino}:${file.size}:${file.mtimeMs}`

interface Listener { prefix: string; hear: (path: string) => void; failed: (error: Error) => void }
const shared = new Set<{ dir: string; watcher: FSWatcher; listeners: Set<Listener> }>()

/**
 * fs.watch on `dir`, through the one already open on it or on a folder around it. On macOS closing one of several held
 * the whole app for up to 5 s (W211), and an asset or an editor opens and closes inside the library, watched all along.
 */
function listen(dir: string, hear: Listener['hear'], failed: Listener['failed']): () => void {
  const at = resolve(dir)
  let entry = [...shared].find((open) => at === open.dir || at.startsWith(open.dir + sep))
  if (!entry) {
    const listeners = new Set<Listener>()
    const watcher = watch(at, { recursive: true, persistent: false }, (_event, file) => {
      const path = file?.replaceAll('\\', '/')
      if (!path) return
      for (const { prefix, hear } of [...listeners]) if (path.startsWith(prefix) && path !== prefix) hear(path.slice(prefix.length))
    })
    const made = { dir: at, watcher, listeners }
    watcher.once('error', (error) => {
      shared.delete(made)
      watcher.close()
      for (const { failed } of [...listeners]) failed(error)
    })
    shared.add(made)
    entry = made
  }
  const { dir: around, watcher, listeners } = entry
  const listener = { prefix: at === around ? '' : at.slice(around.length + 1).replaceAll('\\', '/') + '/', hear, failed }
  listeners.add(listener)
  return () => {
    if (!listeners.delete(listener) || listeners.size || !shared.delete(entry)) return
    watcher.close()
  }
}

/**
 * Tells of each change under `dir` by its path there, `/` between folders. The JSON files under `folder` of it are told
 * of even when the signal is lost: made, changed or removed ones, at the next look.
 */
export function watchFolder(dir: string, folder: string, changed: (path: string) => void, failed: (error: Error) => void): { close(): void } {
  let known: Map<string, string> | null = null
  /** Files signalled while a look was under way, which may have read them before; null between looks. */
  let heard: Map<string, string | null> | null = null
  let closed = false
  /** What the last look told of. */
  const found = new Map<string, string | null>()
  const stop = listen(dir, (path) => {
    if (path.endsWith('.json') && path.startsWith(folder && folder + '/')) {
      const file = statSync(join(dir, path), { throwIfNoEntry: false })
      const stamp = file ? stampOf(file) : null
      // A look found this one first: the signal came late.
      if (found.get(path) === stamp) return
      if (stamp === null) known?.delete(path)
      else known?.set(path, stamp)
      heard?.set(path, stamp)
    }
    changed(path)
  }, (error) => {
    close()
    failed(error)
  })
  const look = async (): Promise<void> => {
    if (heard) return
    heard = new Map()
    const names = await readdir(join(dir, folder), { recursive: true }).catch(() => [])
    const now = new Map<string, string>()
    await Promise.all(names.filter((name) => name.endsWith('.json')).map(async (name) => {
      const file = await stat(join(dir, folder, name)).catch(() => null)
      if (file) now.set(join(folder, name).replaceAll('\\', '/'), stampOf(file))
    }))
    for (const [path, stamp] of heard) {
      if (stamp === null) now.delete(path)
      else now.set(path, stamp)
    }
    heard = null
    const told = known
    known = now
    found.clear()
    if (!told || closed) return
    for (const path of new Set([...told.keys(), ...now.keys()])) {
      if (told.get(path) === now.get(path)) continue
      found.set(path, now.get(path) ?? null)
      changed(path)
    }
  }
  void look()
  const timer = setInterval(() => void look(), CHECK_MS).unref()
  const close = (): void => {
    closed = true
    clearInterval(timer)
    stop()
  }
  return { close }
}
