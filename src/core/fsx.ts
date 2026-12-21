import { randomBytes } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'

/** Test seam: lets a test stop a save right before the final rename, as if the app had quit there. */
export interface WriteHooks {
  beforeJson?: (path: string, value: unknown) => Promise<void>
  beforeRename?: (finalPath: string) => void | Promise<void>
}

export function tempName(path: string): string {
  return `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
}

/** Writes a temp file next to `path`, flushes it, then renames it over `path`. Readers see the old or the new file, never half of one. */
export async function writeFileAtomic(path: string, data: Uint8Array | string, hooks?: WriteHooks): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = tempName(path)
  const handle = await open(tmp, 'wx')
  try {
    await handle.writeFile(data)
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await hooks?.beforeRename?.(path)
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

export async function writeJsonAtomic(path: string, value: unknown, hooks?: WriteHooks): Promise<void> {
  if (hooks?.beforeJson) await hooks.beforeJson(path, value)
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
