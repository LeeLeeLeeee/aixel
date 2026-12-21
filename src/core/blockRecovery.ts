import { randomUUID } from 'node:crypto'
import { rename, rm, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { exists, readJson, writeJsonAtomic, type WriteHooks } from './fsx'
import { hashJson } from './hash'

const journal = (dir: string) => join(dir, '.blocks-rollback.json')
export const pendingBlocks = (dir: string) => exists(journal(dir))
type Entry = { path: string; before: unknown; afterHash?: string; fileId?: string }

async function current(file: string) {
  try {
    return await readJson(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

// An atomic rename preserves the temporary file's identity. Equal JSON from another writer is not ours.
export async function blockFileId(path: string) {
  const file = await stat(path, { bigint: true })
  return [file.dev, file.ino, file.birthtimeNs, file.mtimeNs].join('-')
}

// The graph and all stage locks are held. Validate every path before undoing any file.
// Older journals have no proof of what the interrupted writer actually wrote.
export async function recoverBlocksInLock(dir: string) {
  const entries = await readJson(journal(dir)) as Entry[]
  const changed: Entry[] = []
  let conflict = false
  for (const entry of entries) {
    const { path, before, afterHash } = entry
    if (!/^(stages\/[\w-]+\/draft\.json|\.pose-choices\.json|blocks\/v1\/\d+-[a-f0-9]+\/book\.json)$/.test(path)) {
      throw new Error('덩어리 복구 기록의 경로가 올바르지 않습니다.')
    }
    const hash = hashJson(await current(join(dir, path)))
    if (hash === hashJson(before)) continue
    if (hash !== afterHash || !entry.fileId || entry.fileId !== await blockFileId(join(dir, path))) {
      conflict = true
      continue
    }
    changed.push(entry)
  }
  for (const { path, before } of changed) {
    if (before === null) await rm(join(dir, path), { force: true })
    else await writeJsonAtomic(join(dir, path), before)
  }
  if (conflict) {
    await rename(journal(dir), join(dir, `.blocks-conflict-${randomUUID()}.json`))
    throw new Error('덩어리 복구 충돌 · 중단된 받기가 쓴 파일만 되돌렸습니다. 다른 변경과 복구 기록은 남겼습니다. 다시 열어 확인해 주세요.')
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
    await work({ beforeRename: async (file, tmp) => {
      const entry = entries[paths.indexOf(file)]
      if (!tmp || !entry || entry.afterHash || hashJson(await current(file)) !== hashJson(entry.before)) {
        throw new Error('덩어리 받기 중 작업본이 바뀌었습니다. 다시 열어 주세요.')
      }
      entry.afterHash = hashJson(await readJson(tmp))
      entry.fileId = await blockFileId(tmp)
      await writeJsonAtomic(journal(dir), entries)
    } })
    await rm(journal(dir))
  } catch (error) {
    await recoverBlocksInLock(dir)
    throw error
  }
}
