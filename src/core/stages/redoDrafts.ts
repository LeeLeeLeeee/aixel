import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { StageTarget } from '../../shared/stages'
import type { RedoSaveAnswer, StoredRedoDraft, StoredRedoEntry } from '../../shared/motions'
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
// review-runrace2 5: each change is written at the next revision of the file, under its lock, and a removal stays as a
// mark. A window saves over the revision it last read or wrote: a change another window made after that is kept and
// sent back (`conflict`), so a late save never brings back words already sent, and no window's clock decides the order.
// Saves of one window's request are written one after another (the newest of those waiting); the app waits for them,
// and tries once more those that failed, before it quits (`pendingRedoDrafts`).

type Entry = (StoredRedoDraft & { rev: number; by: string | null }) | { deleted: true; rev: number; by: string | null }

const draftsPath = (stage: StageStore<PixelDocument>): string => join(stage.dir, 'redo-requests.json')

const isDraft = (value: unknown): value is StoredRedoDraft => {
  if (value === null || typeof value !== 'object') return false
  const { text, cuts } = value as Partial<StoredRedoDraft>
  return typeof text === 'string' && cuts !== null && typeof cuts === 'object' &&
    Object.values(cuts).every((id) => typeof id === 'string')
}

/** An entry as kept, or as an earlier build kept it (review-runrace2 1: words without a revision count as revision 0). */
function entryOf(value: unknown): Entry | null {
  if (value === null || typeof value !== 'object') return null
  const { rev, by, deleted } = value as { rev?: unknown; by?: unknown; deleted?: unknown }
  const kept = { rev: typeof rev === 'number' && Number.isInteger(rev) && rev >= 0 ? rev : 0, by: typeof by === 'string' ? by : null }
  if (deleted === true) return { deleted: true, ...kept }
  return isDraft(value) ? { text: value.text, cuts: value.cuts, ...kept } : null
}

/**
 * The file as read: no file is no words; a file that cannot be read or parsed is an error (review-runrace2 8), so it is
 * never taken as empty and written over. Values not understood are kept as they are when the file is written again.
 */
async function readFileEntries(stage: StageStore<PixelDocument>): Promise<{ raw: Record<string, unknown>; entries: Record<string, Entry> }> {
  const path = draftsPath(stage)
  if (!await exists(path)) return { raw: {}, entries: {} }
  const raw = JSON.parse(await readFile(path, 'utf8')) as unknown
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('다시 요청 글 파일의 형식이 올바르지 않습니다')
  const entries = Object.entries(raw).flatMap(([key, value]) => {
    const entry = entryOf(value)
    return entry ? [[key, entry] as const] : []
  })
  return { raw: raw as Record<string, unknown>, entries: Object.fromEntries(entries) }
}

const stored = (entry: Entry): StoredRedoEntry =>
  ({ draft: 'deleted' in entry ? null : { text: entry.text, cuts: entry.cuts }, rev: entry.rev })

/** Every request's kept words (null once sent) with its revision. Rejects when the file cannot be read. */
export async function readRedoDrafts(target: StageTarget): Promise<Record<string, StoredRedoEntry>> {
  const { entries } = await readFileEntries((await motionContext(target)).stage)
  return Object.fromEntries(Object.entries(entries).map(([key, entry]) => [key, stored(entry)]))
}

interface Save { target: StageTarget; key: string; draft: StoredRedoDraft | null; base: number; by: string }

async function writeSave({ target, key, draft, base, by }: Save): Promise<RedoSaveAnswer> {
  return graphLock(await stageAsset(target), async () => {
    // A motion discarded meanwhile is not made again; its words went with it.
    const context = await motionContext(target).catch(() => null)
    if (!context) return { rev: base }
    const { raw, entries } = await readFileEntries(context.stage)
    const now = entries[key]
    if (now && now.rev > base && now.by !== by) return { conflict: stored(now) }
    const rev = Math.max(0, ...Object.values(entries).map((entry) => entry.rev)) + 1
    const entry: Entry = draft ? { text: draft.text, cuts: draft.cuts, rev, by } : { deleted: true, rev, by }
    await writeJsonAtomic(draftsPath(context.stage), { ...raw, [key]: entry })
    return { rev }
  })
}

const queues = new Map<string, { latest: Save; running: Promise<RedoSaveAnswer> }>()
/** review-runrace2 9: the newest save of each that failed and was not written since; tried again before the app quits. */
const failed = new Map<string, Save>()

/** Keeps (or with null, marks removed) one request's words over revision `base`. Resolves once they (or newer) are on disk. */
export function saveRedoDraft(target: StageTarget, key: string, draft: StoredRedoDraft | null, base: number, by: string): Promise<RedoSaveAnswer> {
  if ((draft && !isDraft(draft)) || !Number.isInteger(base) || base < 0 || typeof by !== 'string' || !by) {
    return Promise.reject(new Error('다시 요청 글의 형식이 올바르지 않습니다'))
  }
  const save: Save = { target, key, draft: draft && { text: draft.text, cuts: draft.cuts }, base, by }
  const id = JSON.stringify([target.root, target.assetId, target.stageId, key, by])
  const queued = queues.get(id)
  if (queued) {
    queued.latest = save
    return queued.running
  }
  const entry = { latest: save, running: Promise.resolve<RedoSaveAnswer>({ rev: base }) }
  entry.running = (async () => {
    let written: Save | undefined
    try {
      let answer: RedoSaveAnswer = { rev: base }
      while (entry.latest !== written) {
        written = entry.latest
        answer = await writeSave(written)
      }
      failed.delete(id)
      return answer
    } catch (error) {
      if (written) failed.set(id, entry.latest)
      throw error
    } finally {
      queues.delete(id)
    }
  })()
  queues.set(id, entry)
  return entry.running
}

/**
 * The saves still being written, and one more try of those that failed, for the app to wait on before it quits;
 * undefined when there are none.
 */
export function pendingRedoDrafts(): Promise<void> | undefined {
  const again = [...failed.entries()].filter(([id]) => !queues.has(id))
    .map(([, { target, key, draft, base, by }]) => saveRedoDraft(target, key, draft, base, by))
  const waits = [...[...queues.values()].map(({ running }) => running), ...again]
  if (!waits.length) return undefined
  return Promise.allSettled(waits).then(() => undefined)
}
