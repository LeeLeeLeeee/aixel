import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, rename: vi.fn(fs.rename), rm: vi.fn(fs.rm) }
})

import { openAsset } from '../../src/core/asset'
import { writeExportBundle } from '../../src/core/exportBundle'
import { exists, readJson, writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths, type Library } from '../../src/core/library'
import { confirmMigrationStage } from '../../src/core/migrateShared'
import { addReferenceLayer } from '../../src/core/methods/pixel/docChanges'
import type { PixelDocument, RigPartLayer } from '../../src/core/methods/pixel/document'
import { compare, prepare, publish, release, survey } from '../../src/core/migration'
import { readHold, writeHold } from '../../src/core/migrationHold'
import { blankImage, encodePng, paste, setPixel, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import type { MigrationCommandResult, MigrationPrepareRequest, MigrationSurveyResult } from '../../src/shared/migration'
import { tempDir, tempLibrary, writeTestProfile } from './helpers'

function frame(color: string, x: number): Rgba {
  const image = blankImage(4, 4)
  for (let y = 1; y < 3; y++) setPixel(image, x, y, color)
  return image
}

function sheet(frames: Rgba[]): Buffer {
  const out = blankImage(4 * frames.length, 4)
  frames.forEach((f, i) => paste(out, f, i * 4, 0))
  return encodePng(out)
}

/** A game copy: registered `bat` (no base picture, like Pixel Knights), unregistered `pup`, managed `old`, one code effect. */
async function gameCopy() {
  const game = await tempDir()
  await writeFile(join(game, 'project.godot'), '')
  const bat = join(game, 'assets', 'characters', 'bat')
  await mkdir(bat, { recursive: true })
  await writeFile(join(bat, 'idle.png'), sheet([frame('#14121a', 1), frame('#14121a', 2)]))
  await writeJsonAtomic(join(bat, 'asset.json'), { version: 1, motions: { idle: { frameWidth: 4, frameHeight: 4, frameCount: 2, durations: [100, 120] } } })
  await mkdir(join(game, 'art', 'make', 'pup', '04-touch'), { recursive: true })
  await writeFile(join(game, 'art', 'make', 'pup', '04-touch', 'base.png'), encodePng(frame('#c0602e', 1)))
  await writeJsonAtomic(join(game, 'art', 'make', 'old', 'aixel-managed.json'), { version: 1, managedBy: 'aixel', libraryId: 'lib-x', assetId: 'a-1' })
  await mkdir(join(game, 'assets', 'effects', 'ring-1'), { recursive: true })
  return game
}

const value = <T>(result: MigrationCommandResult<T>): T => {
  if (!result.ok) throw new Error(JSON.stringify(result))
  return result.value
}

async function surveyed(lib: Library, game: string, reservedElsewhere: string[] = [], gameId = 'g'): Promise<MigrationSurveyResult> {
  return value(await survey({ source: { mode: 'game', root: game, gameId }, library: { root: lib.root, libraryId: lib.info.libraryId }, reservedElsewhere }))
}

function request(lib: Library, game: string, entries: MigrationSurveyResult, name: string, assetId: string, gameId?: string): MigrationPrepareRequest {
  const entry = entries.entries.find((e) => e.source.name === name)
  if (!entry) throw new Error(`no ${name}`)
  return { library: { root: lib.root, libraryId: lib.info.libraryId }, sourceRoot: game, planId: 'plan-1', entryId: name, assetId, source: entry.source,
    ...(entry.source.destination.mode === 'rehearsal' ? {} : { gameId: gameId ?? 'g' }) }
}

const ID = '0bfd4e11-19b4-42f7-82b4-9737d2faa9a7'

describe('M7a 일괄 이전 입구', () => {
  it('같은 라이브러리에서 승인된 게임 프로필만 쓰고 그 프로필이 없으면 보류합니다', async () => {
    const lib = await tempLibrary('first')
    const first = await gameCopy()
    const second = await gameCopy()
    const secondId = '0bfd4e11-19b4-42f7-82b4-9737d2faa9a8'
    const firstRequest = request(lib, first, await surveyed(lib, first, [], 'first'), 'bat', ID, 'first')
    value(await prepare(firstRequest))
    const secondRequest = {
      ...request(lib, second, await surveyed(lib, second, [], 'second'), 'bat', secondId, 'second'), planId: 'plan-2'
    }
    expect(await prepare(secondRequest)).toMatchObject({ ok: false, deferred: {
      step: 'prepare', reason: 'missing-profile', message: expect.stringContaining('second'), fix: expect.stringContaining('다시 조사')
    } })
    expect(await exists(libraryPaths.asset(lib.root, secondId))).toBe(false)
    await writeTestProfile(lib, 'second', 3)
    value(await prepare(secondRequest))
    expect((await openAsset(lib, ID)).meta.profile).toEqual({ gameId: 'first', version: 1 })
    expect((await openAsset(lib, secondId)).meta.profile).toEqual({ gameId: 'second', version: 3 })
  })

  it('연습 사본은 게임 ID 없이 리그 자료를 검사합니다', async () => {
    const lib = await tempLibrary()
    const root = await tempDir()
    const folder = join(root, 'bat')
    await mkdir(join(folder, 'parts'), { recursive: true })
    await mkdir(join(folder, 'motions'))
    await writeJsonAtomic(join(folder, 'parts', 'parts.json'), {})
    await writeFile(join(folder, 'bat.aseprite'), '')
    const entries = value(await survey({
      source: { mode: 'rehearsal', root }, library: { root: lib.root, libraryId: lib.info.libraryId }, reservedElsewhere: []
    }))
    const req = request(lib, root, entries, 'bat', ID)
    expect(req).not.toHaveProperty('gameId')
    expect(await prepare(req)).toMatchObject({ ok: false, deferred: {
      reason: 'unsupported-data', message: expect.stringContaining('.gpl 팔레트 경로가 없습니다')
    } })
  })

  it('조사는 등록, 미등록, 이미 aixel이 관리하는 에셋과 남길 효과를 나눕니다', async () => {
    const lib = await tempLibrary('g')
    const game = await gameCopy()
    const result = await surveyed(lib, game)
    const byName = Object.fromEntries(result.entries.map((e) => [e.source.name, e]))
    expect(byName.bat.status).toEqual({ state: 'pending' })
    expect(byName.bat.source).toMatchObject({ originalPath: 'assets/characters/bat', destination: { mode: 'registered', registeredDir: 'assets/characters/bat', makerDir: null } })
    expect(Object.keys(byName.bat.source.files).sort()).toEqual(['assets/characters/bat/asset.json', 'assets/characters/bat/idle.png'])
    expect(byName.bat.source.basis.checks.map(({ check }) => check).sort()).toEqual(['canvas', 'cut-count', 'durations', 'loop', 'pixels'])
    expect(byName.pup).toMatchObject({ status: { state: 'pending' }, source: { destination: { mode: 'draft', makerDir: 'art/make/pup' } } })
    expect(byName.old.status).toEqual({ state: 'managed', owner: { by: 'aixel-managed', path: 'art/make/old/aixel-managed.json', libraryId: 'lib-x', assetId: 'a-1' } })
    expect(result.retained).toEqual([expect.objectContaining({ originalPath: 'assets/effects/ring-1', kind: 'code-effect' })])
  })

  it('준비는 예약 ID에 이전 중 기록과 비교용 묶음을 두고, 비교·발행·풀기가 이어집니다', async () => {
    const lib = await tempLibrary('g')
    const game = await gameCopy()
    const req = request(lib, game, await surveyed(lib, game), 'bat', ID)
    const prepared = value(await prepare(req))
    expect(prepared.heads).toEqual([{ state: 'confirmed', stageId: '04-touch', version: 1 }])
    expect(prepared.bundle).toMatchObject({ dir: `assets/${ID}/migration/bundle`, exportVersion: 1 })
    expect(Object.keys(prepared.bundle?.files ?? {}).sort()).toEqual(['asset.json', 'export.json', 'idle.png', '기준그림.png'])
    const asset = await openAsset(lib, ID)
    expect(asset.meta).toMatchObject({ lastExportVersion: 1, migration: { planId: 'plan-1', entryId: 'bat', state: 'prepared', exportVersion: 1 } })
    expect(await exists(libraryPaths.export(lib.root, ID))).toBe(false)
    await expect(writeExportBundle(lib, ID)).rejects.toThrow('이전 중입니다')

    const comparison = value(await compare({ ...req, prepared }))
    expect(comparison.results.every(({ result }) => result === 'same')).toBe(true)
    expect(comparison.results).toHaveLength(5)

    const bundle = prepared.bundle
    if (!bundle) throw new Error('no bundle')
    expect(value(await publish({ ...req, bundle }))).toMatchObject({ dir: `exports/${ID}`, exportVersion: 1 })
    expect(value(await publish({ ...req, bundle }))).toMatchObject({ dir: `exports/${ID}` })
    expect(await readJson(join(asset.dir, 'stages', '04-touch', 'exported', 'v1.json'))).toMatchObject({ exportVersion: 1 })
    expect(value(await release({ ...req, outcome: 'complete' }))).toBeNull()
    expect(await readHold(asset.dir)).toBeNull()
    expect(await exists(join(asset.dir, 'migration'))).toBe(false)
    expect((await writeExportBundle(lib, ID)).exportJson.exportVersion).toBe(2)
  })

  it('끊긴 준비는 숨은 준비 폴더를 지우고, 같은 항목의 에셋은 그대로 쓰며, 다른 기록이면 보류합니다', async () => {
    const lib = await tempLibrary('g')
    const game = await gameCopy()
    const req = request(lib, game, await surveyed(lib, game), 'bat', ID)
    await mkdir(join(libraryPaths.assets(lib.root), `.asset-${ID}`, 'blobs'), { recursive: true })
    value(await prepare(req))
    expect((await readdir(libraryPaths.assets(lib.root))).filter((name) => name.startsWith('.'))).toEqual([])

    // Stopped after making the asset and before the bundle: the same asset is used and only the bundle is made again.
    const dir = libraryPaths.asset(lib.root, ID)
    const hold = await readHold(dir)
    if (!hold) throw new Error('no hold')
    await writeHold(dir, { ...hold, state: 'preparing' })
    await rm(join(dir, 'migration'), { recursive: true, force: true })
    const again = value(await prepare(req))
    expect(again.bundle?.exportVersion).toBe(1)
    expect((await readHold(dir))?.state).toBe('prepared')

    const other = await prepare({ ...req, entryId: 'someone-else' })
    expect(other).toMatchObject({ ok: false, deferred: { reason: 'target-conflict', step: 'prepare' } })
  })

  it('조사 뒤 원본이 바뀌면 보류하고, 보류 중 손질한 준비본은 골라서 다시 비교합니다', async () => {
    const lib = await tempLibrary('g')
    const game = await gameCopy()
    const entries = await surveyed(lib, game)
    const pup = request(lib, game, entries, 'pup', ID)
    await writeFile(join(game, 'art', 'make', 'pup', '04-touch', 'base.png'), encodePng(frame('#c0602e', 2)))
    expect(await prepare(pup)).toMatchObject({ ok: false, deferred: { reason: 'source-changed', candidates: ['art/make/pup/04-touch/base.png'] } })

    const fresh = request(lib, game, await surveyed(lib, game), 'pup', ID)
    const prepared = value(await prepare(fresh))
    expect(prepared.bundle).toBeNull()
    expect(value(await compare({ ...fresh, prepared })).results.every(({ result }) => result === 'same')).toBe(true)

    // Deferred: the person confirms a new 04 version in aixel, and then picks it for the next comparison.
    value(await release({ ...fresh, outcome: 'deferred' }))
    await new StageStore(await openAsset(lib, ID), '04-touch').commitVersion('human')
    expect(await compare({ ...fresh, prepared })).toMatchObject({ ok: false, deferred: { reason: 'prepared-changed', candidates: ['04-touch v2'] } })
    expect(await prepare({ ...fresh, recheck: { entryId: 'pup' } })).toMatchObject({ ok: false, deferred: { reason: 'prepared-changed' } })
    const picked = value(await prepare({ ...fresh, recheck: { entryId: 'pup', prepared: [{ state: 'confirmed', stageId: '04-touch', version: 2 }] } }))
    expect(picked.heads).toEqual([{ state: 'confirmed', stageId: '04-touch', version: 2 }])
    expect((await readHold(libraryPaths.asset(lib.root, ID)))?.state).toBe('prepared')
  })

  it('보류 뒤 확정 판이 그대로면 고르지 않아도 다시 준비하고 비교합니다', async () => {
    const lib = await tempLibrary('g')
    const game = await gameCopy()
    const req = request(lib, game, await surveyed(lib, game), 'pup', ID)
    const prepared = value(await prepare(req))
    value(await release({ ...req, outcome: 'deferred' }))
    const again = value(await prepare({ ...req, recheck: { entryId: 'pup' } }))
    expect(again.heads).toEqual(prepared.heads)
    expect(value(await compare({ ...req, prepared: again })).results.every(({ result }) => result === 'same')).toBe(true)
  })

  it('다른 계획이 예약한 에셋은 조사에서 target-conflict로 둡니다', async () => {
    const lib = await tempLibrary('g')
    const game = await gameCopy()
    value(await prepare(request(lib, game, await surveyed(lib, game), 'bat', ID)))
    const again = await surveyed(lib, game, [ID])
    expect(again.entries.find((e) => e.source.name === 'bat')?.status).toMatchObject({ state: 'deferred', reason: 'target-conflict' })
  })
})

it('다시 준비하다 묶음을 막 쓴 시점에도 확정을 막아 고른 판을 비교합니다', async () => {
  const lib = await tempLibrary('g')
  const game = await gameCopy()
  const req = request(lib, game, await surveyed(lib, game), 'bat', ID)
  value(await prepare(req))
  value(await release({ ...req, outcome: 'deferred' }))
  const asset = await openAsset(lib, ID)
  const stage = new StageStore(asset, '04-touch')
  await stage.commitVersion('human')
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  const pending = join(asset.dir, 'migration', 'pending.json')
  let commit: unknown
  vi.mocked(rename).mockImplementation(async (from, to) => {
    await actual.rename(from, to)
    if (to === pending) commit = await stage.commitVersion('human').then(() => '확정됨', (error: Error) => error.message)
  })
  try {
    const prepared = value(await prepare({ ...req, recheck: { entryId: req.entryId, prepared: [{ state: 'confirmed', stageId: '04-touch', version: 2 }] } }))
    expect(commit).toContain('이전 중입니다')
    expect(prepared.heads).toEqual([{ state: 'confirmed', stageId: '04-touch', version: 2 }])
    expect((await stage.latestVersion())?.version).toBe(2)
    expect((await compare({ ...req, prepared })).ok).toBe(true)
  } finally {
    vi.mocked(rename).mockReset()
  }
})

it('06의 부위 순서만 바뀌었어도 다시 비교할 때 same을 쓰지 않습니다', async () => {
  const lib = await tempLibrary('g')
  const game = await gameCopy()
  const req = request(lib, game, await surveyed(lib, game), 'bat', ID)
  req.source.basis.checks.push({ check: 'rig-parts', site: { originalPath: 'art/make/bat/06-parts/base.aseprite' } })
  value(await prepare(req))
  const asset = await openAsset(lib, ID)
  value(await release({ ...req, outcome: 'deferred' }))
  const doc = (await new StageStore<PixelDocument>(asset, '04-touch').readVersion(1)).document
  const origin = { x: 0, y: 0 }
  const parts = ['left', 'right'].map((id) => ({ id, name: id, parent: null, anchor: origin, pivot: origin, baseShape: id + '.base' }))
  const image = await asset.blobs.put(encodePng(frame('#14121a', 1)), 'png')
  const rig: RigPartLayer = {
    id: 'rig', name: '부위', kind: 'rig-part', visible: true, parts,
    shapes: parts.map(({ id, baseShape }) => ({ id: baseShape, partId: id, name: 'base', image, pivot: origin, anchors: {}, angle: null })),
    frames: {}
  }
  await confirmMigrationStage(asset, '06-parts', { ...doc, layers: [rig] })
  const stage = new StageStore<PixelDocument>(asset, '06-parts')
  const draft = await stage.readDraft()
  if (!draft.origin) throw new Error('06 작업본에 시작 정보가 없습니다')
  await stage.replaceDraft({ ...doc, layers: [{ ...rig, parts: parts.toReversed() }] }, 'human', draft.origin, draft)
  await stage.commitVersion('human')
  const prepared = value(await prepare({ ...req, recheck: { entryId: req.entryId, prepared: [
    { state: 'confirmed', stageId: '04-touch', version: 1 }, { state: 'confirmed', stageId: '06-parts', version: 2 }
  ] } }))
  expect(value(await compare({ ...req, prepared })).results).toContainEqual(expect.objectContaining({ check: 'rig-parts', result: 'unavailable' }))
})

it('밑바탕을 더해도 이전에 확인한 06 부위를 다시 확인할 필요가 없습니다', async () => {
  const lib = await tempLibrary('g')
  const game = await gameCopy()
  const req = request(lib, game, await surveyed(lib, game), 'bat', ID)
  req.source.basis.checks.push({ check: 'rig-parts', site: { originalPath: 'art/make/bat/06-parts/base.aseprite' } })
  value(await prepare(req))
  const asset = await openAsset(lib, ID)
  value(await release({ ...req, outcome: 'deferred' }))
  const doc = (await new StageStore<PixelDocument>(asset, '04-touch').readVersion(1)).document
  const origin = { x: 0, y: 0 }
  const image = await asset.blobs.put(encodePng(frame('#14121a', 1)), 'png')
  const rig: RigPartLayer = {
    id: 'rig', name: '부위', kind: 'rig-part', visible: true,
    parts: [{ id: 'body', name: 'body', parent: null, anchor: origin, pivot: origin }], shapes: [], frames: {}
  }
  const legacy = { id: '00000000-0000-4000-8000-000000000001', name: '밑그림', kind: 'reference' as const, visible: true, image, x: 0, y: 0 }
  await confirmMigrationStage(asset, '06-parts', { ...doc, layers: [...doc.layers, legacy, rig] })
  const stage = new StageStore<PixelDocument>(asset, '06-parts')
  const draft = await stage.readDraft()
  await stage.saveEdit({ author: 'human', baseHash: documentHash(draft.document), changes: addReferenceLayer(draft.document, image, '새 밑바탕').changes })
  expect((await stage.readDraft()).document.layers.find(({ id }) => id === 'rig')?.orderOffset).toBe(1)
  await stage.commitVersion('human')
  const prepared = value(await prepare({ ...req, recheck: { entryId: req.entryId, prepared: [
    { state: 'confirmed', stageId: '04-touch', version: 1 }, { state: 'confirmed', stageId: '06-parts', version: 2 }
  ] } }))
  expect(value(await compare({ ...req, prepared })).results).toContainEqual(expect.objectContaining({ check: 'rig-parts', result: 'same' }))
})

it('비교용 파일 제거에 실패하면 잠금이 남고 재호출에서 둘 다 지웁니다', async () => {
  const lib = await tempLibrary('g')
  const game = await gameCopy()
  const req = request(lib, game, await surveyed(lib, game), 'bat', ID)
  value(await prepare(req))
  const dir = libraryPaths.asset(lib.root, ID)
  const scratch = join(dir, 'migration')
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(rm).mockImplementation(async (path, options) => {
    if (path === scratch) throw Object.assign(new Error('삭제 중단'), { code: 'EIO' })
    await actual.rm(path, options)
  })
  try {
    await expect(release({ ...req, outcome: 'abandoned' })).rejects.toThrow('삭제 중단')
    expect((await readHold(dir))?.state).toBe('prepared')
  } finally {
    vi.mocked(rm).mockReset()
  }
  value(await release({ ...req, outcome: 'abandoned' }))
  expect(await readHold(dir)).toBeNull()
  expect(await exists(scratch)).toBe(false)
})
