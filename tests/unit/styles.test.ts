import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAsset } from '../../src/core/asset'
import { exists, writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, libraryPaths, profileState, type Library } from '../../src/core/library'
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
  afterEach(async () => { await rm(temp, { recursive: true, force: true }) })

  async function first(input = edit) {
    const draft = await createStyleDraft(lib)
    return publishStyleDraft(lib, draft.draftId, input)
  }

  it('moves the draft and its ordered images to v1, and purges a discarded draft', async () => {
    const draft = await createStyleDraft(lib)
    const refs = await putStyleImages(lib, draft, [{ bytes: big, name: '큰 시안' }, { bytes: small, name: '확정 그림' }])
    const input = { ...edit, representativeImages: refs }
    const changed = await saveStyleDraft(lib, { ...draft, fields: edit, representativeImages: refs })
    expect(await listStyleDrafts(lib)).toEqual([changed])
    const source = await styleImagePath(lib, draft, refs[0])
    const saved = await publishStyleDraft(lib, draft.draftId, input)
    expect(saved).toMatchObject({ ...input, version: 1, schemaVersion: 1, styleId: draft.draftId })
    expect(await readStyle(lib, saved.styleId, 1)).toEqual(saved)
    expect(await publishStyleDraft(lib, draft.draftId, input)).toEqual(saved)
    expect(await listStyleDrafts(lib)).toEqual([])
    expect(await exists(source)).toBe(false)
    expect(await readStyleImage(lib, saved, refs[0])).toEqual(big)

    const discarded = await createStyleDraft(lib)
    const [picture] = await putStyleImages(lib, discarded, [{ bytes: small, name: '버릴 그림' }])
    const discardedPath = await styleImagePath(lib, discarded, picture)
    await discardStyleDraft(lib, discarded.draftId)
    expect(await exists(discardedPath)).toBe(false)
    await expect(publishStyleDraft(lib, discarded.draftId, edit)).rejects.toThrow('초안을 찾을 수 없습니다')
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
    expect(await saveStyleDraft(lib, withoutBaseline)).toMatchObject({ fields, inferred })
    await expect(publishStyleDraft(lib, draft.draftId, { ...edit, name: '' })).rejects.toThrow('화풍 이름')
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
    const a = await publishStyleDraft(lib, draft.draftId, edit)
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
    const a = await publishStyleDraft(lib, draft.draftId, { ...edit, representativeImages: [image] })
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
    await expect(publishStyleDraft(lib, draft.draftId, { ...edit, representativeImages: [image] }))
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
