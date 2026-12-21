import { randomUUID } from 'node:crypto'
import { mkdir, readdir, realpath, rename, rm } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import {
  STYLE_TEST_LIMIT, type AssetStyleSelection, type AssetStyleSnapshot, type LibraryStyle, type StyleDeleteResult, type StyleDraft, type StyleEdit,
  type StyleImageRef, type StyleListItem, type StyleRef, type StyleTarget, type StyleTestResult, type StyleUsage
} from '../shared/styles'
import type { AssetHandle } from './asset'
import { BlobStore } from './blobs'
import { readJson, writeJsonAtomic, type WriteHooks } from './fsx'
import { canonicalJson } from './hash'
import { asArray, asInt, asRecord, asString } from './json'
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

function jsonNames(items: Awaited<ReturnType<typeof entries>>): string[] {
  return items.filter(({ name }) => !name.startsWith('.') && name.endsWith('.json'))
    .map(({ name }) => name.slice(0, -5)).sort()
}

/** This lock is shared with game-workbench. Keep it until the request, asset directory or profile is published. */
export async function withStyleLock<T>(lib: Library, work: () => Promise<T>): Promise<T> {
  await mkdir(stylesDir(lib), { recursive: true })
  return withStageLock(join(stylesDir(lib), '.lock'), work)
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
export async function styleBlobPath(lib: Library, blobs: BlobStore, input: StyleImageRef): Promise<string> {
  const image = parseStyleImage(input)
  const path = blobs.path(image)
  const rel = relative(lib.root, path)
  if (rel === '..' || rel.startsWith(`..${sep}`)) throw new Error('그림 경로를 읽을 수 없습니다.')
  const root = await realpath(lib.root)
  const actual = await realpath(path)
  if (actual !== resolve(root, rel)) throw new Error('그림 경로를 읽을 수 없습니다.')
  return actual
}

export function styleImagePath(lib: Library, target: StyleTarget, image: StyleImageRef): Promise<string> {
  return styleBlobPath(lib, imageStore(lib, target), image)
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
      const { hash } = await imageStore(lib, target).put(bytes, 'png')
      saved.push({ hash, ext: 'png', ...picture })
    }
    return saved
  })
}

async function checkImages(lib: Library, target: StyleTarget, images: StyleImageRef[]): Promise<void> {
  await Promise.all(images.map((image) => styleImagePath(lib, target, image)))
}

async function copyImages(lib: Library, from: StyleTarget, to: StyleTarget, images: StyleImageRef[]): Promise<void> {
  const seen = new Set<string>()
  for (const image of images) {
    if (seen.has(image.hash)) continue
    const bytes = await readStyleImage(lib, from, image)
    await imageStore(lib, to).put(bytes, 'png')
    seen.add(image.hash)
  }
}

export async function createStyleDraft(lib: Library): Promise<StyleDraft> {
  return withStyleLock(lib, async () => {
    const draft: StyleDraft = {
      schemaVersion: 1, draftId: randomUUID(), revision: 0, updatedAt: new Date().toISOString(), fields: null, representativeImages: []
    }
    await writeJsonAtomic(draftPath(lib, draft.draftId), draft)
    return draft
  })
}

export async function listStyleDrafts(lib: Library): Promise<StyleDraft[]> {
  const dirs = (await entries(draftRoot(lib))).filter((entry) => entry.isDirectory())
  const drafts = await Promise.all(dirs.map(({ name }) => readDraft(lib, name)))
  return drafts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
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
    await writeJsonAtomic(draftPath(lib, draft.draftId), draft)
    return draft
  })
}

export async function discardStyleDraft(lib: Library, draftId: string): Promise<void> {
  await withStyleLock(lib, () => rm(targetDir(lib, { draftId }), { recursive: true, force: true }))
}

async function writeStyleVersion(lib: Library, style: LibraryStyle, hooks?: WriteHooks): Promise<LibraryStyle> {
  await writeJsonAtomic(archivePath(lib, style), style, hooks)
  await writeJsonAtomic(currentPath(lib, style.styleId), style, hooks)
  return style
}

function firstVersion(styleId: string, edit: StyleEdit): LibraryStyle {
  return { schemaVersion: 1, styleId, version: 1, ...edit, updatedAt: new Date().toISOString() }
}

export async function publishStyleDraft(lib: Library, draftId: string, input: StyleEdit, hooks?: WriteHooks): Promise<LibraryStyle> {
  return withStyleLock(lib, async () => {
    const target = { draftId: parseStyleUuid(draftId) }
    const styleId = draftId
    // The current file is the commit point. Retrying after a cleanup interruption returns the same first version.
    const published = await readStyleFile(currentPath(lib, styleId), styleId)
    if (published) {
      const first = await readStyle(lib, styleId, 1)
      await rm(targetDir(lib, target), { recursive: true, force: true })
      return first
    }
    await readDraft(lib, draftId)
    const style = firstVersion(styleId, parseStyleEdit(input))
    const history = await readHistory(lib, target, true)
    await copyImages(lib, target, style, [...style.representativeImages, ...history.records.flatMap(testImages)])
    await writeJsonAtomic(testsPath(lib, style), history, hooks)
    await writeStyleVersion(lib, style, hooks)
    await rm(targetDir(lib, target), { recursive: true, force: true })
    return style
  })
}

export async function duplicateStyle(lib: Library, input: StyleRef, name: string): Promise<LibraryStyle> {
  return withStyleLock(lib, async () => {
    const ref = parseStyleRef(input)
    const source = await readStyle(lib, ref.styleId, ref.version)
    const style = firstVersion(randomUUID(), { ...parseStyleEdit(source), name: styleName(name) })
    await copyImages(lib, ref, style, style.representativeImages)
    return writeStyleVersion(lib, style)
  })
}

