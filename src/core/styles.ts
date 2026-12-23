import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, open, readFile, readdir, readlink, realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import {
  STYLE_TEST_LIMIT, type AssetStyleSelection, type AssetStyleSnapshot, type LibraryStyle, type StyleDeleteResult, type StyleDraft, type StyleEdit,
  type StyleImageRef, type StyleListItem, type StyleRef, type StyleTarget, type StyleTestResult, type StyleUsage
} from '../shared/styles'
import { configurationNumbers, configurationRoot, type AssetHandle } from './asset'
import { BlobStore } from './blobs'
import { readJson, writeJsonAtomic, type WriteHooks } from './fsx'
import { canonicalJson, sha256 } from './hash'
import { asArray, asInt, asRecord, asString } from '../shared/json'
import { libraryPaths, type Library, readProfile } from './library'
import { decodePng } from './png'
import { withStageLock } from './stageLock'
import { parseStyleId, parseStyleRef } from './styleRef'
import {
  parseLibraryStyle, parseStyleEdit, parseStyleFields, parseStyleImage, parseStyleImages, parseStyleTarget,
  parseStyleUuid, styleName
} from './styleValues'

export { parseStyleRef } from './styleRef'
export { parseStyleEdit, parseStyleFields } from './styleValues'

const stylesDir = (lib: Library): string => libraryPaths.styles(lib.root)
const currentPath = (lib: Library, id: string): string => join(stylesDir(lib), `${parseStyleId(id)}.json`)
const draftRoot = (lib: Library): string => join(stylesDir(lib), '.drafts')

function targetDir(lib: Library, input: StyleTarget): string {
  const target = parseStyleTarget(input)
  return 'draftId' in target ? join(draftRoot(lib), target.draftId) : join(stylesDir(lib), target.styleId)
}

const archivePath = (lib: Library, ref: StyleRef): string =>
  join(targetDir(lib, ref), `v${asInt(ref.version, '화풍 판 번호', 1)}.json`)
const draftPath = (lib: Library, draftId: string): string => join(targetDir(lib, { draftId }), 'draft.json')
const testsPath = (lib: Library, target: StyleTarget): string => join(targetDir(lib, target), 'tests.json')
const imageStore = (lib: Library, target: StyleTarget): BlobStore => new BlobStore(join(targetDir(lib, target), 'images'))

function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

async function pathExists(path: string): Promise<boolean> {
  return lstat(path).then(() => true, (error: unknown) => {
    if (missing(error)) return false
    throw error
  })
}

async function optionalJson(path: string): Promise<unknown> {
  try { return await readJson(path) } catch (error) {
    if (missing(error)) return undefined
    throw error
  }
}

async function entries(dir: string) {
  return readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
    if (missing(error)) return []
    throw error
  })
}

function jsonNames(items: Awaited<ReturnType<typeof entries>>, includeDotNames = false): string[] {
  return items.filter(({ name }) => (includeDotNames || !name.startsWith('.')) && name.endsWith('.json'))
    .map(({ name }) => name.slice(0, -5)).sort()
}

async function sameFile(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([lstat(left, { bigint: true }), lstat(right, { bigint: true })])
    .catch((error: unknown) => {
      if (missing(error)) return []
      throw error
    })
  return !!a && !!b && a.dev === b.dev && a.ino === b.ino
}

async function sameSpellingOnDisk(expected: string, actual: string): Promise<boolean> {
  return actual === expected || (actual.toLowerCase() === expected.toLowerCase() && await sameFile(expected, actual))
}

async function insideStyle(boundary: string, actual: string): Promise<boolean> {
  const parts = actual.split(sep)
  const depth = boundary.split(sep).length
  const actualBoundary = parts.slice(0, depth).join(sep)
  return parts.length > depth && boundary.toLowerCase() === actualBoundary.toLowerCase() &&
    await sameFile(boundary, actualBoundary)
}

// Resolve the configured library root first, then check each existing component before any write.
async function checkWritePath(lib: Library, path: string, scope = path): Promise<void> {
  const root = await realpath(lib.root)
  const boundary = resolve(root, relative(lib.root, scope))
  let candidate = lib.root
  for (const name of relative(lib.root, path).split(sep)) {
    candidate = join(candidate, name)
    const info = await lstat(candidate).catch((error: unknown) => {
      if (missing(error)) return null
      throw error
    })
    if (!info) return
    const expected = resolve(root, relative(lib.root, candidate))
    const actual = await realpath(candidate).catch((error: unknown) => {
      if (missing(error) && !info.isSymbolicLink()) return expected
      return null
    })
    const descendant = scope !== path && expected.startsWith(boundary + sep)
    const allowed = actual && (descendant ? await insideStyle(boundary, actual) :
      await sameSpellingOnDisk(expected, actual) || (scope !== path && candidate === path && await insideStyle(boundary, actual)))
    if (!allowed) {
      throw new Error(`화풍 저장 경로가 폴더 밖을 가리킵니다 (${basename(candidate)}). 연결 경로를 바로잡고 다시 시도해 주세요.`)
    }
  }
}

