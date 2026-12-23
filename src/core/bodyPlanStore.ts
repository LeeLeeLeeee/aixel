/**
 * M11b: where a library keeps its user body plans, and reading their confirmed versions into the registry
 * (`shared/bodyPlan.ts`). Opening a library calls `loadLibraryBodyPlans`; editing lives in `bodyPlanLibrary.ts`.
 */
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isBuiltInBodyPlan, readBodyPlan, setLibraryBodyPlans } from '../shared/bodyPlan'
import type { MannequinTemplate } from '../shared/mannequin'
import { exists, readJson } from './fsx'
import { asRecord } from '../shared/json'

type Raw = Record<string, unknown>
type Lib = { root: string }

export const bodiesDir = (lib: Lib): string => join(lib.root, 'mannequin', 'bodies')
export const planDir = (lib: Lib, id: string): string => join(bodiesDir(lib), id)
export const draftPath = (lib: Lib, id: string): string => join(planDir(lib, id), 'draft.json')
export const versionPath = (lib: Lib, id: string, n: number): string => join(planDir(lib, id), 'versions', `v${n}.json`)

/** The longest user plan id. */
export const PLAN_ID_MAX = 40
/** A user plan id: small letters, digits and `-`, not one of the app's. */
const ID = new RegExp(`^[a-z][a-z0-9-]{0,${PLAN_ID_MAX - 1}}$`)

/** Whether `id` can name a user plan folder (the list reads only these, 리뷰 8). */
export function isPlanId(id: string): boolean {
  return ID.test(id) && !isBuiltInBodyPlan(id)
}

export async function planIds(lib: Lib): Promise<string[]> {
  const dir = bodiesDir(lib)
  if (!(await exists(dir))) return []
  return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() && ID.test(e.name)).map((e) => e.name).sort()
}

export async function versions(lib: Lib, id: string): Promise<number[]> {
  const dir = join(planDir(lib, id), 'versions')
  if (!(await exists(dir))) return []
  return (await readdir(dir)).map((n) => /^v(\d+)\.json$/.exec(n)).filter((m): m is RegExpExecArray => m !== null).map((m) => Number(m[1])).sort((a, b) => a - b)
}

export async function readVersion(lib: Lib, id: string, n: number): Promise<Raw> {
  const path = versionPath(lib, id, n)
  const document = asRecord(asRecord(await readJson(path), path).document, `${path} document`)
  if (document.id !== id || document.version !== n) throw new Error(`${path}: 문서의 id나 판 번호가 파일과 다릅니다`)
  return document
}

/** One confirmed version file as read: its document and plan, or why it cannot be used. */
export type ReadVersion =
  | { id: string; version: number; document: Raw; plan: MannequinTemplate; problem: null }
  | { id: string; version: number; document: null; plan: null; problem: string }

/** Version files already read, by path, kept while the file's time and size stay the same. */
const read = new Map<string, { stamp: string; entry: ReadVersion }>()

async function readOne(lib: Lib, id: string, n: number): Promise<ReadVersion> {
  const path = versionPath(lib, id, n)
  try {
    const info = await stat(path)
    const stamp = `${info.mtimeMs}:${info.size}`
    const cached = read.get(path)
    if (cached?.stamp === stamp) return cached.entry
    const document = await readVersion(lib, id, n)
    const entry: ReadVersion = { id, version: n, document, plan: readBodyPlan(document, `v${n}.json`), problem: null }
    read.set(path, { stamp, entry })
    return entry
  } catch (error) {
    return { id, version: n, document: null, plan: null, problem: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Every confirmed user plan version of the library, read and checked once each; the ones that read become the
 * library's plans in the registry (replacing an earlier read of it), the others are listed with why (리뷰 2).
 */
export async function loadLibraryBodyPlans(lib: Lib): Promise<ReadVersion[]> {
  const out: ReadVersion[] = []
  for (const id of await planIds(lib)) {
    if (isBuiltInBodyPlan(id)) continue
    for (const n of await versions(lib, id)) out.push(await readOne(lib, id, n))
  }
  setLibraryBodyPlans(lib.root, out.flatMap((entry) => (entry.plan ? [entry.plan] : [])))
  return out
}
