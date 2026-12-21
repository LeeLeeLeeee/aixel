import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { PendingTileEdits } from '../../shared/tileWorkspace'
import type { AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { canonicalJson } from '../hash'
import { withStageLock } from '../stageLock'

const fileName = /^tile-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.json$/

function check(file: string, edits: PendingTileEdits): void {
  if (!fileName.test(file) || file !== `tile-${edits?.id}.json` || edits.schemaVersion !== 1 ||
      !edits.hash || !edits.layout || !edits.before || !Array.isArray(edits.waiting) || !edits.waiting.length ||
      edits.waiting.some(edit => !['paint', 'undo', 'redo'].includes(edit.kind))) {
    throw new Error('보관한 타일 편집을 읽을 수 없습니다.')
  }
}

// Read one at a time. Independent windows never merge their strokes into the same file.
export async function readPendingTiles(asset: AssetHandle): Promise<PendingTileEdits | null> {
  const dir = join(asset.dir, '.pending-edits')
  if (!await exists(dir)) return null
  const name = (await readdir(dir)).filter(name => fileName.test(name)).sort()[0]
  if (!name) return null
  const edits = await readJson(join(dir, name)) as PendingTileEdits
  check(name, edits)
  return edits
}

export async function savePendingTiles(asset: AssetHandle, previous: PendingTileEdits | null, next: PendingTileEdits | null): Promise<void> {
  const name = `tile-${previous?.id ?? next?.id}.json`
  if (previous) check(name, previous)
  if (next) check(name, next)
  if (!previous && !next) return
  const path = join(asset.dir, '.pending-edits', name)
  await withStageLock(join(asset.dir, '.pending-tiles.lock'), async () => {
    const current = await exists(path) ? await readJson(path) : null
    if (canonicalJson(current) !== canonicalJson(previous)) throw new Error('다른 창에서 보관한 획이 바뀌었습니다.')
    if (next) await writeJsonAtomic(path, next)
    else await rm(path)
  })
}