async function checkCurrentWrite(lib: Library, id: string): Promise<void> {
  await checkWritePath(lib, currentPath(lib, id), targetDir(lib, { styleId: id }))
}

async function writeTargetJson(lib: Library, target: StyleTarget, path: string, value: unknown, hooks?: WriteHooks): Promise<void> {
  await checkWritePath(lib, path, targetDir(lib, target))
  await writeJsonAtomic(path, value, hooks)
}

/** This lock is shared with game-workbench. Keep it until the request, asset directory or profile is published. */
export async function withStyleLock<T>(lib: Library, work: () => Promise<T>): Promise<T> {
  const lockPath = join(stylesDir(lib), '.lock')
  await checkWritePath(lib, lockPath)
  await mkdir(stylesDir(lib), { recursive: true })
  return withStageLock(lockPath, async () => {
    await recoverStyleVersion(lib)
    return work()
  })
}

async function readStyleFile(path: string, id: string, version?: number): Promise<LibraryStyle | null> {
  const raw = await optionalJson(path)
  if (raw === undefined) return null
  const style = parseLibraryStyle(raw)
  if (style.styleId !== id || (version !== undefined && style.version !== version)) {
    throw new Error('파일 이름과 저장한 화풍 판이 다릅니다.')
  }
  return style
}

export async function readStyle(lib: Library, id: string, version?: number): Promise<LibraryStyle> {
  const current = await readStyleFile(currentPath(lib, id), id)
  if (!current) throw new Error('화풍을 찾을 수 없습니다.')
  if (version === undefined) return current
  const selected = asInt(version, '화풍 판 번호', 1)
  const archived = selected <= current.version ? await readStyleFile(archivePath(lib, { styleId: id, version: selected }), id, selected) : null
  if (!archived) throw new Error('고른 화풍 판을 찾을 수 없습니다.')
  return archived
}

export async function readDraft(lib: Library, draftId: string): Promise<StyleDraft> {
  const raw = await optionalJson(draftPath(lib, draftId))
  if (raw === undefined) throw new Error('화풍 초안을 찾을 수 없습니다.')
  const draft = asRecord(raw, '화풍 초안')
  if (draft.schemaVersion !== 1 || draft.draftId !== draftId) throw new Error('화풍 초안을 읽을 수 없습니다.')
  return {
    schemaVersion: 1, draftId, revision: draft.revision === undefined ? 0 : asInt(draft.revision, '초안 저장 번호', 0),
    updatedAt: asString(draft.updatedAt, '초안 저장 시각'),
    fields: draft.fields === null ? null : parseStyleFields(draft.fields, { allowEmptyName: true }),
    representativeImages: parseStyleImages(draft.representativeImages),
    ...(draft.inferred === undefined ? {} : { inferred: parseStyleEdit(draft.inferred, { allowEmptyName: true }) })
  }
}

async function requireTarget(lib: Library, input: StyleTarget): Promise<void> {
  const target = parseStyleTarget(input)
  if ('draftId' in target) await readDraft(lib, target.draftId)
  else await readStyle(lib, target.styleId)
}

/** An attachment must resolve to its content-addressed file inside this library. */
export async function styleBlobPath(lib: Library, blobs: BlobStore, input: StyleImageRef, scope?: string): Promise<string> {
  return checkedBlobPath(lib, blobs.path(parseStyleImage(input)), scope)
}

async function checkedBlobPath(lib: Library, path: string, scope?: string): Promise<string> {
  const rel = relative(lib.root, path)
  if (rel === '..' || rel.startsWith(`..${sep}`)) throw new Error('그림 경로를 읽을 수 없습니다.')
  const root = await realpath(lib.root)
  const actual = await realpath(path)
  const boundary = scope && resolve(root, relative(lib.root, scope))
  if (!(boundary ? await insideStyle(boundary, actual) : await sameSpellingOnDisk(resolve(root, rel), actual))) {
    throw new Error('그림 경로를 읽을 수 없습니다.')
  }
  return actual
}

export function styleImagePath(lib: Library, target: StyleTarget, image: StyleImageRef): Promise<string> {
  return styleBlobPath(lib, imageStore(lib, target), image, targetDir(lib, target))
}

export async function readStyleImage(lib: Library, target: StyleTarget, image: StyleImageRef): Promise<Buffer> {
  await styleImagePath(lib, target, image)
  return imageStore(lib, target).get(parseStyleImage(image))
}

export async function putStyleImages(
  lib: Library, target: StyleTarget, images: { bytes: Uint8Array; name: string }[]
): Promise<StyleImageRef[]> {
  const pictures = images.map(({ bytes, name }) => {
    let picture: ReturnType<typeof decodePng>
    try { picture = decodePng(bytes) } catch { throw new Error('그림이 아님') }
    return { width: picture.width, height: picture.height, bytes, name: asString(name, '그림 이름') }
  })
  return withStyleLock(lib, async () => {
    await requireTarget(lib, target)
    const saved: StyleImageRef[] = []
    for (const { bytes, ...picture } of pictures) {
      const { hash } = await putStyleImage(lib, target, bytes)
      saved.push({ hash, ext: 'png', ...picture })
    }
    return saved
  })
}

