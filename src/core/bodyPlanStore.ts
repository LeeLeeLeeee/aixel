/**
 * M11b: where a library keeps its user body plans, and reading their confirmed versions into the registry
 * (`shared/bodyPlan.ts`). Opening a library calls `loadLibraryBodyPlans`; editing lives in `bodyPlanLibrary.ts`.
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isBuiltInBodyPlan, readBodyPlan, registerBodyPlans } from '../shared/bodyPlan'
import { exists, readJson } from './fsx'
import { asRecord } from './json'

type Raw = Record<string, unknown>
type Lib = { root: string }

export const bodiesDir = (lib: Lib): string => join(lib.root, 'mannequin', 'bodies')
export const planDir = (lib: Lib, id: string): string => join(bodiesDir(lib), id)
export const draftPath = (lib: Lib, id: string): string => join(planDir(lib, id), 'draft.json')
export const versionPath = (lib: Lib, id: string, n: number): string => join(planDir(lib, id), 'versions', `v${n}.json`)

/** A user plan id: small letters, digits and `-`, not one of the app's. */
const ID = /^[a-z][a-z0-9-]{0,39}$/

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

/** Version files already read into the registry, by path: a confirmed version never changes. */
const loaded = new Set<string>()

/**
 * Registers every confirmed user plan version of the library (once each). A version that cannot be read is left out;
 * the 「몸 틀」 list says why, and a character on it says the plan is missing.
 */
export async function loadLibraryBodyPlans(lib: Lib): Promise<void> {
  for (const id of await planIds(lib)) {
    if (isBuiltInBodyPlan(id)) continue
    for (const n of await versions(lib, id)) {
      const path = versionPath(lib, id, n)
      if (loaded.has(path)) continue
      try {
        registerBodyPlans([readBodyPlan(await readVersion(lib, id, n), path)])
        loaded.add(path)
      } catch { /* listBodyPlans shows why. */ }
    }
  }
}

