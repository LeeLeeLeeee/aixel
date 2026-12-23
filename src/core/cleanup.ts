/**
 * Library cleanup (docs/contracts/m7a-migrate.md 5절): a preview of files that can go, then, once the person confirms
 * that preview, removal of the ones that still can. There is no library-wide lock: each asset is cleaned under its
 * graph lock and every stage lock, and its references are read again there just before anything is removed.
 */
import { randomUUID } from 'node:crypto'
import { readdir, readFile, rm, stat } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { CLEANUP_CATEGORY_WORDS, type CleanupView } from '../shared/cleanup'
import type { CleanupApply, CleanupCategory, CleanupPreview, CleanupResult, CleanupTarget } from '../shared/migration'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { hashJson, sha256 } from './hash'
import { listAssetIds, libraryPaths, openLibrary, type Library } from './library'
import { getMethod } from './method'
import { readHold } from './migrationHold'
import { BlobStore } from './blobs'
import { withAssetStageLocks } from './stageLock'

const DAY_MS = 24 * 60 * 60 * 1000
const HEX = /[0-9a-f]{64}/g
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
const BLOB_NAME = /^([0-9a-f]{64})\.[a-z0-9]{1,10}$/
/** `stages/<id>/checks/<hash>.json` and a motion's `stages/<id>/reviews/v<N>-<hash>.json`. */
const CACHE_DIRS = ['checks', 'reviews']
const CACHE_NAME = /(?:^|-)([0-9a-f]{64})\.json$/
const OPEN_RUN_STATES = ['queued', 'running']
const PREVIEW_DIR = '.cleanup'

export const CATEGORIES: CleanupCategory[] = ['unused-design', 'review-cache', 'unreferenced-blob']

interface Candidate {
  id: string
  blob: string
  /** Every hash its record names (its picture, the island before joining, the tiles it was joined from): a new field is kept too. */
  pictures: string[]
  createdAt: string
  fromCandidate: string | null
}

interface FileInfo {
  path: string
  bytes: number
  mtimeMs: number
}

/** What one asset folder holds and refers to, read in one pass. */
interface AssetScan {
  assetId: string
  dir: string
  name: string | null
  held: boolean
  /** The first file that could not be read: nothing in this asset is removed, and no blob anywhere. */
  problem: string | null
  /** Every SHA-256 written in the asset's kept JSON, and the hash of every document in its stages. */
  refs: Set<string>
  /** SHA-256 written inside review caches (their review pictures). Blobs named here wait until the cache is gone. */
  cacheRefs: Set<string>
  /** IDs a stage file or an unfinished run names (a chosen design, a redo source). */
  named: Set<string>
  candidates: Candidate[]
  caches: (FileInfo & { hash: string })[]
  blobs: (FileInfo & { hash: string })[]
}

/** Library-relative path with `/`, as the preview shows it. */
const rel = (lib: Library, path: string): string => relative(lib.root, path).split(sep).join('/')

const why = (error: unknown): string => error instanceof Error ? error.message : String(error)

async function info(path: string): Promise<FileInfo> {
  const s = await stat(path)
  return { path, bytes: s.size, mtimeMs: s.mtimeMs }
}

/** Every regular file under `dir`, skipping lock folders and half-written temp files. `skip` names folders to leave out. */
async function walk(dir: string, skip: (path: string) => boolean = () => false): Promise<string[]> {
  if (!(await exists(dir))) return []
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.name.endsWith('.lock') || entry.name.includes('.tmp-') || skip(path)) continue
    if (entry.isDirectory()) out.push(...await walk(path, skip))
    else if (entry.isFile()) out.push(path)
  }
  return out
}

/** Reads a JSON file whole. A file that does not parse counts as unreadable: its references are unknown. */
async function readText(path: string): Promise<{ text: string; value: unknown }> {
  const text = await readFile(path, 'utf8')
  return { text, value: JSON.parse(text) as unknown }
}