async function checkImages(lib: Library, target: StyleTarget, images: StyleImageRef[]): Promise<void> {
  await Promise.all(images.map((image) => styleImagePath(lib, target, image)))
}

async function putStyleImage(lib: Library, target: StyleTarget, bytes: Uint8Array) {
  const store = imageStore(lib, target)
  const scope = targetDir(lib, target)
  await checkWritePath(lib, join(store.dir, '.lock'), scope)
  await checkWritePath(lib, store.path({ hash: sha256(bytes), ext: 'png' }), scope)
  return store.put(bytes, 'png')
}

async function copyImages(lib: Library, from: StyleTarget, to: StyleTarget, images: StyleImageRef[]): Promise<void> {
  const seen = new Set<string>()
  for (const image of images) {
    if (seen.has(image.hash)) continue
    const bytes = await readStyleImage(lib, from, image)
    await putStyleImage(lib, to, bytes)
    seen.add(image.hash)
  }
}

export async function createStyleDraft(lib: Library): Promise<StyleDraft> {
  return withStyleLock(lib, async () => {
    const draft: StyleDraft = {
      schemaVersion: 1, draftId: randomUUID(), revision: 0, updatedAt: new Date().toISOString(), fields: null, representativeImages: []
    }
    await writeTargetJson(lib, draft, draftPath(lib, draft.draftId), draft)
    return draft
  })
}

export async function listStyleDrafts(lib: Library): Promise<StyleDraft[]> {
  return withStyleLock(lib, async () => {
    const dirs = (await entries(draftRoot(lib))).filter((entry) => entry.isDirectory())
    const drafts = await Promise.all(dirs.map(async ({ name }) => {
      const draft = await readDraft(lib, name)
      return await pathExists(currentPath(lib, name)) ? { ...draft, publicationConflict: true as const } : draft
    }))
    return drafts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  })
}

export async function saveStyleDraft(lib: Library, input: StyleDraft): Promise<StyleDraft> {
  return withStyleLock(lib, async () => {
    const current = await readDraft(lib, input.draftId)
    // A save that started from an older draft would drop the changes saved since then.
    if (input.revision !== current.revision) throw new Error('화풍 초안이 바뀌었습니다. 초안을 다시 읽어 주세요.')
    const draft: StyleDraft = {
      ...current, revision: current.revision + 1, updatedAt: new Date().toISOString(),
      fields: input.fields === null ? null : parseStyleFields(input.fields, { allowEmptyName: true }),
      representativeImages: parseStyleImages(input.representativeImages),
      ...(input.inferred === undefined ? {} : { inferred: parseStyleEdit(input.inferred, { allowEmptyName: true }) })
    }
    await checkImages(lib, draft, draft.representativeImages)
    await writeTargetJson(lib, draft, draftPath(lib, draft.draftId), draft)
    return draft
  })
}

async function removeDraftFolder(lib: Library, draftId: string): Promise<void> {
  const dir = targetDir(lib, { draftId })
  await checkWritePath(lib, dir)
  await rm(dir, { recursive: true, force: true })
}

export async function discardStyleDraft(lib: Library, draftId: string): Promise<void> {
  await withStyleLock(lib, () => removeDraftFolder(lib, draftId))
}

interface PendingStyleVersion {
  style: LibraryStyle
  previous: LibraryStyle | null
  draft?: { draftId: string; hash: string }
}

async function draftFolderHash(dir: string): Promise<string> {
  const names = (await readdir(dir)).sort()
  const contents = await Promise.all(names.map(async (name) => {
    const path = join(dir, name)
    const info = await lstat(path)
    if (info.isSymbolicLink()) return [name, 'link', await readlink(path)]
    if (info.isDirectory()) return [name, 'directory', await draftFolderHash(path)]
    if (info.isFile()) return [name, 'file', sha256(await readFile(path))]
    throw new Error('화풍 초안 폴더에서 읽을 수 없는 항목을 찾았습니다. 초안 폴더를 확인해 주세요.')
  }))
  return sha256(canonicalJson(contents))
}

const pendingVersionPath = (lib: Library): string => join(stylesDir(lib), '.pending-edits', 'style.json')
const stagedArchivePath = (archive: string, token: string): string => `${archive}.pending-${token}`

async function finishPublishedDraft(lib: Library, draftId: string, hash: string): Promise<void> {
  const dir = targetDir(lib, { draftId })
  const parked = join(stylesDir(lib), '.pending-edits', `draft-${draftId}`)
  await checkWritePath(lib, dir)
  await checkWritePath(lib, parked)
  if (!await pathExists(parked) && await pathExists(dir)) {
    // An older app may have saved more work after this app was interrupted.
    if (await draftFolderHash(dir) !== hash) return
    await rename(dir, parked)
  }
  await rm(parked, { recursive: true, force: true })
}

