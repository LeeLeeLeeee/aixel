import { rm } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { withAssetStageLocks } from './stageLock'

const journal = (dir: string) => join(dir, '.blocks-rollback.json')
type Entry = { path: string; before: unknown }

async function restore(dir: string) {
  const entries = await readJson(journal(dir)) as Entry[]
  for (const { path, before } of entries) {
    if (!/^(stages\/[\w-]+\/draft\.json|\.pose-choices\.json|blocks\/v1\/\d+-[a-f0-9]+\/book\.json)$/.test(path)) {
      throw new Error('덩어리 복구 기록의 경로가 올바르지 않습니다.')
    }
    if (before === null) await rm(join(dir, path), { force: true })
    else await writeJsonAtomic(join(dir, path), before)
  }
  await rm(journal(dir))
}

// Recheck after taking the locks. A live writer removes its journal before releasing them.
export async function recoverBlocks(dir: string) {
  if (!await exists(journal(dir))) return
  await withAssetStageLocks(dir, async () => {
    if (await exists(journal(dir))) await restore(dir)
  })
}

// The caller holds the graph and stage locks. Removing the journal commits the entire set.
export async function replaceBlocks(dir: string, ids: readonly string[], book: string, work: () => Promise<void>) {
  const paths = [...ids.map(id => join(dir, 'stages', id, 'draft.json')), join(dir, '.pose-choices.json'), book]
  const entries = await Promise.all(paths.map(async file => ({
    path: relative(dir, file).replaceAll('\\', '/'), before: await exists(file) ? await readJson(file) : null
  })))
  await writeJsonAtomic(journal(dir), entries)
  try {
    await work()
    await rm(journal(dir))
  } catch (error) {
    await restore(dir)
    throw error
  }
}
