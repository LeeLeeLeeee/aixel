/**
 * M33e 경로 판 저장(설계 4-4절): 라이브러리 `paths/<pathId>/<revision>.json`. 판은 다시 쓰지 않고, 저장마다 다음 판이 생깁니다.
 * game-workbench `main/assets/pathStore.ts`의 판 규칙(그사이 판이 늘면 거절, 바뀐 것이 없으면 거절)을 옮겼습니다.
 */
import { randomUUID } from 'node:crypto'
import { link, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { normalizeMeaning, parsePath, pathValue, PATH_ID, shapePointInside, SHAPE_BOUNDS_MESSAGE, type PathDraft, type PathRef, type PathRevision } from '../shared/effects/paths'
import type { PathListItem } from '../shared/effectPaths'

const FILE = /^([1-9][0-9]*)\.json$/
export const PATH_STALE = '저장하는 사이에 판 목록이 바뀌었습니다. 경로를 다시 연 뒤 저장해 주세요.'
export const PATH_UNCHANGED = '저장할 변경이 없습니다.'

export const pathsDir = (root: string): string => join(root, 'paths')
const pathDir = (root: string, pathId: string): string => {
  if (!PATH_ID.test(pathId)) throw new Error('올바른 경로 ID가 필요합니다.')
  return join(pathsDir(root), pathId)
}

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'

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

/**
 * 새 판을 저장합니다. `base`가 null이면 새 경로 판 1. 아니면 `latestRevision` 다음 판이고, 그사이 다른 판이 생겼으면 거절합니다.
 * 판 파일은 임시 파일을 하드 링크로 걸어 만들어, 같은 판 번호를 두 번 쓰지 않습니다.
 */
export async function savePath(root: string, base: { pathId: string; latestRevision: number } | null, draft: PathDraft): Promise<PathRevision> {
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
