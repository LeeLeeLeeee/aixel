/**
 * M33e 경로 판 저장(설계 4-4절): 라이브러리 `paths/<pathId>/<revision>.json`. 판은 다시 쓰지 않고, 저장마다 다음 판이 생깁니다.
 * game-workbench `main/assets/pathStore.ts`의 판 규칙(그사이 판이 늘면 거절, 바뀐 것이 없으면 거절)을 옮겼습니다.
 */
import { randomUUID } from 'node:crypto'
import { link, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EFFECT_VALUES_STAGE } from '../shared/effects/editor'
import { normalizeMeaning, parsePath, pathValue, PATH_ID, shapePointInside, SHAPE_BOUNDS_MESSAGE, type PathDraft, type PathRef, type PathRevision } from '../shared/effects/paths'
import type { PathListItem } from '../shared/effectPaths'
import { libraryPaths, listAssetIds, type Library } from './library'
import { withStageLock } from './stageLock'

const FILE = /^([1-9][0-9]*)\.json$/
export const PATH_STALE = '저장하는 사이에 판 목록이 바뀌었습니다. 경로를 다시 연 뒤 저장해 주세요.'
export const PATH_UNCHANGED = '저장할 변경이 없습니다.'

export const pathsDir = (root: string): string => join(root, 'paths')
const pathDir = (root: string, pathId: string): string => {
  if (!PATH_ID.test(pathId)) throw new Error('올바른 경로 ID가 필요합니다.')
  return join(pathsDir(root), pathId)
}

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'

/** Serializes removal with operations that write a path revision or attach it to an effect. */
export async function withPathLock<T>(root: string, pathId: string, work: () => Promise<T>): Promise<T> {
  const dir = pathDir(root, pathId)
  await mkdir(pathsDir(root), { recursive: true })
  return withStageLock(`${dir}.lock`, work)
}

/** 한 경로의 판 번호(큰 것부터). 경로가 없으면 빈 목록. */
export async function pathRevisions(root: string, pathId: string): Promise<number[]> {
  try {
    return (await readdir(pathDir(root, pathId))).flatMap((file) => {
      const n = Number(FILE.exec(file)?.[1])
      return Number.isSafeInteger(n) ? [n] : []
    }).sort((a, b) => b - a)
  } catch (error) {
    if (missing(error)) return []
    throw error
  }
}

export async function readPath(root: string, ref: PathRef): Promise<PathRevision> {
  if (!Number.isSafeInteger(ref.revision) || ref.revision < 1) throw new Error('올바른 판 번호가 필요합니다.')
  let raw: string
  try {
    raw = await readFile(join(pathDir(root, ref.pathId), `${ref.revision}.json`), 'utf8')
  } catch (error) {
    if (missing(error)) throw new Error(`경로 판이 없습니다(${ref.revision}판).`, { cause: error })
    throw error
  }
  const path = pathValue(parsePath(JSON.parse(raw)))
  if (path.id !== ref.pathId || path.revision !== ref.revision) throw new Error('파일 이름과 경로 ID 또는 판 번호가 다릅니다.')
  return path
}