function versionConflict(): Error {
  return new Error('보관판과 현재 화풍 판의 기록이 맞지 않습니다. 남은 초안과 보관판을 확인한 뒤 다시 시도해 주세요.')
}

const unreadableJournalPrefix = 'unreadable-style-'

async function readPendingVersion(lib: Library, path: string) {
  await checkWritePath(lib, path)
  const raw = asRecord(await readJson(path), '저장 중인 화풍 판')
  if (raw.schemaVersion !== 1) throw versionConflict()
  const style = parseLibraryStyle(raw.style)
  const previous = raw.previous === null ? null : parseLibraryStyle(raw.previous)
  const rawDraft = raw.draft === undefined ? undefined : asRecord(raw.draft, '저장 중인 화풍 초안')
  const draft = rawDraft && { draftId: parseStyleUuid(rawDraft.draftId), hash: asString(rawDraft.hash, '초안 내용 해시') }
  if (style.version !== (previous?.version ?? 0) + 1 || (previous && previous.styleId !== style.styleId) ||
      (draft && (draft.draftId !== style.styleId || previous))) throw versionConflict()
  const archiveToken = parseStyleUuid(raw.archiveToken)
  const exclusive = raw.exclusiveArchive === undefined ? undefined : asRecord(raw.exclusiveArchive, '저장 중인 보관판')
  const exclusiveArchive = exclusive && {
    dev: asString(exclusive.dev, '보관판 장치 번호'), ino: asString(exclusive.ino, '보관판 파일 번호')
  }
  if (exclusiveArchive && ![exclusiveArchive.dev, exclusiveArchive.ino].every((part) => /^[0-9]+$/.test(part))) throw versionConflict()
  return { style, previous, draft, archiveToken, exclusiveArchive, rawStyle: raw.style }
}

async function recoverStyleVersion(lib: Library): Promise<void> {
  const pendingPath = pendingVersionPath(lib)
  const dir = dirname(pendingPath)
  await checkWritePath(lib, dir)
  if (!await pathExists(pendingPath)) return
  const record = await readPendingVersion(lib, pendingPath).catch(async () => {
    // The files named by a damaged or legacy journal cannot be safely recovered.
    await rename(pendingPath, join(dir, `${unreadableJournalPrefix}${randomUUID()}.json`))
    return null
  })
  if (!record) return
  const { style, previous, draft, archiveToken, exclusiveArchive, rawStyle } = record
  const currentFile = currentPath(lib, style.styleId)
  const archiveFile = archivePath(lib, style)
  const staged = stagedArchivePath(archiveFile, archiveToken)
  await checkWritePath(lib, staged, targetDir(lib, style))
  await checkCurrentWrite(lib, style.styleId)
  await checkWritePath(lib, archiveFile, targetDir(lib, style))
  const current = await readStyleFile(currentFile, style.styleId)
  const matches = (a: LibraryStyle | null, b: LibraryStyle | null): boolean => canonicalJson(a) === canonicalJson(b)
  const committed = matches(current, style)
  const ownsLinkedArchive = !committed && await sameFile(staged, archiveFile)
  if (committed || ownsLinkedArchive) {
    if (!await pathExists(archiveFile) || canonicalJson(await readJson(archiveFile)) !== canonicalJson(rawStyle)) throw versionConflict()
  }
  if (committed) {
    if (draft) await finishPublishedDraft(lib, draft.draftId, draft.hash)
  } else {
    if (!matches(current, previous)) throw versionConflict()
    if (ownsLinkedArchive || (exclusiveArchive && await matchesArchiveIdentity(archiveFile, exclusiveArchive))) await rm(archiveFile)
  }
  await rm(staged, { force: true })
  await rm(pendingPath)
}

async function checkNewArchive(lib: Library, style: LibraryStyle): Promise<void> {
  const archive = archivePath(lib, style)
  await checkWritePath(lib, archive, targetDir(lib, style))
  if (await pathExists(archive)) throw versionConflict()
}

function archiveIdentity(info: { dev: bigint; ino: bigint }) {
  return { dev: String(info.dev), ino: String(info.ino) }
}

async function matchesArchiveIdentity(path: string, expected: ReturnType<typeof archiveIdentity>): Promise<boolean> {
  const info = await lstat(path, { bigint: true }).catch((error: unknown) => {
    if (missing(error)) return null
    throw error
  })
  if (!info?.isFile()) return false
  const actual = archiveIdentity(info)
  return actual.dev === expected.dev && actual.ino === expected.ino
}

function archiveWriteError(error: unknown): never {
  if (error instanceof Error && 'code' in error && error.code === 'EEXIST') throw versionConflict()
  throw error
}

