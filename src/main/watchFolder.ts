import { statSync, watch } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * How often the JSON files themselves are looked at. While macOS is busy fs.watch loses signals for good (17 of 100 had
 * not come after 4 s), and an open screen stayed as it was. A look at the largest asset (785 files) takes 19 ms.
 */
const CHECK_MS = 3000

const stampOf = (file: { ino: number; size: number; mtimeMs: number }): string => `${file.ino}:${file.size}:${file.mtimeMs}`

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
  const watcher = watch(dir, { recursive: true, persistent: false }, (_event, file) => {
    const path = file?.replaceAll('\\', '/')
    if (!path) return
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
    watcher.close()
  }
  watcher.once('error', (error) => {
    close()
    failed(error)
  })
  return { close }
}
