import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { StageTarget } from '../../shared/stages'
import type { StoredRedoDraft } from '../../shared/motions'
import { exists, writeJsonAtomic } from '../fsx'
import type { PixelDocument } from '../methods/pixel/document'
import type { StageStore } from '../stage'
import { motionContext } from './motions'
import { stageAsset } from './character'
import { graphLock } from './state'

// issues-final 35: the words a person wrote for a redo request (「고칠 곳과 이유」), by the cuts (and area) they ask
// about. They live in the motion's stage folder, so they are there after the app starts again and go with the stage
// when its draft is discarded. Removed once the request is sent.
//
// review-runrace 5, 7: each save carries when the words were written (`at`, by the window that wrote them), and a
// removal is kept as a mark with its time. A save older than what the file has is dropped, so a window's late save
// does not bring back words another window already sent. Saves of one request are written one after another (the
// newest of those waiting), and the app waits for them before it quits (`pendingRedoDrafts`).

type Entry = (StoredRedoDraft & { at: number }) | { deleted: true; at: number }

const draftsPath = (stage: StageStore<PixelDocument>): string => join(stage.dir, 'redo-requests.json')

const isDraft = (value: unknown): value is StoredRedoDraft => {
  if (value === null || typeof value !== 'object') return false
  const { text, cuts } = value as Partial<StoredRedoDraft>
  return typeof text === 'string' && cuts !== null && typeof cuts === 'object' &&
    Object.values(cuts).every((id) => typeof id === 'string')
}

const isEntry = (value: unknown): value is Entry => {
  if (value === null || typeof value !== 'object' || typeof (value as { at?: unknown }).at !== 'number') return false
  return (value as { deleted?: unknown }).deleted === true || isDraft(value)
}

async function readEntries(stage: StageStore<PixelDocument>): Promise<Record<string, Entry>> {
  const path = draftsPath(stage)
  if (!await exists(path)) return {}
  try {
    const raw = JSON.parse(await readFile(path, 'utf8')) as unknown
    if (raw === null || typeof raw !== 'object') return {}
    return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, Entry] => isEntry(entry[1])))
  } catch {
    return {}
  }
}

export async function readRedoDrafts(target: StageTarget): Promise<Record<string, StoredRedoDraft>> {
  const entries = await readEntries((await motionContext(target)).stage)
  return Object.fromEntries(Object.entries(entries).flatMap(([key, entry]) =>
    'deleted' in entry ? [] : [[key, { text: entry.text, cuts: entry.cuts }]]))
}

interface Save { target: StageTarget; key: string; draft: StoredRedoDraft | null; at: number }

async function writeSave({ target, key, draft, at }: Save): Promise<void> {
  await graphLock(await stageAsset(target), async () => {
    // A motion discarded meanwhile is not made again.
    const context = await motionContext(target).catch(() => null)
    if (!context) return
    const entries = await readEntries(context.stage)
    if ((entries[key]?.at ?? -Infinity) > at) return
    entries[key] = draft ? { text: draft.text, cuts: draft.cuts, at } : { deleted: true, at }
    await writeJsonAtomic(draftsPath(context.stage), entries)
  })
}

const queues = new Map<string, { latest: Save; running: Promise<void> }>()

/** Keeps (or with null, marks removed) one request's words written at `at`. Resolves once they (or newer) are on disk. */
export function saveRedoDraft(target: StageTarget, key: string, draft: StoredRedoDraft | null, at: number): Promise<void> {
  if ((draft && !isDraft(draft)) || !Number.isFinite(at)) return Promise.reject(new Error('다시 요청 글의 형식이 올바르지 않습니다'))
  const save: Save = { target, key, draft: draft && { text: draft.text, cuts: draft.cuts }, at }
  const id = JSON.stringify([target.root, target.assetId, target.stageId, key])
  const queued = queues.get(id)
  if (queued) {
    if (at >= queued.latest.at) queued.latest = save
    return queued.running
  }
  const entry = { latest: save, running: Promise.resolve() }
  entry.running = (async () => {
    try {
      let written: Save | undefined
      while (entry.latest !== written) {
        written = entry.latest
        await writeSave(written)
      }
    } finally {
      queues.delete(id)
    }
  })()
  queues.set(id, entry)
  return entry.running
}

/** The saves still being written, for the app to wait on before it quits; undefined when there are none. */
export function pendingRedoDrafts(): Promise<void> | undefined {
  if (!queues.size) return undefined
  return Promise.allSettled([...queues.values()].map(({ running }) => running)).then(() => undefined)
}
