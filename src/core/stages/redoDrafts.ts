import { readFile, rm } from 'node:fs/promises'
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

const draftsPath = (stage: StageStore<PixelDocument>): string => join(stage.dir, 'redo-requests.json')

const isDraft = (value: unknown): value is StoredRedoDraft => {
  if (value === null || typeof value !== 'object') return false
  const { text, cuts } = value as Partial<StoredRedoDraft>
  return typeof text === 'string' && cuts !== null && typeof cuts === 'object' &&
    Object.values(cuts).every((id) => typeof id === 'string')
}

async function readDrafts(stage: StageStore<PixelDocument>): Promise<Record<string, StoredRedoDraft>> {
  const path = draftsPath(stage)
  if (!await exists(path)) return {}
  try {
    const raw = JSON.parse(await readFile(path, 'utf8')) as unknown
    if (raw === null || typeof raw !== 'object') return {}
    return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, StoredRedoDraft] => isDraft(entry[1])))
  } catch {
    return {}
  }
}

export async function readRedoDrafts(target: StageTarget): Promise<Record<string, StoredRedoDraft>> {
  return readDrafts((await motionContext(target)).stage)
}

/** Keeps (or with null, removes) one request's words. A motion discarded meanwhile is not made again. */
export async function saveRedoDraft(target: StageTarget, key: string, draft: StoredRedoDraft | null): Promise<void> {
  if (draft && !isDraft(draft)) throw new Error('다시 요청 글의 형식이 올바르지 않습니다')
  await graphLock(await stageAsset(target), async () => {
    const { stage } = await motionContext(target)
    const drafts = await readDrafts(stage)
    if (draft) drafts[key] = { text: draft.text, cuts: draft.cuts }
    else delete drafts[key]
    if (Object.keys(drafts).length) await writeJsonAtomic(draftsPath(stage), drafts)
    else await rm(draftsPath(stage), { force: true })
  })
}
