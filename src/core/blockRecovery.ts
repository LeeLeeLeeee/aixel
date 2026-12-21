import { randomUUID } from 'node:crypto'
import { rename, rm } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { exists, readJson, writeJsonAtomic, type WriteHooks } from './fsx'
import { hashJson } from './hash'

const journal = (dir: string) => join(dir, '.blocks-rollback.json')
export const pendingBlocks = (dir: string) => exists(journal(dir))
type Entry = { path: string; before: unknown; afterHash?: string }

async function current(file: string) {
  try {
    return await readJson(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

// The graph and all stage locks are held. Check the entire set before undoing even one file.
// Older journals have no proof of what the interrupted writer actually wrote.
export async function recoverBlocksInLock(dir: string) {
  const entries = await readJson(journal(dir)) as Entry[]
  const changed: Entry[] = []
  for (const entry of entries) {
    const { path, before, afterHash } = entry
    if (!/^(stages\/[\w-]+\/draft\.json|\.pose-choices\.json|blocks\/v1\/\d+-[a-f0-9]+\/book\.json)$/.test(path)) {
      throw new Error('덩어리 복구 기록의 경로가 올바르지 않습니다.')
    }
    const hash = hashJson(await current(join(dir, path)))
    if (hash === hashJson(before)) continue
    if (hash !== afterHash) {
      await rename(journal(dir), join(dir, `.blocks-conflict-${randomUUID()}.json`))
      throw new Error('덩어리 복구 충돌 · 받기 중 작업본이 바뀌어 현재 판을 유지하고 복구 기록을 따로 남겼습니다. 다시 열어 확인해 주세요.')
    }
    changed.push(entry)
  }
  for (const { path, before } of changed) {
    if (before === null) await rm(join(dir, path), { force: true })
    else await writeJsonAtomic(join(dir, path), before)
  }
  await rm(journal(dir))
}

// Each file is replaced once. Journal its intended contents before the atomic rename.
export async function replaceBlocks(dir: string, ids: readonly string[], book: string, work: (hooks: WriteHooks) => Promise<void>) {
  const paths = [...ids.map(id => join(dir, 'stages', id, 'draft.json')), join(dir, '.pose-choices.json'), book]
  const entries: Entry[] = await Promise.all(paths.map(async file => ({
    path: relative(dir, file).replaceAll('\\', '/'), before: await current(file)
  })))
  await writeJsonAtomic(journal(dir), entries)
  try {
    await work({ beforeJson: async (file, value) => {
      const entry = entries[paths.indexOf(file)]
      if (!entry || entry.afterHash || hashJson(await current(file)) !== hashJson(entry.before)) {
        throw new Error('덩어리 받기 중 작업본이 바뀌었습니다. 다시 열어 주세요.')
      }
      entry.afterHash = hashJson(value)
      await writeJsonAtomic(journal(dir), entries)
    } })
    await rm(journal(dir))
  } catch (error) {
    await recoverBlocksInLock(dir)
    throw error
  }
}