/** 경로마다 마지막 판 한 줄. 읽지 못한 판은 `problems`에 적고 건너뜁니다. */
export async function listPaths(root: string): Promise<{ paths: PathListItem[]; problems: string[] }> {
  const paths: PathListItem[] = []
  const problems: string[] = []
  let ids: string[]
  try {
    ids = (await readdir(pathsDir(root), { withFileTypes: true })).filter((e) => e.isDirectory() && PATH_ID.test(e.name)).map((e) => e.name)
  } catch (error) {
    if (missing(error)) return { paths, problems }
    throw error
  }
  for (const pathId of ids) {
    const revision = (await pathRevisions(root, pathId))[0]
    if (!revision) continue
    try {
      const path = await readPath(root, { pathId, revision })
      paths.push({ pathId, revision, name: path.name, use: path.use, createdAt: path.createdAt })
    } catch (error) {
      problems.push(`${pathId} · ${revision}판 · ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  paths.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return { paths, problems }
}

async function readOptional(file: string): Promise<string> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if (missing(error)) return ''
    throw error
  }
}

function containsPathRef(value: unknown, pathId: string): boolean {
  if (Array.isArray(value)) return value.some((entry) => containsPathRef(entry, pathId))
  if (!value || typeof value !== 'object') return false
  if ('pathId' in value && value.pathId === pathId && 'revision' in value && Number.isSafeInteger(value.revision)) return true
  return Object.values(value).some((entry) => containsPathRef(entry, pathId))
}

async function fileUsesPath(file: string, pathId: string): Promise<boolean> {
  const raw = await readOptional(file)
  return raw.includes(pathId) && containsPathRef(JSON.parse(raw), pathId)
}

/** Drafts, versions, attempts and undo records can all keep references to an older path revision. */
async function pathRefFile(dir: string, pathId: string): Promise<string | null> {
  try {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name)
      if (entry.isDirectory() && !entry.name.startsWith('.')) {
        const found = await pathRefFile(file, pathId)
        if (found) return found
      } else if (entry.isFile() && entry.name.endsWith('.json') && await fileUsesPath(file, pathId)) return file
    }
    return null
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
}

async function nameIn(file: string, fallback: string): Promise<string> {
  const raw = await readOptional(file)
  if (!raw) return fallback
  const data = JSON.parse(raw) as { name?: string } | null
  return typeof data?.name === 'string' ? data.name : fallback
}

async function pathUser(lib: Library, pathId: string): Promise<string | null> {
  const sets = join(lib.root, 'effect-sets')
  const entries = await readdir(sets, { withFileTypes: true }).catch((error: unknown) => {
    if (missing(error)) return []
    throw error
  })
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const dir = join(sets, entry.name)
    if (await pathRefFile(dir, pathId)) return `스킬 그림 묶음 「${await nameIn(join(dir, 'set.json'), entry.name)}」`
  }
  const shape = await pathRefFile(join(lib.root, 'start-shapes'), pathId)
  if (shape) return `시작 모양 「${await nameIn(shape, '이름 없음')}」`
  for (const assetId of await listAssetIds(lib)) {
    const dir = libraryPaths.asset(lib.root, assetId)
    if (await fileUsesPath(join(dir, 'kind-request.json'), pathId) || await pathRefFile(join(dir, 'stages', EFFECT_VALUES_STAGE), pathId)) {
      return `이펙트 「${await nameIn(join(dir, 'meta.json'), assetId)}」`
    }
  }
  return null
}

export async function removePath(lib: Library, ref: PathRef): Promise<null> {
  const { pathId, revision } = ref
  return withPathLock(lib.root, pathId, async () => {
    if ((await pathRevisions(lib.root, pathId))[0] !== revision) throw new Error('경로 목록이 바뀌었습니다. 다시 연 뒤 지워 주세요.')
    const path = await readPath(lib.root, ref)
    const usedBy = await pathUser(lib, pathId)
    if (usedBy) throw new Error(`${usedBy}에서 「${path.name}」 경로를 쓰고 있어 지울 수 없습니다.`)
    const dir = pathDir(lib.root, pathId)
    const removed = join(pathsDir(lib.root), `.removed-${randomUUID()}`)
    await rename(dir, removed)
    await rm(removed, { recursive: true, force: true })
    return null
  })
}

/**
 * 새 판을 저장합니다. `base`가 null이면 새 경로 판 1. 아니면 `latestRevision` 다음 판이고, 그사이 다른 판이 생겼으면 거절합니다.
 * 판 파일은 임시 파일을 하드 링크로 걸어 만들어, 같은 판 번호를 두 번 쓰지 않습니다.
 */
export async function savePath(root: string, base: { pathId: string; latestRevision: number } | null, draft: PathDraft): Promise<PathRevision> {
  return base ? withPathLock(root, base.pathId, () => saveRevision(root, base, draft)) : saveRevision(root, base, draft)
}

async function saveRevision(root: string, base: { pathId: string; latestRevision: number } | null, draft: PathDraft): Promise<PathRevision> {
  const pathId = base?.pathId ?? `path-${randomUUID()}`
  const latest = base?.latestRevision ?? 0
  const revision = latest + 1
  const path = pathValue(parsePath({ ...draft, meaning: normalizeMeaning(draft.meaning), version: 1, id: pathId, revision, createdAt: new Date().toISOString() }))
  if (path.kind === 'shape' && path.points.some((point) => !shapePointInside(point, path.backdrop))) throw new Error(SHAPE_BOUNDS_MESSAGE)
  const dir = pathDir(root, pathId)
  if (base) {
    if ((await pathRevisions(root, pathId))[0] !== latest) throw new Error(PATH_STALE)
    const previous = await readPath(root, { pathId, revision: latest })
    if (JSON.stringify(previous) === JSON.stringify({ ...path, revision: previous.revision, createdAt: previous.createdAt })) throw new Error(PATH_UNCHANGED)
  }
  await mkdir(dir, { recursive: true })
  const tmp = join(dir, `.${randomUUID()}.tmp`)
  try {
    await writeFile(tmp, JSON.stringify(path, null, 2) + '\n', { flag: 'wx' })
    try {
      await link(tmp, join(dir, `${revision}.json`))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(PATH_STALE, { cause: error })
      throw error
    }
  } finally {
    await rm(tmp, { force: true })
  }
  return path
}