export async function saveStyle(lib: Library, styleId: string, expectedVersion: number, input: StyleEdit, hooks?: WriteHooks): Promise<LibraryStyle> {
  const edit = parseStyleEdit(input)
  return withStyleLock(lib, async () => {
    const current = await readStyle(lib, styleId)
    if (current.version !== expectedVersion) throw new Error('저장된 화풍 판이 바뀌었습니다. 최신 판을 열어 다시 저장해 주세요.')
    if (canonicalJson(parseStyleEdit(current)) === canonicalJson(edit)) return current
    await checkImages(lib, { styleId }, edit.representativeImages)
    return writeStyleVersion(lib, {
      ...current, ...edit, version: current.version + 1, updatedAt: new Date().toISOString()
    }, hooks)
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
    await writeJsonAtomic(testsPath(lib, target), history)
    return test
  })
}

export async function removeStyleTest(lib: Library, target: StyleTarget, testId: string): Promise<void> {
  await withStyleLock(lib, async () => {
    await requireTarget(lib, target)
    const id = parseStyleUuid(testId)
    const history = await readHistory(lib, target, true)
    history.records = history.records.filter((test) => test.testId !== id)
    await writeJsonAtomic(testsPath(lib, target), history)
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
  const profiles = await entries(libraryPaths.profiles(lib.root))
  for (const id of jsonNames(profiles)) {
    const { gameId, name, folderName, styleRef } = await readProfile(lib, id)
    if (styleRef) use(styleRef.styleId).profiles.push({ gameId, name, folderName, version: styleRef.version })
  }
  const pendingDir = join(stylesDir(lib), 'game-defaults')
  for (const id of jsonNames(await entries(pendingDir))) {
    const pending = asRecord(await readJson(join(pendingDir, `${id}.json`)), '반영 전 게임 화풍')
    if (pending.schemaVersion !== 1 || pending.gameId !== id) throw new Error('반영 전 게임 화풍을 읽을 수 없습니다.')
    const ref = parseStyleRef(pending.styleRef)
    const { profiles } = use(ref.styleId)
    if (profiles.some((entry) => entry.gameId === id && entry.version === ref.version)) continue
    profiles.push({
      gameId: id, version: ref.version, pending: true,
      ...(typeof pending.name === 'string' ? { name: pending.name } : {}),
      ...(typeof pending.folderName === 'string' ? { folderName: pending.folderName } : {})
    })
  }
  const assetIds = (await entries(libraryPaths.assets(lib.root)))
    .filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
    .map((entry) => entry.name).sort()
  for (const assetId of assetIds) {
    const dir = libraryPaths.asset(lib.root, assetId)
    const refs = await readAssetStyleRefs(dir)
    if (refs.length === 0) continue
    const meta = asRecord(await readJson(join(dir, 'meta.json')), '에셋 정보')
    const name = asString(meta.name, '에셋 이름')
    const profile = meta.profile === null || meta.profile === undefined ? null : asRecord(meta.profile, '게임 프로필')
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

async function readAssetStyleRefs(dir: string): Promise<StyleRef[]> {
  const refs: StyleRef[] = []
  for (const name of requests) {
    const raw = await optionalJson(join(dir, name))
    if (raw === undefined) continue
    const { styleRef } = asRecord(raw, '에셋 요청')
    if (styleRef !== undefined && styleRef !== null) refs.push(parseStyleRef(styleRef))
  }
  const snapshots = snapshotFolder(dir)
  for (const id of jsonNames(await entries(snapshots))) {
    const path = join(snapshots, `${parseStyleUuid(id)}.json`)
    const snapshot = asRecord(await readJson(path), '에셋 화풍 사본')
    if (snapshot.schemaVersion !== 1 || snapshot.snapshotId !== id) throw new Error('에셋 화풍 사본을 읽을 수 없습니다.')
    refs.push(parseStyleRef(snapshot))
  }
  return refs
}

export async function styleUsage(lib: Library, id: string): Promise<StyleUsage> {
  parseStyleId(id)
  return (await readStyleUses(lib)).get(id) ?? { assets: [], profiles: [] }
}

export async function listStyles(lib: Library): Promise<{ styles: StyleListItem[]; unreadable: string[] }> {
  const ids = jsonNames(await entries(stylesDir(lib)))
  const readable = await Promise.allSettled(ids.map(async (id) => {
    const style = await readStyle(lib, id)
    return { ...style, latestTest: (await readHistory(lib, style)).records.at(-1) ?? null }
  }))
  const found = readable.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])
  const uses = found.length ? await readStyleUses(lib) : new Map<string, StyleUsage>()
  const styles = found.map((style) => ({ ...style, ...(uses.get(style.styleId) ?? { assets: [], profiles: [] }) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'))
  return { styles, unreadable: ids.filter((_id, i) => readable[i].status === 'rejected') }
}

export async function removeStyle(lib: Library, id: string): Promise<StyleDeleteResult> {
  return withStyleLock(lib, async () => {
    await readStyle(lib, id)
    const usage = await styleUsage(lib, id)
    if (usage.assets.length || usage.profiles.length) return { deleted: false, ...usage }
    const hidden = join(stylesDir(lib), `.removed-${randomUUID()}`)
    await rename(currentPath(lib, id), hidden)
    await rm(targetDir(lib, { styleId: id }), { recursive: true, force: true })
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
  for (const name of requests) {
    const raw = await optionalJson(join(asset.dir, name))
    if (raw !== undefined && asRecord(raw, '에셋 요청').styleSnapshotId === snapshotId) return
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
    const raw = await optionalJson(join(asset.dir, name))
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
