import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rmdir, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { pendingBlocks, recoverBlocksInLock } from './blockRecovery'
import { exists } from './fsx'

const STALE_MS = 30_000
export const LOCK_WAIT_MS = 60_000

// Acquired inside any graph/export lock. Hold changes and regular saves both replace meta.json.
export function withMetaLock<T>(dir: string, work: () => Promise<T>): Promise<T> {
  return withStageLock(join(dir, '.meta-lock'), work)
}

/** A window can skip a busy drawing and edit its own copy. Reuse the normal dead-owner check. */
export async function tryStageLock(path: string): Promise<(() => Promise<void>) | null> {
  const owner = `${process.pid}-${randomUUID()}`
  const tokenPath = join(path, owner)
  if (!await acquire(path, owner, tokenPath)) {
    // acquire also clears dead owners. Claim a reclaimed drawing on this same open.
    if (await exists(path) || !await acquire(path, owner, tokenPath)) return null
  }
  return async () => {
    await removeEmpty(tokenPath)
    await removeEmpty(path)
  }
}

export async function withStageLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  let release: (() => Promise<void>) | null
  const deadline = Date.now() + LOCK_WAIT_MS
  while (true) {
    release = await tryStageLock(path)
    if (release) break
    if (Date.now() >= deadline) throw new Error('작업본 저장이 끝나지 않았습니다. 잠시 뒤 다시 시도해 주세요')
    await setTimeout(25)
  }
  try {
    // A previous writer can die while we wait. Check before the next graph writer reads any draft.
    if (basename(path) === '.stage-graph-lock' && await pendingBlocks(dirname(path))) {
      await withStageLocks(dirname(path), () => recoverBlocksInLock(dirname(path)))
    }
    return await fn()
  } finally {
    await release()
  }
}

async function acquire(path: string, owner: string, tokenPath: string): Promise<boolean> {
  try {
    await mkdir(path)
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error
    await clearStale(path)
    return false
  }
  try {
    await mkdir(tokenPath)
    // A process can be suspended after mkdir. A replacement holder may have won during that time.
    const entries = await readdir(path)
    if (entries.length === 1 && entries[0] === owner) return true
    await removeEmpty(tokenPath)
    await removeEmpty(path)
    return false
  } catch (error) {
    // Another process removed the lock folder under us. macOS says EINVAL when the mkdir meets the rmdir.
    if (['ENOENT', 'EINVAL'].includes(errorCode(error) ?? '')) return false
    await removeEmpty(tokenPath)
    await removeEmpty(path)
    throw error
  }
}

async function clearStale(path: string): Promise<void> {
  try {
    const owners = await readdir(path)
    if (!owners.length && Date.now() - (await stat(path)).mtimeMs < STALE_MS) return
    for (const owner of owners) {
      const match = /^(\d+)-[\da-f-]{36}$/.exec(owner)
      if (match && !processIsAlive(Number(match[1]))) await removeEmpty(join(path, owner))
    }
    await removeEmpty(path)
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error
  }
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return errorCode(error) !== 'ESRCH'
  }
}

async function removeEmpty(path: string): Promise<void> {
  try {
    await rmdir(path)
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(errorCode(error) ?? '')) throw error
  }
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') return undefined
  return error.code
}

/** Holds the asset's graph lock and every stage lock while `work` runs (the order the stage code takes them in). */
export async function withAssetStageLocks<T>(dir: string, work: () => Promise<T>): Promise<T> {
  return withStageLock(join(dir, '.stage-graph-lock'), () => withStageLocks(dir, work))
}

/** The caller holds the graph lock. */
export async function withStageLocks<T>(dir: string, work: () => Promise<T>): Promise<T> {
  const stagesDir = join(dir, 'stages')
  const stages = await exists(stagesDir)
    ? (await readdir(stagesDir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort()
    : []
  const nested = stages.reduceRight<() => Promise<T>>((inner, id) => () => withStageLock(join(stagesDir, id, '.lock'), inner), work)
  return nested()
}