async function createArchive(staged: string, archive: string, recordOwner: (owner: ReturnType<typeof archiveIdentity>) => Promise<void>) {
  try {
    await link(staged, archive)
    return
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && ['EPERM', 'ENOTSUP', 'EXDEV'].includes(String(error.code)))) {
      archiveWriteError(error)
    }
  }
  const handle = await open(archive, 'wx').catch(archiveWriteError)
  try {
    await recordOwner(archiveIdentity(await handle.stat({ bigint: true })))
    await handle.writeFile(await readFile(staged))
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function writeStyleVersion(
  lib: Library, pending: PendingStyleVersion, hooks?: WriteHooks
): Promise<LibraryStyle> {
  const { style, draft } = pending
  const current = currentPath(lib, style.styleId)
  await checkCurrentWrite(lib, style.styleId)
  await checkNewArchive(lib, style)
  const archive = archivePath(lib, style)
  const archiveToken = randomUUID()
  const staged = stagedArchivePath(archive, archiveToken)
  const journal = { schemaVersion: 1, ...pending, archiveToken }
  await writeJsonAtomic(pendingVersionPath(lib), journal)
  try {
    await writeTargetJson(lib, style, staged, style)
    await hooks?.beforeRename?.(archive)
    await createArchive(staged, archive, (exclusiveArchive) =>
      writeJsonAtomic(pendingVersionPath(lib), { ...journal, exclusiveArchive }))
    await writeJsonAtomic(current, style, hooks)
    if (draft) await finishPublishedDraft(lib, draft.draftId, draft.hash)
    await rm(staged)
    await rm(pendingVersionPath(lib))
  } catch (error) {
    await recoverStyleVersion(lib)
    throw error
  }
  return style
}

function firstVersion(styleId: string, edit: StyleEdit): LibraryStyle {
  return { schemaVersion: 1, styleId, version: 1, ...edit, updatedAt: new Date().toISOString() }
}

export async function publishStyleDraft(lib: Library, draftId: string, input: StyleEdit, expectedRevision: number, hooks?: WriteHooks): Promise<LibraryStyle> {
  return withStyleLock(lib, async () => {
    const target = { draftId: parseStyleUuid(draftId) }
    const styleId = draftId
    // The current file is the commit point. Retrying after a cleanup interruption returns the same first version.
    const published = await readStyleFile(currentPath(lib, styleId), styleId)
    if (published) {
      if (await pathExists(targetDir(lib, target))) {
        throw new Error('이 초안과 같은 화풍의 1판이 이미 저장되어 있습니다. 화풍 목록에서 저장된 판과 남은 초안을 확인해 주세요.')
      }
      return readStyle(lib, styleId, 1)
    }
    await checkWritePath(lib, targetDir(lib, target))
    const draft = await readDraft(lib, draftId)
    if (draft.revision !== expectedRevision) {
      throw new Error('화풍 초안이 바뀌었습니다. 목록에서 최신 초안을 다시 열어 저장해 주세요.')
    }
    const hash = await draftFolderHash(targetDir(lib, target))
    const style = firstVersion(styleId, parseStyleEdit(input))
    await checkCurrentWrite(lib, styleId)
    await checkNewArchive(lib, style)
    await checkWritePath(lib, testsPath(lib, style), targetDir(lib, style))
    const history = await readHistory(lib, target, true)
    await copyImages(lib, target, style, [...style.representativeImages, ...history.records.flatMap(testImages)])
    await writeTargetJson(lib, style, testsPath(lib, style), history, hooks)
    return writeStyleVersion(lib, { style, previous: null, draft: { draftId, hash } }, hooks)
  })
}

export async function duplicateStyle(lib: Library, input: StyleRef, name: string): Promise<LibraryStyle> {
  return withStyleLock(lib, async () => {
    const ref = parseStyleRef(input)
    const source = await readStyle(lib, ref.styleId, ref.version)
    const style = firstVersion(randomUUID(), { ...parseStyleEdit(source), name: styleName(name) })
    await copyImages(lib, ref, style, style.representativeImages)
    return writeStyleVersion(lib, { style, previous: null })
  })
}

export async function saveStyle(lib: Library, styleId: string, expectedVersion: number, input: StyleEdit, hooks?: WriteHooks): Promise<LibraryStyle> {
  const edit = parseStyleEdit(input)
  return withStyleLock(lib, async () => {
    const current = await readStyle(lib, styleId)
    if (current.version !== expectedVersion) throw new Error('저장된 화풍 판이 바뀌었습니다. 최신 판을 열어 다시 저장해 주세요.')
    if (canonicalJson(parseStyleEdit(current)) === canonicalJson(edit)) return current
    await checkImages(lib, { styleId }, edit.representativeImages)
    const style = { ...current, ...edit, version: current.version + 1, updatedAt: new Date().toISOString() }
    return writeStyleVersion(lib, { style, previous: current }, hooks)
  })
}

interface StyleHistory {
  schemaVersion: 1
  nextNumber: number
  records: StyleTestResult[]
}

function parseTest(value: unknown, preserveDrawing = false): StyleTestResult {
  const raw = asRecord(value, '시험 그림 기록')
  const fit = asRecord(raw.quickFit, '빠른 변환')
  if (fit.state !== 'ready' && fit.state !== 'failed') throw new Error('빠른 변환 상태를 읽을 수 없습니다.')
  const subject = asString(raw.subject, '그릴 대상').trim()
  if (!subject) throw new Error('그릴 대상을 적어 주세요.')
  const converted = fit.state === 'ready' ? parseStyleImage(fit.image) : null
  if (converted && (converted.width !== 64 || converted.height !== 64)) throw new Error('빠른 변환 그림은 64×64여야 합니다.')
  const rawEdit = asRecord(raw.edit, '화풍 값')
  const edit = parseStyleEdit(rawEdit)
  return {
    testId: parseStyleUuid(raw.testId), number: asInt(raw.number, '시험 번호', 1),
    createdAt: asString(raw.createdAt, '시험 시각'), subject,
    edit: { ...edit, ...(preserveDrawing && rawEdit.drawing !== undefined ? { drawing: rawEdit.drawing } : {}) },
    version: raw.version === null ? null : asInt(raw.version, '시험의 화풍 판 번호', 1),
    image: parseStyleImage(raw.image),
    ...(typeof raw.generationNotice === 'string' && { generationNotice: raw.generationNotice }),
    quickFit: converted ? { state: 'ready', image: converted } : { state: 'failed', error: asString(fit.error, '빠른 변환 오류') }
  }
}

function testImages(test: StyleTestResult): StyleImageRef[] {
  return [...test.edit.representativeImages, test.image, ...(test.quickFit.state === 'ready' ? [test.quickFit.image] : [])]
}

// Keep retired fields in existing records when writing a history file back to disk.
async function readHistory(lib: Library, target: StyleTarget, preserveDrawing = false): Promise<StyleHistory> {
  const raw = await optionalJson(testsPath(lib, target))
  if (raw === undefined) return { schemaVersion: 1, nextNumber: 1, records: [] }
  const history = asRecord(raw, '시험 그림 기록')
  if (history.schemaVersion !== 1) throw new Error('시험 그림 기록의 저장 형식 판을 읽을 수 없습니다.')
  const records = asArray(history.records, '시험 그림 기록').map((record) => parseTest(record, preserveDrawing))
  return { schemaVersion: 1, nextNumber: asInt(history.nextNumber, '다음 시험 번호', 1), records }
}

export async function listStyleTests(lib: Library, target: StyleTarget): Promise<StyleTestResult[]> {
  await requireTarget(lib, target)
  return (await readHistory(lib, target)).records
}

export async function recordStyleTest(
  lib: Library, target: StyleTarget, input: Omit<StyleTestResult, 'testId' | 'number' | 'createdAt'>
): Promise<StyleTestResult> {
  return withStyleLock(lib, async () => {
    await requireTarget(lib, target)
    const history = await readHistory(lib, target, true)
    const test = parseTest({ ...input, testId: randomUUID(), number: history.nextNumber, createdAt: new Date().toISOString() })
    if (test.version !== null) {
      if (!('styleId' in target)) throw new Error('초안 시험에는 저장 판이 없습니다.')
      const saved = await readStyle(lib, target.styleId, test.version)
      if (canonicalJson(parseStyleEdit(saved)) !== canonicalJson(test.edit)) throw new Error('시험 값이 고른 화풍 판과 다릅니다.')
    }
    await checkImages(lib, target, testImages(test))
    history.nextNumber++
    history.records = [...history.records, test].slice(-STYLE_TEST_LIMIT)
    await writeTargetJson(lib, target, testsPath(lib, target), history)
    return test
  })
}

export async function removeStyleTest(lib: Library, target: StyleTarget, testId: string): Promise<void> {
  await withStyleLock(lib, async () => {
    await requireTarget(lib, target)
    const id = parseStyleUuid(testId)
    const history = await readHistory(lib, target, true)
    history.records = history.records.filter((test) => test.testId !== id)
    await writeTargetJson(lib, target, testsPath(lib, target), history)
  })
}

/** All current and pinned asset requests count, even if their exact library version has gone missing. */
async function readStyleUses(lib: Library): Promise<Map<string, StyleUsage>> {
  const uses = new Map<string, StyleUsage>()
  const use = (styleId: string): StyleUsage => {
    const found = uses.get(styleId) ?? { assets: [], profiles: [] }
    uses.set(styleId, found)
    return found
  }
  const profiles = await checkUsageSource('게임 프로필 폴더', () => referenceEntries(libraryPaths.profiles(lib.root)))
  for (const id of jsonNames(profiles, true)) {
    const { gameId, name, folderName, styleRef } = await checkUsageSource(`게임 프로필 ${id}`, async () => {
      const profile = await readProfile(lib, id)
      if (profile.gameId !== id) throw new Error('파일 이름과 게임 ID가 다릅니다.')
      return profile
    })
    if (styleRef) use(styleRef.styleId).profiles.push({ gameId, name, folderName, version: styleRef.version })
  }
  const pendingDir = join(stylesDir(lib), 'game-defaults')
  const pendingEntries = await checkUsageSource('반영 전 게임 화풍 폴더', () => referenceEntries(pendingDir))
  for (const id of jsonNames(pendingEntries, true)) {
    const { pending, ref } = await checkUsageSource(`반영 전 게임 화풍 ${id}`, async () => {
      const pending = asRecord(await readJson(join(pendingDir, `${id}.json`)), '반영 전 게임 화풍')
      if (pending.schemaVersion !== 1 || pending.gameId !== id) throw new Error('반영 전 게임 화풍을 읽을 수 없습니다.')
      return { pending, ref: parseStyleRef(pending.styleRef) }
    })
    const { profiles } = use(ref.styleId)
    if (profiles.some((entry) => entry.gameId === id && entry.version === ref.version)) continue
    profiles.push({
      gameId: id, version: ref.version, pending: true,
      ...(typeof pending.name === 'string' ? { name: pending.name } : {}),
      ...(typeof pending.folderName === 'string' ? { folderName: pending.folderName } : {})
    })
  }
  const assetEntries = await checkUsageSource('에셋 폴더', () => referenceEntries(libraryPaths.assets(lib.root)))
  const assetIds = assetEntries
    .filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
    .map((entry) => entry.name).sort()
  for (const assetId of assetIds) {
    const dir = libraryPaths.asset(lib.root, assetId)
    const source = await checkUsageSource(`에셋 ${assetId}`, async () => {
      if (!(await stat(dir)).isDirectory()) throw new Error('에셋 폴더가 아닙니다.')
      const refs = await readAssetStyleRefs(dir)
      if (refs.length === 0) return null
      const meta = asRecord(await readJson(join(dir, 'meta.json')), '에셋 정보')
      const name = asString(meta.name, '에셋 이름')
      const profile = meta.profile === null || meta.profile === undefined ? null : asRecord(meta.profile, '게임 프로필')
      return { refs, name, profile }
    })
    if (!source) continue
    const { refs, name, profile } = source
    for (const { styleId, version } of refs) {
      const { assets } = use(styleId)
      const found = assets.find((entry) => entry.assetId === assetId)
      if (found) {
        if (!found.versions.includes(version)) found.versions.push(version)
      } else {
        assets.push({ assetId, name, versions: [version], ...(typeof profile?.gameId === 'string' ? { gameId: profile.gameId } : {}) })
      }
    }
  }
  for (const { assets } of uses.values()) for (const asset of assets) asset.versions.sort((a, b) => a - b)
  return uses
}

const snapshotFolder = (dir: string): string => join(dir, 'style-snapshots')
const requests = ['character-request.json', 'kind-request.json'] as const

async function checkUsageSource<T>(source: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (cause) {
    throw new Error(`${source}의 화풍 사용처를 읽을 수 없습니다. 파일이나 저장소 연결을 확인한 뒤 다시 시도해 주세요.`, { cause })
  }
}

async function referenceEntries(dir: string) {
  return await pathExists(dir) ? readdir(dir, { withFileTypes: true }) : []
}

async function readAssetStyleRefs(dir: string): Promise<StyleRef[]> {
  const refs: StyleRef[] = []
  for (const name of requests) {
    const path = join(dir, name)
    if (!await pathExists(path)) continue
    const raw = await readJson(path)
    const { styleRef } = asRecord(raw, '에셋 요청')
    if (styleRef !== undefined && styleRef !== null) refs.push(parseStyleRef(styleRef))
  }
  const snapshots = snapshotFolder(dir)
  for (const id of jsonNames(await referenceEntries(snapshots))) {
    const path = join(snapshots, `${parseStyleUuid(id)}.json`)
    const snapshot = asRecord(await readJson(path), '에셋 화풍 사본')
    if (snapshot.schemaVersion !== 1 || snapshot.snapshotId !== id) throw new Error('에셋 화풍 사본을 읽을 수 없습니다.')
    refs.push(parseStyleRef(snapshot))
  }
  await stat(dir)
  return refs
}

export async function styleUsage(lib: Library, id: string): Promise<StyleUsage> {
  parseStyleId(id)
  return (await readStyleUses(lib)).get(id) ?? { assets: [], profiles: [] }
}

async function styleRecoveryNotice(lib: Library): Promise<string | undefined> {
  const pendingPath = pendingVersionPath(lib)
  const dir = dirname(pendingPath)
  try {
    await checkWritePath(lib, dir)
    const files = await entries(dir)
    const unreadable = ({ name }: { name: string }) => name.startsWith(unreadableJournalPrefix)
    if (files.some(unreadable)) throw versionConflict()
    if (!files.some(({ name }) => name === basename(pendingPath))) return
    await readPendingVersion(lib, pendingPath).catch(async (error: unknown) => {
      // Draft recovery may have renamed the journal since readdir. A normal save just removes it.
      if (!missing(error)) throw error
      if ((await entries(dir)).some(unreadable)) throw versionConflict()
    })
  } catch (error) {
    if (missing(error)) return undefined
    return '화풍 복구 기록 충돌 · 읽을 수 없는 기록을 보존했습니다. 라이브러리의 styles/.pending-edits 폴더를 확인해 주세요.'
  }
}

export async function listStyles(lib: Library): Promise<{ styles: StyleListItem[]; unreadable: string[]; usageError?: string; recoveryError?: string }> {
  const ids = jsonNames(await entries(stylesDir(lib)))
  const readable = await Promise.allSettled(ids.map(async (id) => {
    const style = await readStyle(lib, id)
    return { ...style, latestTest: (await readHistory(lib, style)).records.at(-1) ?? null }
  }))
  const found = readable.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])
  let usageError: string | undefined
  const uses = found.length ? await readStyleUses(lib).catch((error: unknown) => {
    usageError = error instanceof Error ? error.message : String(error)
    return new Map<string, StyleUsage>()
  }) : new Map<string, StyleUsage>()
  const styles = found.map((style) => ({ ...style, ...(uses.get(style.styleId) ?? { assets: [], profiles: [] }) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'))
  const recoveryError = await styleRecoveryNotice(lib)
  return { styles, unreadable: ids.filter((_id, i) => readable[i].status === 'rejected'),
    ...(usageError && { usageError }), ...(recoveryError && { recoveryError }) }
}

export async function removeStyle(lib: Library, id: string): Promise<StyleDeleteResult> {
  return withStyleLock(lib, async () => {
    await readStyle(lib, id)
    const usage = await styleUsage(lib, id)
    if (usage.assets.length || usage.profiles.length) return { deleted: false, ...usage }
    const hidden = join(stylesDir(lib), `.removed-${randomUUID()}`)
    const current = currentPath(lib, id)
    const dir = targetDir(lib, { styleId: id })
    await checkCurrentWrite(lib, id)
    await checkWritePath(lib, dir)
    await rename(current, hidden)
    await rm(dir, { recursive: true, force: true })
    await rm(hidden, { force: true })
    return { deleted: true }
  })
}

const snapshotPath = (asset: AssetHandle, id: string): string =>
  join(snapshotFolder(asset.dir), `${parseStyleUuid(id)}.json`)

/** Call under withStyleLock; publish the request or staged asset before releasing the lock. */
export async function pinAssetStyle(asset: AssetHandle, input: StyleRef): Promise<AssetStyleSelection> {
  const styleRef = parseStyleRef(input)
  const style = await readStyle(asset.lib, styleRef.styleId, styleRef.version)
  for (const image of style.representativeImages) {
    await asset.blobs.put(await readStyleImage(asset.lib, styleRef, image), 'png')
  }
  const snapshotId = randomUUID()
  await writeJsonAtomic(snapshotPath(asset, snapshotId), { ...style, snapshotId } satisfies AssetStyleSnapshot)
  return { styleRef, styleSnapshotId: snapshotId }
}

/** Roll back a new pin if the request failed to publish. Call while still holding the style lock. */
export async function discardUnpublishedAssetStyle(asset: AssetHandle, snapshotId: string): Promise<void> {
  const path = snapshotPath(asset, snapshotId)
  for (const number of configurationNumbers(asset.meta)) {
    for (const name of requests) {
      const raw = await optionalJson(join(configurationRoot(asset, number), name))
      if (raw !== undefined && asRecord(raw, '에셋 요청').styleSnapshotId === snapshotId) return
    }
  }
  await rm(path, { force: true })
}

async function readSnapshot(asset: AssetHandle, snapshotId: string): Promise<AssetStyleSnapshot> {
  const raw = asRecord(await readJson(snapshotPath(asset, snapshotId)), '에셋 화풍 사본')
  if (raw.snapshotId !== snapshotId) throw new Error('에셋 화풍 사본을 읽을 수 없습니다.')
  return { ...parseLibraryStyle(raw), snapshotId }
}

export async function readAssetStyleSnapshot(asset: AssetHandle, snapshotId?: string): Promise<AssetStyleSnapshot | null> {
  if (snapshotId !== undefined) return readSnapshot(asset, snapshotId)
  for (const name of requests) {
    const raw = await optionalJson(join(configurationRoot(asset), name))
    if (raw === undefined) continue
    const request = asRecord(raw, '에셋 요청')
    if (request.styleRef === undefined || request.styleRef === null) continue
    const ref = parseStyleRef(request.styleRef)
    const snapshot = await readSnapshot(asset, parseStyleUuid(request.styleSnapshotId))
    if (snapshot.styleId !== ref.styleId || snapshot.version !== ref.version) {
      throw new Error('에셋 요청과 화풍 사본의 판이 다릅니다.')
    }
    return snapshot
  }
  return null
}

export async function assetStyleImagePath(asset: AssetHandle, snapshotId: string, hash: string): Promise<string> {
  const snapshot = await readSnapshot(asset, snapshotId)
  const image = snapshot.representativeImages.find((entry) => entry.hash === hash)
  if (!image) throw new Error('이 화풍 사본에서 그림을 찾을 수 없습니다.')
  return styleBlobPath(asset.lib, asset.blobs, image)
}

export async function readAssetStyleImage(asset: AssetHandle, snapshotId: string, hash: string): Promise<Buffer> {
  await assetStyleImagePath(asset, snapshotId, hash)
  return asset.blobs.get({ hash, ext: 'png' })
}
