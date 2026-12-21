import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { BlobStore } from '../../src/core/blobs'
import { createAsset } from '../../src/core/asset'
import { exists, writeJsonAtomic } from '../../src/core/fsx'
import { sha256 } from '../../src/core/hash'
import { createLibrary, libraryPaths, openLibrary, profileState, type Library } from '../../src/core/library'
import { blankImage, encodePng } from '../../src/core/png'
import { parseGameProfile } from '../../src/core/profile'
import {
  createStyleDraft, discardStyleDraft, discardUnpublishedAssetStyle, duplicateStyle, listStyleDrafts,
  listStyleTests, listStyles, parseStyleFields, pinAssetStyle, publishStyleDraft, putStyleImages, readAssetStyleImage,
  readAssetStyleSnapshot, readDraft, readStyle, readStyleImage, recordStyleTest, removeStyle, removeStyleTest,
  saveStyle, saveStyleDraft, styleImagePath, withStyleLock
} from '../../src/core/styles'
import { styleDraftSaver } from '../../src/renderer/common/styleDraftSaver'
import type { PendingGameStyle, StyleEdit, StyleRef } from '../../src/shared/styles'

const styleFs = vi.hoisted(() => ({
  linkError: '' as string,
  afterListing: new Map<string, () => Promise<void>>(),
  realpath: new Map<string, string>(),
  lstat: new Map<string, string>()
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    async readdir(path: string, options?: Parameters<typeof fs.readdir>[1]) {
      const files = options ? await fs.readdir(path, options) : await fs.readdir(path)
      const after = styleFs.afterListing.get(path)
      styleFs.afterListing.delete(path)
      await after?.()
      return files
    },
    async link(...args: Parameters<typeof fs.link>) {
      if (styleFs.linkError) throw Object.assign(new Error('link unavailable'), { code: styleFs.linkError })
      return fs.link(...args)
    },
    async realpath(path: string) { return styleFs.realpath.get(path) ?? fs.realpath(path) },
    lstat(path: string, options?: Parameters<typeof fs.lstat>[1]) {
      return fs.lstat(styleFs.lstat.get(path) ?? path, options)
    }
  }
})

const edit: StyleEdit = {
  name: '먹선', description: '  검은 선과 적은 명암.\n',
  pixelization: { outline: { mode: 'one-color', color: '#14121a' }, dithering: 'shadow-edge', edgeMidtones: false }, paletteRef: { paletteId: '밤-숲', version: 2 },
  representativeImages: []
}
const basicProfile = {
  schemaVersion: 1, gameId: 'game-a', name: '종탑', version: 1, view: 'side', tileSize: null,
  palette: null, referenceHeight: null, characters: [], items: []
}
const small = encodePng(blankImage(2, 3))
const big = encodePng(blankImage(120, 90))
const quick = encodePng(blankImage(64, 64))

function gate() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

