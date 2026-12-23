import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'

/** Test seam: lets a test stop a save right before the final rename, as if the app had quit there. */
export interface WriteHooks {
  beforeRename?: (finalPath: string, temporaryPath?: string) => void | Promise<void>
}

export function tempName(path: string): string {
  return `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
}

const kept = new AsyncLocalStorage<readonly string[]>()

/**
 * review-runrace2 2, 3: work that holds a claim on a stage writes into a folder that is there; if the folder was removed
 * meanwhile (a discard that took the claim as left behind), its writes fail instead of making the folder again.
 * Folders below it are still made as needed.
 */
export function keepingFolders<T>(dirs: readonly string[], work: () => Promise<T>): Promise<T> {
  return kept.run([...kept.getStore() ?? [], ...dirs.map((dir) => resolve(dir))], work)
}

/** `mkdir -p`, except that a folder kept by `keepingFolders` is never made again (only folders below it). */
export async function makeFolder(dir: string): Promise<void> {
  const path = resolve(dir)
  const top = kept.getStore()?.find((folder) => path === folder || path.startsWith(folder + sep))
  if (!top) {
    await mkdir(path, { recursive: true })
    return
  }
  if (!await exists(top)) throw new Error(`폴더가 지워져 쓰지 않았습니다: ${top}`)
  let at = top
  for (const part of relative(top, path).split(sep).filter(Boolean)) {
    at = join(at, part)
    // One level at a time: a folder removed meanwhile makes this fail (ENOENT) instead of coming back.
    await mkdir(at).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error })
  }
}

/** Writes a temp file next to `path`, flushes it, then renames it over `path`. Readers see the old or the new file, never half of one. */
export async function writeFileAtomic(path: string, data: Uint8Array | string, hooks?: WriteHooks): Promise<void> {
  await makeFolder(dirname(path))
  const tmp = tempName(path)
  const handle = await open(tmp, 'wx')
  try {
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await hooks?.beforeRename?.(path, tmp)
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

export async function writeJsonAtomic(path: string, value: unknown, hooks?: WriteHooks): Promise<void> {
  await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`, hooks)
}

export async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8')) as unknown
}

export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}
