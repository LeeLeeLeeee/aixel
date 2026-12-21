import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { BlockWrite } from '../shared/blocks'
import { readJson, writeJsonAtomic } from './fsx'
import { tryStageLock } from './stageLock'

// A live window owns just its own queues. A new window can also claim queues abandoned by a dead process.
export async function openBlockEdits(assetDir: string) {
  const dir = join(assetDir, '.pending-edits')
  const file = (id: string) => join(dir, `blocks-${id}.json`)
  const releases = new Map<string, () => Promise<void>>()
  let writing = Promise.resolve()
  async function close() {
    await writing
    await Promise.all([...releases.values()].map(release => release()))
  }
  const id = randomUUID()
  const waiting: BlockWrite[] = []
  async function reserve(key: string) {
    const release = await tryStageLock(join(dir, `.blocks-${key}-lock`))
    if (release) releases.set(key, release)
    return !!release
  }
  try {
    const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const name of names.sort()) {
      const key = /^blocks-([a-f0-9-]{36})\.json$/.exec(name)?.[1]
      if (!key || !await reserve(key)) continue
      const data = await readJson(file(key)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return { schemaVersion: 1, waiting: [] }
        throw error
      }) as { schemaVersion: number; waiting: BlockWrite[] }
      if (data.schemaVersion !== 1 || !Array.isArray(data.waiting)) throw new Error('보관한 덩어리 편집을 읽을 수 없습니다.')
      waiting.push(...data.waiting.map(write => ({ ...write, queueId: key })))
    }
  } catch (error) {
    await close()
    throw error
  }
  function keep(line: BlockWrite[]) {
    const result = writing.then(() => write(line))
    writing = result.catch(() => {})
    return result
  }
  async function write(line: BlockWrite[]) {
    if (line.some(w => w.queueId !== id && !releases.has(w.queueId))) throw new Error('다른 창의 편집을 바꿀 수 없습니다.')
    if (line.length && !releases.has(id)) {
      await mkdir(dir, { recursive: true })
      if (!await reserve(id)) throw new Error('덩어리 편집을 보관할 수 없습니다.')
    }
    // Keep each recovered file independent. Never remove an old copy before its replacement is durable.
    for (const key of releases.keys()) {
      const waiting = line.filter(w => w.queueId === key)
      if (waiting.length) await writeJsonAtomic(file(key), { schemaVersion: 1, waiting })
      else await rm(file(key), { force: true })
    }
  }
  return { id, waiting, keep, close }
}