describe('화풍 저장', () => {
  let temp: string
  let lib: Library
  beforeEach(async () => {
    temp = await mkdtemp(join(tmpdir(), 'aixel-styles-'))
    lib = await createLibrary(join(temp, 'lib'), '임시')
  })
  afterEach(async () => {
    styleFs.linkError = ''
    styleFs.afterListing.clear()
    styleFs.realpath.clear()
    styleFs.lstat.clear()
    await rm(temp, { recursive: true, force: true })
  })

  async function first(input = edit) {
    const draft = await createStyleDraft(lib)
    return publishStyleDraft(lib, draft.draftId, input, draft.revision)
  }

  it('refuses to write a new version through another style’s directory', async () => {
    const a = await first()
    const b = await saveStyle(lib, (await first()).styleId, 1, { ...edit, name: '다른 화풍' })
    const dir = libraryPaths.styles(lib.root)
    const bArchive = join(dir, b.styleId, 'v2.json')
    const before = await readFile(bArchive)
    await rm(join(dir, a.styleId), { recursive: true })
    await symlink(join(dir, b.styleId), join(dir, a.styleId), 'dir')
    const attempt = await Promise.allSettled([saveStyle(lib, a.styleId, 1, { ...edit, name: '덮을 판' })])
    expect.soft(attempt[0].status).toBe('rejected')
    expect(await readFile(bArchive)).toEqual(before)
  })

  it('wires a linked library root through draft, image, publication, and save', async () => {
    const alias = join(temp, 'linked-library')
    await symlink(lib.root, alias, 'dir')
    const linked = await openLibrary(alias)
    const draft = await createStyleDraft(linked)
    const [picture] = await putStyleImages(linked, draft, [{ bytes: small, name: '대표' }])
    const saved = await publishStyleDraft(linked, draft.draftId, { ...edit, representativeImages: [picture] }, draft.revision)
    const next = await saveStyle(linked, saved.styleId, 1, { ...saved, name: '연결 경로' })
    expect(await readStyle(lib, saved.styleId, 1)).toEqual(saved)
    expect(await readStyle(lib, saved.styleId)).toEqual(next)
    expect(await readStyleImage(linked, next, picture)).toEqual(small)
  })

  it('keeps using an image linked within its own style folder', async () => {
    const draft = await createStyleDraft(lib)
    const [picture] = await putStyleImages(lib, draft, [{ bytes: small, name: '대표' }])
    const path = await styleImagePath(lib, draft, picture)
    const destination = join(dirname(path), 'same-image.png')
    await rename(path, destination)
    await symlink(destination, path)
    expect(await putStyleImages(lib, draft, [{ bytes: small, name: '대표' }])).toEqual([picture])
    expect(await readStyleImage(lib, draft, picture)).toEqual(small)
  })

  it('refuses to publish an older editor revision and keeps the new draft', async () => {
    const older = await saveStyleDraft(lib, { ...await createStyleDraft(lib), fields: edit })
    const newer = await saveStyleDraft(lib, { ...older, fields: { ...edit, name: '다른 편집기의 새 초안' } })
    await expect(publishStyleDraft(lib, older.draftId, edit, older.revision)).rejects.toThrow('초안이 바뀌었습니다')
    expect(await readDraft(lib, newer.draftId)).toEqual(newer)
    await expect(readStyle(lib, newer.draftId)).rejects.toThrow('화풍을 찾을 수 없습니다')
  })

  it('allows a differently spelled path to the same directory on a case-insensitive volume', async ({ skip }) => {
    const draft = await createStyleDraft(lib)
    const dir = join(libraryPaths.styles(lib.root), '.drafts', draft.draftId)
    const upper = join(dirname(dir), draft.draftId.toUpperCase())
    if (!await exists(upper)) return skip()
    const renamed = join(dirname(dir), 'rename-step')
    await rename(dir, renamed)
    await rename(renamed, upper)
    await mkdir(join(upper, 'pictures'))
    await symlink(join(upper, 'pictures'), join(upper, 'images'), 'dir')
    const [image] = await putStyleImages(lib, draft, [{ bytes: small, name: '대표' }])
    expect(await readStyleImage(lib, draft, image)).toEqual(small)
  })

  it('checks the directory inode before accepting a case-variant image path', async () => {
    const draft = await createStyleDraft(lib)
    const [picture] = await putStyleImages(lib, draft, [{ bytes: small, name: '대표' }])
    const styleDir = join(libraryPaths.styles(lib.root), '.drafts', draft.draftId)
    const file = await styleImagePath(lib, draft, picture)
    const upperDir = join(dirname(dirname(file)), '..', draft.draftId.toUpperCase())
    const upperFile = join(upperDir, 'images', `${basename(file)}`)
    const other = join(temp, 'other-style')
    await mkdir(other)
    styleFs.realpath.set(join(styleDir, 'images', `${basename(file)}`), upperFile)
    styleFs.lstat.set(upperFile, file)
    styleFs.lstat.set(upperDir, other)
    expect((await lstat(upperFile)).ino).toBe((await lstat(file)).ino)
    await expect(readStyleImage(lib, draft, picture)).rejects.toThrow('그림 경로를 읽을 수 없습니다')
  })

  it('leaves a preexisting external file alone even if the path changes after the image write', async () => {
    const draft = await createStyleDraft(lib)
    const original = join(temp, 'unrelated.png')
    await writeFile(original, '남의 파일')
    const put = BlobStore.prototype.put
    const swap = vi.spyOn(BlobStore.prototype, 'put').mockImplementationOnce(async function (this: BlobStore, bytes, ext) {
      styleFs.realpath.set(this.path({ hash: sha256(bytes), ext }), original)
      return put.call(this, bytes, ext)
    })
    try {
      await Promise.allSettled([putStyleImages(lib, draft, [{ bytes: small, name: '대표' }])])
      expect(await readFile(original, 'utf8')).toBe('남의 파일')
    } finally {
      swap.mockRestore()
    }
  })

  it.each(['EPERM', 'ENOTSUP', 'EXDEV'])('uses exclusive archive creation if link returns %s', async (code) => {
    styleFs.linkError = code
    const saved = await first()
    const next = await saveStyle(lib, saved.styleId, 1, { ...edit, name: '둘째 판' })
    expect(await readStyle(lib, saved.styleId, 1)).toEqual(saved)
    expect(await readStyle(lib, saved.styleId, 2)).toEqual(next)
  })

  it('rolls back its own exclusive archive and preserves one published by someone else', async () => {
    const saved = await first()
    const styles = libraryPaths.styles(lib.root)
    const archive = join(styles, saved.styleId, 'v2.json')
    styleFs.linkError = 'EPERM'
    await expect(saveStyle(lib, saved.styleId, 1, { ...edit, name: '둘째 판' }, {
      async beforeRename(path) {
        if (path === join(styles, `${saved.styleId}.json`)) throw new Error('현재 판 저장 실패')
      }
    })).rejects.toThrow('현재 판 저장 실패')
    expect(await exists(archive)).toBe(false)
    await expect(saveStyle(lib, saved.styleId, 1, { ...edit, name: '둘째 판' }, {
      async beforeRename(path) {
        if (path === archive) await writeFile(path, '{', { flag: 'wx' })
      }
    })).rejects.toThrow('보관판과 현재')
    expect(await readFile(archive, 'utf8')).toBe('{')
    expect(await readStyle(lib, saved.styleId)).toEqual(saved)
  })

  it('warns when listing drafts renames a broken journal just after the directory was read', async () => {
    await first()
    const dir = join(libraryPaths.styles(lib.root), '.pending-edits')
    await writeFile(join(dir, 'style.json'), '{')
    styleFs.afterListing.set(dir, async () => { await listStyleDrafts(lib) })

    const result = await listStyles(lib)
    const files = await readdir(dir)
    expect(files).toEqual([expect.stringMatching(/^unreadable-style-.*\.json$/)])
    expect(await readFile(join(dir, files[0]), 'utf8')).toBe('{')
    expect(result.recoveryError).toContain('화풍 복구 기록 충돌')
  })

  it('does not warn when a completed save removes its journal after the directory was read', async () => {
    await first()
    const dir = join(libraryPaths.styles(lib.root), '.pending-edits')
    const file = join(dir, 'style.json')
    await writeFile(file, '{}')
    styleFs.afterListing.set(dir, () => rm(file))

    expect((await listStyles(lib)).recoveryError).toBeUndefined()
    expect(await exists(file)).toBe(false)
  })

  it.each(['broken', 'legacy'])('preserves a %s journal and allows subsequent changes', async (kind) => {
    const saved = await first()
    const dir = join(libraryPaths.styles(lib.root), '.pending-edits')
    const journal = kind === 'broken' ? '{' : JSON.stringify({ schemaVersion: 1, style: { ...saved, version: 2 }, previous: saved })
    await writeFile(join(dir, 'style.json'), journal)
    expect((await listStyles(lib)).recoveryError).toContain('복구 기록')
    const updated = await saveStyle(lib, saved.styleId, 1, { ...edit, name: '계속 저장' })
    expect(await readStyle(lib, saved.styleId)).toEqual(updated)
    const files = await readdir(dir)
    expect(files).toHaveLength(1)
    expect(await readFile(join(dir, files[0]), 'utf8')).toBe(journal)
    expect((await listStyles(lib)).recoveryError).toContain('복구 기록')
  })

  it.each(['different', 'identical', 'partial'])('never replaces a %s archive arriving just before commit', async (arrivalType) => {
    const saved = await first()
    const archive = join(libraryPaths.styles(lib.root), saved.styleId, 'v2.json')
    let arrival = ''
    await expect(saveStyle(lib, saved.styleId, 1, { ...edit, name: '다음 화풍' }, {
      async beforeRename(path) {
        if (path !== archive) return
        const journal = JSON.parse(await readFile(join(libraryPaths.styles(lib.root), '.pending-edits', 'style.json'), 'utf8'))
        arrival = arrivalType === 'partial' ? '{' : JSON.stringify(arrivalType === 'identical' ? journal.style : { ...journal.style, name: '먼저 도착한 보관판' })
        await writeFile(archive, arrival, { flag: 'wx' })
      }
    })).rejects.toThrow('보관판과 현재')
    expect(await readFile(archive, 'utf8')).toBe(arrival)
    expect(await readStyle(lib, saved.styleId)).toEqual(saved)
    expect(await exists(join(libraryPaths.styles(lib.root), '.pending-edits', 'style.json'))).toBe(false)
  })

  it('preserves the published version and a conflicting leftover draft', async () => {
    const draft = await saveStyleDraft(lib, { ...await createStyleDraft(lib), fields: edit })
    const saved = await publishStyleDraft(lib, draft.draftId, edit, draft.revision)
    const { representativeImages, ...fields } = { ...edit, name: '나중에 고친 초안' }
    const leftover = { ...draft, revision: draft.revision + 1, fields }
    const draftPath = join(libraryPaths.styles(lib.root), '.drafts', draft.draftId, 'draft.json')
    await writeJsonAtomic(draftPath, leftover)
    await expect(publishStyleDraft(lib, draft.draftId, { ...fields, representativeImages }, draft.revision)).rejects.toThrow('1판이 이미 저장')
    expect(await readDraft(lib, draft.draftId)).toEqual(leftover)
    expect(await readStyle(lib, saved.styleId)).toEqual(saved)
    expect(await readStyle(lib, saved.styleId, 1)).toEqual(saved)
  })

  it('leaves a preexisting next archive and the current version intact on conflict', async () => {
    const saved = await first()
    const archive = join(libraryPaths.styles(lib.root), saved.styleId, 'v2.json')
    const prior = { ...saved, version: 2, name: '남아 있던 보관판' }
    await writeJsonAtomic(archive, prior)
    const before = await readFile(archive)
    await expect(saveStyle(lib, saved.styleId, 1, { ...edit, name: '다음 화풍' })).rejects.toThrow('보관판과 현재')
    expect(await readStyle(lib, saved.styleId)).toEqual(saved)
    expect(await readFile(archive)).toEqual(before)
  })

  it('includes dot-prefixed game profiles and pending defaults in deletion checks', async () => {
    const style = await first()
    const styleRef = { styleId: style.styleId, version: 1 }
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), '.game-a.json'), { ...basicProfile, gameId: '.game-a', styleRef })
    await writeJsonAtomic(join(libraryPaths.styles(lib.root), 'game-defaults', '.game-b.json'), {
      schemaVersion: 1, gameId: '.game-b', styleRef
    })
    expect(await removeStyle(lib, style.styleId)).toMatchObject({
      deleted: false, profiles: [{ gameId: '.game-a' }, { gameId: '.game-b', pending: true }]
    })
  })

  it('blocks deletion when a linked asset cannot be read', async () => {
    const style = await first()
    const asset = await createAsset(lib, { kind: 'character', method: 'pixel', name: '옛 에셋', profile: null })
    await rm(asset.dir, { recursive: true })
    await symlink(join(temp, 'offline-storage'), asset.dir, 'dir')
    await expect(removeStyle(lib, style.styleId)).rejects.toThrow(`에셋 ${asset.meta.assetId}의 화풍 사용처`)
    expect(await readStyle(lib, style.styleId)).toEqual(style)
  })

  it.each(['before-current', 'after-current', 'after-current-with-newer-draft', 'after-current-with-newer-test', 'after-current-with-newer-image'])('recovers a first save killed %s', async (point) => {
    const draft = await saveStyleDraft(lib, { ...await createStyleDraft(lib), fields: edit })
    const dir = libraryPaths.styles(lib.root)
    const current = join(dir, `${draft.draftId}.json`)
    const archive = join(dir, draft.draftId, 'v1.json')
    const [historyImage] = point.endsWith('-test')
      ? await putStyleImages(lib, draft, [{ bytes: small, name: '종료 전 그림' }])
      : []
    const child = `
      import { createServer } from 'vite'
      import fs from 'node:fs/promises'
      import { syncBuiltinESMExports } from 'node:module'
      import { basename, dirname, join } from 'node:path'
      const [root, id, point, current, draftDir, input, revision] = process.argv.slice(1)
      if (point.startsWith('after-current')) {
        const rm = fs.rm
        fs.rm = async (path, ...args) => {
          if (path === draftDir) process.kill(process.pid, 'SIGKILL')
          return rm(path, ...args)
        }
        const rename = fs.rename
        fs.rename = async (from, ...args) => {
          if (from === draftDir) process.kill(process.pid, 'SIGKILL')
          return rename(from, ...args)
        }
        syncBuiltinESMExports()
      }
      const server = await createServer({ configFile: false, server: { middlewareMode: true, ws: false } })
      const { openLibrary } = await server.ssrLoadModule('/src/core/library.ts')
      const { publishStyleDraft } = await server.ssrLoadModule('/src/core/styles.ts')
      await publishStyleDraft(await openLibrary(root), id, JSON.parse(input), Number(revision), { beforeRename(path) {
        if (point === 'before-current' && path === current) process.kill(process.pid, 'SIGKILL')
      } })
      await server.close()
    `
    await expect(promisify(execFile)(process.execPath, ['--input-type=module', '-e', child, lib.root,
      draft.draftId, point, current, join(dir, '.drafts', draft.draftId), JSON.stringify(edit), String(draft.revision)])).rejects.toMatchObject({ signal: 'SIGKILL' })
    if (point === 'before-current') {
      expect(await listStyleDrafts(lib)).toEqual([draft])
      expect(await exists(current)).toBe(false)
      expect(await exists(archive)).toBe(false)
      expect(await publishStyleDraft(lib, draft.draftId, edit, draft.revision)).toMatchObject({ version: 1 })
    } else {
      if (point === 'after-current-with-newer-test' || point === 'after-current-with-newer-image') {
        const blobs = new BlobStore(join(dir, '.drafts', draft.draftId, 'images'))
        const image = historyImage ?? { ...await blobs.put(small, 'png'), name: '종료 뒤 그림', width: 2, height: 3 }
        if (point.endsWith('-test')) {
          const test = { testId: '387f2472-a70b-45a2-aabd-07a8a58dd9c1', number: 1, createdAt: draft.updatedAt,
            subject: '종료 뒤 시험', version: null, image, edit, quickFit: { state: 'failed', error: '격자 없음' } }
          await writeJsonAtomic(join(dir, '.drafts', draft.draftId, 'tests.json'), { schemaVersion: 1, nextNumber: 2, records: [test] })
        }
        expect(await listStyleDrafts(lib)).toMatchObject([{ draftId: draft.draftId, publicationConflict: true }])
        if (point.endsWith('-test')) expect(await listStyleTests(lib, draft)).toMatchObject([{ subject: '종료 뒤 시험' }])
        expect(await readStyleImage(lib, draft, image)).toEqual(small)
      } else if (point === 'after-current-with-newer-draft') {
        if (!draft.fields) throw new Error('시험용 초안의 화풍 값을 찾을 수 없습니다.')
        const newer = { ...draft, revision: draft.revision + 1, fields: { ...draft.fields, name: '종료 뒤 고친 초안' } }
        await writeJsonAtomic(join(dir, '.drafts', draft.draftId, 'draft.json'), newer)
        expect(await listStyleDrafts(lib)).toEqual([{ ...newer, publicationConflict: true }])
      } else {
        expect.soft(await listStyleDrafts(lib)).toEqual([])
        await expect(saveStyleDraft(lib, { ...draft, fields: { ...edit, name: '되살린 초안' } })).rejects.toThrow()
      }
      expect(await readStyle(lib, draft.draftId)).toEqual(await readStyle(lib, draft.draftId, 1))
    }
    expect(await exists(join(dir, '.pending-edits', 'style.json'))).toBe(false)
  }, 15_000)

  it('moves the draft and its ordered images to v1, and purges a discarded draft', async () => {
    const draft = await createStyleDraft(lib)
    const refs = await putStyleImages(lib, draft, [{ bytes: big, name: '큰 시안' }, { bytes: small, name: '확정 그림' }])
    const input = { ...edit, representativeImages: refs }
    const changed = await saveStyleDraft(lib, { ...draft, fields: edit, representativeImages: refs })
    expect(await listStyleDrafts(lib)).toEqual([changed])
    const source = await styleImagePath(lib, draft, refs[0])
    const saved = await publishStyleDraft(lib, draft.draftId, input, changed.revision)
    expect(saved).toMatchObject({ ...input, version: 1, schemaVersion: 1, styleId: draft.draftId })
    expect(await readStyle(lib, saved.styleId, 1)).toEqual(saved)
    expect(await publishStyleDraft(lib, draft.draftId, input, changed.revision)).toEqual(saved)
    expect(await listStyleDrafts(lib)).toEqual([])
    expect(await exists(source)).toBe(false)
    expect(await readStyleImage(lib, saved, refs[0])).toEqual(big)

    const discarded = await createStyleDraft(lib)
    const [picture] = await putStyleImages(lib, discarded, [{ bytes: small, name: '버릴 그림' }])
    const discardedPath = await styleImagePath(lib, discarded, picture)
    await discardStyleDraft(lib, discarded.draftId)
    expect(await exists(discardedPath)).toBe(false)
    await expect(publishStyleDraft(lib, discarded.draftId, edit, discarded.revision)).rejects.toThrow('초안을 찾을 수 없습니다')
  })

  it('reads a legacy one-color outline as pixelization and preserves the archived drawing', async () => {
    const saved = await first()
    const root = libraryPaths.styles(lib.root)
    const current = join(root, `${saved.styleId}.json`)
    const archive = join(root, saved.styleId, 'v1.json')
    expect(JSON.parse(await readFile(current, 'utf8'))).not.toHaveProperty('drawing')
    const { outline: _, ...legacyPixelization } = saved.pixelization
    const legacy = {
      ...saved, pixelization: legacyPixelization,
      drawing: { outline: { mode: 'one-color', color: '#A0B1C2' }, shadingSteps: 3, detail: 'simple' }
    }
    await writeJsonAtomic(current, legacy)
    await writeJsonAtomic(archive, legacy)
    const oldBytes = await readFile(archive)
    const loaded = await readStyle(lib, saved.styleId)
    expect(loaded.pixelization.outline).toEqual({ mode: 'one-color', color: '#a0b1c2' })
    expect(loaded).not.toHaveProperty('drawing')
    expect(await readStyle(lib, saved.styleId, 1)).toEqual(loaded)
    expect(await readFile(current)).toEqual(oldBytes)

    for (const mode of ['none', 'by-part']) {
      expect(parseStyleFields({ ...legacy, drawing: { outline: { mode } } }).pixelization.outline).toEqual({ mode: 'keep' })
    }
    expect(parseStyleFields({ ...legacy, pixelization: { ...legacyPixelization, outline: { mode: 'none' } } }).pixelization.outline)
      .toEqual({ mode: 'none' })
    await saveStyle(lib, saved.styleId, 1, { ...loaded, description: '새 설명' })
    const updated = JSON.parse(await readFile(current, 'utf8'))
    expect(updated).toMatchObject({ schemaVersion: 1, version: 2, pixelization: loaded.pixelization })
    expect(updated).not.toHaveProperty('drawing')
    expect(await readFile(archive)).toEqual(oldBytes)
  })

  it('keeps a rename and a picture added right after it, and refuses a save from an older draft', async () => {
    const draft = await createStyleDraft(lib)
    const [picture] = await putStyleImages(lib, draft, [{ bytes: small, name: '대표' }])
    const saver = styleDraftSaver((next) => saveStyleDraft(lib, next), draft)
    const rename = saver.update((current) => ({ ...current, fields: { ...edit, name: '새 이름' } }))
    const add = saver.update((current) => ({ ...current, representativeImages: [...current.representativeImages, picture] }))
    await Promise.all([rename, add])
    const [saved] = await listStyleDrafts(lib)
    expect(saved).toMatchObject({ revision: 2, fields: { name: '새 이름' }, representativeImages: [picture] })
    expect(saver.latest()).toEqual(saved)

    await expect(saveStyleDraft(lib, { ...draft, fields: edit })).rejects.toThrow('초안을 다시 읽어 주세요')
    expect(await listStyleDrafts(lib)).toEqual([saved])

    const old: Record<string, unknown> = { ...saved }
    delete old.revision
    await writeJsonAtomic(join(libraryPaths.styles(lib.root), '.drafts', draft.draftId, 'draft.json'), old)
    expect(await readDraft(lib, draft.draftId)).toEqual({ ...saved, revision: 0 })
    expect(await saveStyleDraft(lib, { ...saved, revision: 0 })).toMatchObject({ revision: 1, fields: { name: '새 이름' } })
  })

  it('keeps partial fields and the inferred baseline in a draft with no name', async () => {
    const draft = await createStyleDraft(lib)
    const [picture] = await putStyleImages(lib, draft, [{ bytes: small, name: '처음 넣은 그림' }])
    const inferred = { ...edit, representativeImages: [picture] }
    const { representativeImages: _, ...original } = edit
    const fields = { ...original, name: '', pixelization: { ...edit.pixelization, edgeMidtones: true } }
    const changed = await saveStyleDraft(lib, { ...draft, fields, inferred })
    expect(await readDraft(lib, draft.draftId)).toEqual(changed)
    expect(changed).toMatchObject({ fields, inferred })
    const { inferred: _inferred, ...withoutBaseline } = changed
    const saved = await saveStyleDraft(lib, withoutBaseline)
    expect(saved).toMatchObject({ fields, inferred })
    await expect(publishStyleDraft(lib, draft.draftId, { ...edit, name: '' }, saved.revision)).rejects.toThrow('화풍 이름')
  })

  it('keeps archived values and rejects concurrent and interrupted publication', async () => {
    const a = await first()
    const target = { ...edit, description: '다른 글' }
    await expect(saveStyle(lib, a.styleId, 1, target, { beforeRename(path) {
      if (path === join(libraryPaths.styles(lib.root), `${a.styleId}.json`)) throw new Error('중단')
    } })).rejects.toThrow('중단')
    await expect(readStyle(lib, a.styleId, 2)).rejects.toThrow('판을 찾을 수 없습니다')
    expect(await readStyle(lib, a.styleId)).toEqual(a)

    const results = await Promise.allSettled([
      saveStyle(lib, a.styleId, 1, target), saveStyle(lib, a.styleId, 1, { ...edit, name: '다른 이름' })
    ])
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
    const b = await readStyle(lib, a.styleId)
    expect(b.version).toBe(2)
    expect(await readStyle(lib, a.styleId, 1)).toEqual(a)
    expect(await saveStyle(lib, a.styleId, 2, b)).toEqual(b)
    const duplicate = await duplicateStyle(lib, a, '새 먹선')
    expect(duplicate).toMatchObject({ name: '새 먹선', version: 1, description: a.description })
    expect(duplicate.styleId).not.toBe(a.styleId)
    expect(await listStyleTests(lib, duplicate)).toEqual([])
    await expect(readStyle(lib, '../library', 1)).rejects.toThrow('화풍 ID')
    await expect(readStyle(lib, a.styleId, Number.MAX_SAFE_INTEGER + 1)).rejects.toThrow('정수')
  })

  it('keeps 20 successful originals, including unsaved values and failed conversions, and moves the history', async () => {
    const draft = await createStyleDraft(lib)
    const [image, fitted] = await putStyleImages(lib, draft, [
      { bytes: big, name: '시험 원본' }, { bytes: quick, name: '빠른 변환' }
    ])
    for (let i = 1; i <= 22; i++) {
      await recordStyleTest(lib, draft, {
        subject: `대상 ${i}`, version: null, edit, image,
        quickFit: i === 22 ? { state: 'failed', error: '격자 없음' } : { state: 'ready', image: fitted }
      })
    }
    const historyPath = join(libraryPaths.styles(lib.root), '.drafts', draft.draftId, 'tests.json')
    const oldHistory = JSON.parse(await readFile(historyPath, 'utf8'))
    const { outline, ...oldPixelization } = edit.pixelization
    const drawing = { outline, shadingSteps: 4, lightDirection: 'upper-left' }
    oldHistory.records[0].edit = { ...edit, pixelization: oldPixelization, drawing }
    await writeJsonAtomic(historyPath, oldHistory)
    const before = await listStyleTests(lib, draft)
    expect(before.map(({ number }) => number)).toEqual(Array.from({ length: 20 }, (_, i) => i + 3))
    const a = await publishStyleDraft(lib, draft.draftId, edit, draft.revision)
    expect(await listStyleTests(lib, a)).toEqual(before)
    expect(before[0].edit).toEqual(edit)
    const savedHistoryPath = join(libraryPaths.styles(lib.root), a.styleId, 'tests.json')
    expect(JSON.parse(await readFile(savedHistoryPath, 'utf8')).records[0].edit.drawing).toEqual(drawing)
    expect((await listStyles(lib)).styles[0].latestTest).toMatchObject({
      number: 22, version: null, quickFit: { state: 'failed', error: '격자 없음' }
    })
    const last = before[19]
    const promoted = await saveStyle(lib, a.styleId, 1, { ...edit, representativeImages: [last.image] })
    await removeStyleTest(lib, a, last.testId)
    expect(await readStyleImage(lib, a, promoted.representativeImages[0])).toEqual(big)
    expect(await recordStyleTest(lib, a, { subject: '확정값', version: 2, edit: promoted, image, quickFit: { state: 'ready', image: fitted } }))
      .toMatchObject({ number: 23, version: 2 })
    await expect(saveStyle(lib, a.styleId, 2, { ...edit, representativeImages: Array(7).fill(image) })).rejects.toThrow('6장')
    await expect(recordStyleTest(lib, a, { subject: '일치하지 않는 값', version: 2, edit, image, quickFit: { state: 'failed', error: '격자 없음' } }))
      .rejects.toThrow('고른 화풍 판과 다릅니다')
    expect((await readStyle(lib, a.styleId)).version).toBe(2)
  })

  it('blocks deletion for immutable asset snapshots and current and pending game defaults', async () => {
    const draft = await createStyleDraft(lib)
    const [image] = await putStyleImages(lib, draft, [{ bytes: big, name: '대표' }])
    const a = await publishStyleDraft(lib, draft.draftId, { ...edit, representativeImages: [image] }, draft.revision)
    const ref = (version: number): StyleRef => ({ styleId: a.styleId, version })
    await saveStyle(lib, a.styleId, 1, { ...edit, name: '두 번째' })
    const gamePath = join(libraryPaths.profiles(lib.root), 'game-a.json')
    await writeJsonAtomic(gamePath, { ...basicProfile, style: '예전 설명', styleRef: ref(1) })
    const pendingPath = join(libraryPaths.styles(lib.root), 'game-defaults', 'game-a.json')
    await writeJsonAtomic(pendingPath, {
      schemaVersion: 1, gameId: 'game-a', name: '종탑', styleRef: ref(2)
    } satisfies PendingGameStyle)
    expect(await removeStyle(lib, a.styleId)).toMatchObject({
      deleted: false, profiles: [{ gameId: 'game-a', version: 1 }, { gameId: 'game-a', version: 2, pending: true }]
    })

    const start = gate()
    const release = gate()
    const creating = withStyleLock(lib, () => createAsset(lib, {
      kind: 'character', method: 'pixel', name: '톨', profile: { gameId: 'game-a', version: 1 }
    }, async (asset) => {
      const selection = await pinAssetStyle(asset, ref(1))
      const unused = await pinAssetStyle(asset, ref(2))
      await discardUnpublishedAssetStyle(asset, unused.styleSnapshotId)
      start.resolve()
      await release.promise
      await writeJsonAtomic(join(asset.dir, 'character-request.json'), selection)
    }))
    await Promise.race([start.promise, creating])
    await rm(pendingPath)
    await writeJsonAtomic(gamePath, { ...basicProfile, style: '예전 설명', styleRef: null })
    const deleting = removeStyle(lib, a.styleId)
    release.resolve()
    const asset = await creating
    expect(await deleting).toEqual({
      deleted: false, profiles: [], assets: [{ assetId: asset.meta.assetId, name: '톨', gameId: 'game-a', versions: [1] }]
    })
    const snapshot = await readAssetStyleSnapshot(asset)
    expect(snapshot).toMatchObject({ name: edit.name, version: 1, representativeImages: [image] })
    await writeJsonAtomic(join(asset.dir, 'character-request.json'), { styleRef: null })
    expect(await readAssetStyleSnapshot(asset)).toBeNull()
    expect(await removeStyle(lib, a.styleId)).toMatchObject({ deleted: false, assets: [{ versions: [1] }] })
    await rm(join(libraryPaths.styles(lib.root), a.styleId), { recursive: true })
    expect(await readAssetStyleImage(asset, snapshot!.snapshotId, image.hash)).toEqual(big)
    expect(await readAssetStyleSnapshot(asset, snapshot!.snapshotId)).toEqual(snapshot)
    await rm(asset.dir, { recursive: true })
    expect(await removeStyle(lib, a.styleId)).toEqual({ deleted: true })
  })

  it('fails closed on unreadable usage and rejects aliased image files', async () => {
    const draft = await createStyleDraft(lib)
    const [image] = await putStyleImages(lib, draft, [{ bytes: small, name: '대표' }])
    const path = await styleImagePath(lib, draft, image)
    const elsewhere = join(temp, 'other.png')
    await writeFile(elsewhere, await readFile(path))
    await rm(path)
    await symlink(elsewhere, path)
    await expect(publishStyleDraft(lib, draft.draftId, { ...edit, representativeImages: [image] }, draft.revision))
      .rejects.toThrow('그림 경로')
    const a = await first()
    await writeFile(join(libraryPaths.profiles(lib.root), 'game-a.json'), '{')
    await expect(removeStyle(lib, a.styleId)).rejects.toThrow()
    expect(await readStyle(lib, a.styleId)).toEqual(a)
  })

  it('preserves legacy style text and ignores the selected style for profile compatibility', async () => {
    const a = await first()
    expect(parseGameProfile(basicProfile)).toMatchObject({ style: null })
    expect(parseGameProfile({ ...basicProfile, style: '예전 설명', styleRef: null })).toMatchObject({ style: '예전 설명', styleRef: null })
    const path = join(libraryPaths.profiles(lib.root), 'game-a.json')
    const previous = parseGameProfile({ ...basicProfile, style: '예전 설명' })
    await writeJsonAtomic(path, { ...previous, version: 2, styleRef: { styleId: a.styleId, version: 1 } })
    expect(await profileState(lib, { gameId: 'game-a', version: 1 }, previous)).toMatchObject({ state: 'same' })
  })
})