function addAll(set: Set<string>, text: string, pattern: RegExp): void {
  for (const match of text.matchAll(pattern)) set.add(match[0])
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function parseCandidates(value: unknown): Candidate[] {
  if (!Array.isArray(value)) throw new Error('candidates.json이 목록이 아닙니다')
  return value.map((item, i) => {
    const raw = record(item)
    if (!raw || typeof raw.id !== 'string' || typeof raw.blob !== 'string' || typeof raw.createdAt !== 'string') {
      throw new Error(`candidates.json ${i + 1}번째 시안의 id, blob, createdAt을 읽지 못했습니다`)
    }
    return { id: raw.id, blob: raw.blob, pictures: JSON.stringify(raw).match(HEX) ?? [], createdAt: raw.createdAt, fromCandidate: typeof raw.fromCandidate === 'string' ? raw.fromCandidate : null }
  })
}

const candidatesPath = (dir: string): string => join(dir, 'stages', '01-design', 'candidates.json')

function isCache(dir: string, path: string): boolean {
  const parts = relative(dir, path).split(sep)
  return parts.length === 4 && parts[0] === 'stages' && CACHE_DIRS.includes(parts[2]) && CACHE_NAME.test(parts[3])
}

/** A run that may still change the asset: queued, running, or done with a result nobody has taken or dropped yet. */
function openRun(value: unknown): boolean {
  const view = record(record(value)?.view)
  if (!view) return true
  return OPEN_RUN_STATES.includes(String(view.state)) || (view.state === 'done' && (view.decision === 'waiting' || view.decision === null))
}

async function scanAsset(lib: Library, assetId: string): Promise<AssetScan> {
  const dir = libraryPaths.asset(lib.root, assetId)
  const scan: AssetScan = { assetId, dir, name: null, held: false, problem: null, refs: new Set(), cacheRefs: new Set(), named: new Set(), candidates: [], caches: [], blobs: [] }
  let reading = join(dir, 'meta.json')
  try {
    const meta = record((await readText(reading)).value)
    if (!meta || typeof meta.method !== 'string') throw new Error('meta.json에 그림 방식이 없습니다')
    scan.name = typeof meta.name === 'string' ? meta.name : null
    scan.held = (await readHold(dir)) !== null
    const method = getMethod(meta.method)
    const blobDir = join(dir, 'blobs')
    for (const path of await walk(dir, (p) => p === blobDir)) {
      reading = path
      const where = relative(dir, path).split(sep)
      if (!meta.rigConfigurations && isCache(dir, path)) {
        addAll(scan.cacheRefs, (await readText(path)).text, HEX)
        scan.caches.push({ ...await info(path), hash: CACHE_NAME.exec(where[3])![1] })
        continue
      }
      if (!path.endsWith('.json')) continue
      const { text, value } = await readText(path)
      if (!meta.rigConfigurations && path === candidatesPath(dir)) {
        scan.candidates = parseCandidates(value)
        continue
      }
      addAll(scan.refs, text, HEX)
      if (where[0] === 'stages' || where[0] === 'rig-configurations' && where[2] === 'stages') {
        addAll(scan.named, text, UUID)
        const document = record(value)?.document
        if (document !== undefined) {
          scan.refs.add(hashJson(document))
          try { scan.refs.add(hashJson(method.parseDocument(document))) } catch { /* The app cannot open it either; its stored hash stays. */ }
        }
      }
      if (where[0] === 'runs' && where.length === 3 && where[2] === 'run.json' && openRun(value)) {
        for (const file of await walk(join(dir, 'runs', where[1]))) {
          if (file.endsWith('.json')) addAll(scan.named, await readFile(file, 'utf8'), UUID)
        }
      }
    }
    reading = blobDir
    for (const path of await walk(blobDir)) {
      const match = BLOB_NAME.exec(path.slice(blobDir.length + 1))
      if (match) scan.blobs.push({ ...await info(path), hash: match[1] })
    }
  } catch (error) {
    scan.problem = `${rel(lib, reading)}을 읽지 못했습니다(${why(error)})`
  }
  return scan
}

/** JSON outside the asset folders that may name a blob: bundles, the run list, profiles, hidden assets being made. */
async function scanLibraryFiles(lib: Library, assetIds: string[]): Promise<{ refs: Set<string>; problem: string | null }> {
  const refs = new Set<string>()
  const visible = new Set(assetIds.map((id) => libraryPaths.asset(lib.root, id)))
  // M28: body sketch runs keep their own PNGs and the AI's JSON, never a blob: an odd file there must not stop cleanup.
  const sketches = join(lib.root, 'mannequin', 'sketches')
  const skip = (path: string): boolean => visible.has(path) || path === join(lib.root, PREVIEW_DIR) || path === sketches
  for (const path of await walk(lib.root, skip)) {
    if (!path.endsWith('.json')) continue
    try {
      addAll(refs, (await readText(path)).text, HEX)
    } catch (error) {
      return { refs, problem: `${rel(lib, path)}을 읽지 못했습니다(${why(error)})` }
    }
  }
  return { refs, problem: null }
}

/** The files of one asset that can go now. `others` holds every hash named outside this asset. */
function eligible(scan: AssetScan, others: Set<string>, candidatesBefore: number, blobsBefore: number): Map<string, CleanupCategory> {
  const out = new Map<string, CleanupCategory>()
  if (scan.held || scan.problem) return out
  const old = (at: string): boolean => Date.parse(at) < candidatesBefore
  // A design stays if a stage or an unfinished run names it, if it is new, or if a design that stays was drawn from it.
  const kept = new Set(scan.candidates.filter(({ id, createdAt }) => scan.named.has(id) || !old(createdAt)).map(({ id }) => id))
  for (let grew = true; grew;) {
    grew = false
    for (const c of scan.candidates) {
      if (!kept.has(c.id) || !c.fromCandidate || kept.has(c.fromCandidate)) continue
      kept.add(c.fromCandidate)
      grew = true
    }
  }
  const named = new Set([...scan.refs, ...scan.cacheRefs, ...others, ...scan.candidates.filter(({ id }) => kept.has(id)).flatMap(({ pictures }) => pictures)])
  const unusedBlobs = new Set(scan.candidates.filter(({ id, blob }) => !kept.has(id) && !named.has(blob)).map(({ blob }) => blob))
  for (const cache of scan.caches) {
    if (!scan.refs.has(cache.hash) && cache.mtimeMs < candidatesBefore) out.set(cache.path, 'review-cache')
  }
  // Every blob, a design's picture too, waits 24 hours after it was last put (BlobStore.put renews the time).
  for (const blob of scan.blobs.filter(({ mtimeMs }) => mtimeMs < blobsBefore)) {
    if (unusedBlobs.has(blob.hash)) out.set(blob.path, 'unused-design')
    else if (!named.has(blob.hash)) out.set(blob.path, 'unreferenced-blob')
  }
  return out
}

function union(sets: Iterable<Set<string>>): Set<string> {
  const out = new Set<string>()
  for (const set of sets) for (const value of set) out.add(value)
  return out
}

/** Every hash named anywhere in the library outside `assetId`, any design of another asset included. */
function namedOutside(assetId: string, scans: AssetScan[], library: Set<string>): Set<string> {
  return union([library, ...scans.filter((s) => s.assetId !== assetId)
    .flatMap((s) => [s.refs, s.cacheRefs, new Set(s.candidates.flatMap(({ pictures }) => pictures))])])
}

async function sha256File(path: string): Promise<string> {
  return sha256(await readFile(path))
}

const previewPath = (root: string, previewId: string): string => join(root, PREVIEW_DIR, `${previewId}.json`)

/**
 * Looks for files to remove and saves the preview under `.cleanup/<previewId>.json`. Designs and review caches older
 * than `olderThanDays` qualify; unreferenced blobs also need to be at least 24 hours old.
 */
export async function previewCleanup(root: string, options: { olderThanDays: number; now?: Date }): Promise<CleanupView> {
  if (!Number.isInteger(options.olderThanDays) || options.olderThanDays < 0) throw new Error('며칠보다 오래된 것을 지울지 0 이상의 정수로 적어 주세요')
  const lib = await openLibrary(root)
  const now = options.now ?? new Date()
  const candidatesBefore = now.getTime() - options.olderThanDays * DAY_MS
  const blobsBefore = Math.min(candidatesBefore, now.getTime() - DAY_MS)
  const ids = await listAssetIds(lib)
  const scans = await Promise.all(ids.map((id) => scanAsset(lib, id)))
  const library = await scanLibraryFiles(lib, ids)
  const blocked: CleanupPreview['blocked'] = []
  const unreadable = [library.problem, ...scans.map((s) => s.problem)].filter((p): p is string => p !== null)
  for (const scan of scans.filter((s) => s.problem)) {
    const scope = `assets/${scan.assetId}`
    const message = `${scan.problem}. 이 에셋에서는 아무것도 지우지 않습니다.`
    blocked.push({ category: 'unused-design', scope, message }, { category: 'review-cache', scope, message })
  }
  if (unreadable.length) {
    const message = `참조를 다 읽지 못해 어느 에셋의 blob도 지우지 않습니다. ${unreadable[0]}${unreadable.length > 1 ? ` 외 ${unreadable.length - 1}곳` : ''}.`
    blocked.push({ category: 'unused-design', scope: '모든 에셋', message }, { category: 'unreferenced-blob', scope: '모든 에셋', message })
  }
  const targets: CleanupTarget[] = []
  for (const scan of scans) {
    for (const [path, category] of eligible(scan, namedOutside(scan.assetId, scans, library.refs), candidatesBefore, blobsBefore)) {
      if (unreadable.length && category !== 'review-cache') continue
      const { bytes } = await info(path)
      targets.push({ path: rel(lib, path), category, bytes, sha256: await sha256File(path) })
    }
  }
  targets.sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || a.path.localeCompare(b.path))
  const totals = Object.fromEntries(CATEGORIES.map((category) => {
    const of = targets.filter((t) => t.category === category)
    return [category, { files: of.length, bytes: of.reduce((sum, t) => sum + t.bytes, 0) }]
  })) as CleanupPreview['totals']
  const preview: CleanupPreview = {
    previewId: randomUUID(),
    library: { root: lib.root, libraryId: lib.info.libraryId },
    createdAt: now.toISOString(),
    candidatesBefore: new Date(candidatesBefore).toISOString(),
    blobsBefore: new Date(blobsBefore).toISOString(),
    targets,
    totals,
    bytes: targets.reduce((sum, t) => sum + t.bytes, 0),
    blocked
  }
  await writeJsonAtomic(previewPath(lib.root, preview.previewId), preview)
  const assetNames = Object.fromEntries(scans.map((s) => [s.assetId, s.name ?? s.assetId]))
  return { preview, assetNames }
}

/** The asset a target path belongs to (`assets/<id>/…`), or null for anything else. */
function targetAsset(path: string): string | null {
  const parts = path.split('/')
  return parts.length >= 3 && parts[0] === 'assets' && !parts[1].startsWith('.') ? parts[1] : null
}

/**
 * Removes the confirmed preview's files that are still the same file, in the same category, and still removable when
 * read again under the asset's locks. Everything else is skipped with its reason.
 */
export async function applyCleanup(request: CleanupApply): Promise<CleanupResult> {
  const lib = await openLibrary(request.library.root)
  if (lib.info.libraryId !== request.library.libraryId) throw new Error('라이브러리 ID가 미리보기 때와 다릅니다. 다시 미리보기를 보세요')
  const path = previewPath(lib.root, request.previewId)
  if (!/^[0-9a-f-]{36}$/.test(request.previewId) || !(await exists(path))) throw new Error('확인한 미리보기를 찾을 수 없습니다. 다시 미리보기를 보세요')
  const preview = await readJson(path) as CleanupPreview
  if (preview.library.libraryId !== lib.info.libraryId || resolve(preview.library.root) !== lib.root) {
    throw new Error('다른 라이브러리의 미리보기입니다. 다시 미리보기를 보세요')
  }
  const candidatesBefore = Date.parse(preview.candidatesBefore)
  const blobsBefore = Math.min(Date.parse(preview.blobsBefore), Date.parse(preview.createdAt) - DAY_MS)
  const ids = await listAssetIds(lib)
  const scans = await Promise.all(ids.map((id) => scanAsset(lib, id)))
  const library = await scanLibraryFiles(lib, ids)
  const elsewhere = [library.problem, ...scans.map((s) => s.problem)].find((p) => p !== null) ?? null
  const result: CleanupResult = { removed: [], skipped: [] }
  const skip = (target: CleanupTarget, message: string): void => { result.skipped.push({ target, message }) }

  const byAsset = new Map<string, CleanupTarget[]>()
  for (const target of preview.targets) {
    const assetId = targetAsset(target.path)
    if (!assetId || target.path.split('/').includes('..')) {
      skip(target, '에셋 폴더 밖의 파일이라 지우지 않습니다.')
      continue
    }
    byAsset.set(assetId, [...byAsset.get(assetId) ?? [], target])
  }

  for (const [assetId, targets] of byAsset) {
    const dir = libraryPaths.asset(lib.root, assetId)
    if (!ids.includes(assetId) || !(await exists(join(dir, 'meta.json')))) {
      for (const target of targets) skip(target, '에셋이 없어졌습니다.')
      continue
    }
    const blobs = new BlobStore(join(dir, 'blobs'))
    await withAssetStageLocks(dir, () => blobs.withLock(async () => {
      const scan = await scanAsset(lib, assetId)
      const stop = scan.held ? '이전 중인 에셋이라 지우지 않습니다.' : scan.problem ? `${scan.problem}. 이 에셋에서는 지우지 않습니다.` : null
      const now = eligible(scan, namedOutside(assetId, scans, library.refs), candidatesBefore, blobsBefore)
      const go: CleanupTarget[] = []
      for (const target of targets) {
        const full = join(lib.root, ...target.path.split('/'))
        if (stop) { skip(target, stop); continue }
        if (elsewhere && target.category !== 'review-cache') { skip(target, `참조를 다 읽지 못해 blob을 지우지 않습니다. ${elsewhere}.`); continue }
        if (!(await exists(full))) { skip(target, '이미 없습니다.'); continue }
        if (await sha256File(full) !== target.sha256) { skip(target, '미리보기 뒤에 파일이 바뀌었습니다.'); continue }
        const category = now.get(full)
        if (category !== target.category) {
          skip(target, category ? `이제는 ${CLEANUP_CATEGORY_WORDS[category]}(이)라 이번에는 지우지 않습니다. 다음 미리보기에서 다룹니다.` : '이제는 쓰는 곳이 있거나 새 파일이라 지우지 않습니다.')
          continue
        }
        go.push(target)
      }
      // Unused designs leave candidates.json first, so a stop in between leaves at most an unreferenced blob.
      const designBlobs = new Set(go.filter((t) => t.category === 'unused-design').map((t) => t.path.split('/').at(-1)!.split('.')[0]))
      if (designBlobs.size) {
        await writeJsonAtomic(candidatesPath(dir), (await readJson(candidatesPath(dir)) as Record<string, unknown>[])
          .filter((c) => !designBlobs.has(String(c.blob))))
      }
      for (const target of go) {
        await rm(join(lib.root, ...target.path.split('/')))
        result.removed.push(target)
      }
    }))
  }
  await rm(path, { force: true })
  return result
}
