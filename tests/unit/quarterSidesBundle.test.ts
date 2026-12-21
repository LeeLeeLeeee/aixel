import { createHash } from 'node:crypto'
import { readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import { decodePng, pixelAt } from '../../src/core/png'
import { sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { createKindAsset, readTileRequest } from '../../src/core/stages/kinds'
import { readTilesetQuarterSides, setTilesetQuarterSides } from '../../src/core/stages/tilesetQuarterSides'
import { pixelDocument } from '../../src/core/stages/pictures'
import { QUARTER_SIDE_DEFAULTS } from '../../src/shared/quarterSides'
import { TILESET_FINISH_STAGE, type TilesetSettings } from '../../src/shared/tileKinds'
import { finishBeforeTempCleanup, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const settings: TilesetSettings = {
  tileSize: 8, view: 'quarter', layout: 47,
  upper: { source: 'words', description: '돌' }, lower: { source: 'words', description: '빈 곳' }
}

const mockUuid = vi.hoisted(() => vi.fn())
vi.mock('node:crypto', async (importOriginal) => {
  const crypto = await importOriginal<typeof import('node:crypto')>()
  return { ...crypto, randomUUID: () => mockUuid() ?? crypto.randomUUID() }
})

async function confirmedTileset(floorThickness = 3) {
  mockUuid.mockReturnValueOnce('aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa')
  const lib = await tempLibrary()
  const gameId = 'quarter-game'
  const profilePath = join(libraryPaths.profiles(lib.root), `${gameId}.json`)
  const profile = {
    schemaVersion: 1, gameId, version: 1, view: 'top', camera: 'quarter', floorThickness,
    tileSize: { width: 8, height: 4 }, palette: null, style: null, referenceHeight: null, characters: [], items: []
  }
  await writeJsonAtomic(profilePath, profile)
  mockUuid.mockReturnValueOnce('bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb')
  const { asset } = await createKindAsset({ root: lib.root, name: '돌 바닥', request: '돌 바닥', gameId, settings: { kind: 'tileset', tileset: settings } })
  const png = await readFile('tests/fixtures/quarter-sides/tile.png')
  const image = decodePng(png)
  const palette = new Set<string>()
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const color = pixelAt(image, x, y)
      if (color) palette.add(color)
    }
  }
  const blob = await asset.blobs.put(png, 'png')
  const doc = pixelDocument(8, 4, [...palette], blob)
  const frames = Array.from({ length: 48 }, (_, i) => ({ id: `f${i + 1}`, durationMs: 100 }))
  const cels = Object.fromEntries(frames.map(({ id }) => [id, { image: blob, x: 0, y: 0, z: 0 }]))
  const stage = new StageStore(asset, TILESET_FINISH_STAGE)
  await stage.createDraft({
    ...doc, frames, layers: [{ id: 'body', name: '기준 그림', visible: true, kind: 'pixel', cels }],
    finish: { kind: 'tileset', tiles: frames.slice(0, 47).map(({ id }) => id), lower: frames[47].id,
      variants: { upper: [], lower: [] }, weights: null, harmonized: null }
  }, 'human')
  await stage.commitVersion('human')
  return { lib, asset, dir: libraryPaths.export(lib.root, asset.meta.assetId), profilePath, profile }
}

describe.skipIf(!pythonPath)('쿼터뷰 타일셋 묶음', () => {
  async function sentHashes(floorThickness: number) {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    try {
      const { lib, asset, dir } = await confirmedTileset(floorThickness)
      await sendToGame(lib, asset.meta.assetId, 1, { pythonPath })
      const hashes = await Promise.all((await readdir(dir)).sort().map(async (file) =>
        [file, createHash('sha256').update(await readFile(join(dir, file))).digest('hex')]))
      return { hashes: Object.fromEntries(hashes), json: JSON.parse(await readFile(join(dir, 'tileset.json'), 'utf8')) }
    } finally {
      vi.useRealTimers()
    }
  }

  it('게임 두께가 없고 옆면 설정도 없으면 4462f1dd에서 만든 묶음과 파일 전체가 같음', async () => {
    const { hashes, json } = await sentHashes(0)
    expect(json).not.toHaveProperty('quarterSides')
    expect(hashes).toMatchInlineSnapshot(`
      {
        "asset.json": "75cae90cd8c0e7c89719c719f95910818d3a07caa8fc7d5982919df07bea2229",
        "export.json": "55bb82397bdf510860af766b372c8801712f36c9f2e46855b33417f00a7fd7d0",
        "lower.png": "e95272d6e3eb17a6b7c7d9e8453b0d7a1eca3f1592d44492e7f8436b98c6fb74",
        "tiles.png": "ca7c61fc2fef873e082018b0fe2f94b338fe67b7743e76cb74bbfaa09d3a0c97",
        "tileset.json": "58a26f16e3130e6c79f874b666e3c47c7605c92613661149f263fc8c5eb3a14e",
      }
    `)
  })

  it('W85: 게임 두께가 있으면 옆면을 안 바꿔도 경계 모양 미리 보기의 기본 옆면을 보냄 · 그림 파일은 같음', async () => {
    const before = await sentHashes(0)
    const { hashes, json } = await sentHashes(3)
    expect(json).toEqual({ ...before.json, quarterSides: QUARTER_SIDE_DEFAULTS })
    expect(Object.keys(hashes).filter((file) => hashes[file] !== before.hashes[file])).toEqual(['export.json', 'tileset.json'])
  })

  it('두께는 연결한 게임에서 다시 읽고 옆면 설정만 저장함', async () => {
    const { lib, asset, profilePath, profile } = await confirmedTileset()
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const style = { left: 70, right: 45, drop: 1, color: '#886643' }
    expect(await readTilesetQuarterSides(target)).toEqual({ floorThickness: 3 })
    expect((await readTileRequest(asset))?.profile).not.toHaveProperty('floorThickness')
    await setTilesetQuarterSides(target, style)
    await writeJsonAtomic(profilePath, { ...profile, version: 2, floorThickness: 6 })
    expect(await readTilesetQuarterSides(target)).toEqual({ floorThickness: 6, quarterSides: style })
    await expect(setTilesetQuarterSides(target, { ...style, color: '#AB6622' })).rejects.toThrow('옆면')
    await writeJsonAtomic(profilePath, { ...profile, floorThickness: 0 })
    expect(await readTilesetQuarterSides(target)).toEqual({ floorThickness: 0, quarterSides: style })
    await rm(profilePath)
    expect(await readTilesetQuarterSides(target)).toEqual({ floorThickness: 0, quarterSides: style })
    const request = await readTileRequest(asset)
    expect(request?.settings).toEqual({ kind: 'tileset', tileset: { ...settings, quarterSides: style } })
  })

  it('옆면 설정을 바꾸거나 지우면 같은 확정판을 다시 보낼 수 있음', { timeout: 15_000 }, finishBeforeTempCleanup(async () => {
    const { lib, asset, dir } = await confirmedTileset()
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const send = () => sendToGame(lib, asset.meta.assetId, 1, { pythonPath })
    const json = async () => JSON.parse(await readFile(join(dir, 'tileset.json'), 'utf8'))
    const sheet = () => readFile(join(dir, 'tiles.png'))
    await expect(send()).resolves.toMatchObject({ version: 1, exportVersion: 1 })
    const original = await json()
    const originalSheet = await sheet()
    expect(original.quarterSides).toEqual(QUARTER_SIDE_DEFAULTS)
    await setTilesetQuarterSides(target, { ...QUARTER_SIDE_DEFAULTS })
    await expect(send()).rejects.toThrow('이미 게임에 보냈습니다')

    const style = { left: 70, right: 45, drop: 1 }
    await setTilesetQuarterSides(target, style)
    await expect(send()).resolves.toMatchObject({ version: 1, exportVersion: 2 })
    expect(await json()).toEqual({ ...original, quarterSides: style })
    expect(await sheet()).toEqual(originalSheet)

    await setTilesetQuarterSides(target, { drop: 1, right: 45, left: 70 })
    await expect(send()).rejects.toThrow('이미 게임에 보냈습니다')
    const tinted = { ...style, color: '#886643' }
    await setTilesetQuarterSides(target, tinted)
    await expect(send()).resolves.toMatchObject({ version: 1, exportVersion: 3 })
    expect(await json()).toEqual({ ...original, quarterSides: tinted })

    await setTilesetQuarterSides(target, null)
    await expect(send()).resolves.toMatchObject({ version: 1, exportVersion: 4 })
    expect(await json()).toEqual(original)
    expect(await sheet()).toEqual(originalSheet)
  }))

  it('W85: 보낸 뒤 게임에 두께를 정하면 같은 확정판을 기본 옆면과 함께 다시 보낼 수 있음', async () => {
    const { lib, asset, dir, profilePath, profile } = await confirmedTileset(0)
    const send = () => sendToGame(lib, asset.meta.assetId, 1, { pythonPath })
    await expect(send()).resolves.toMatchObject({ version: 1, exportVersion: 1 })
    await expect(send()).rejects.toThrow('이미 게임에 보냈습니다')
    await writeJsonAtomic(profilePath, { ...profile, floorThickness: 8 })
    await expect(send()).resolves.toMatchObject({ version: 1, exportVersion: 2 })
    expect(JSON.parse(await readFile(join(dir, 'tileset.json'), 'utf8')).quarterSides).toEqual(QUARTER_SIDE_DEFAULTS)
  })

  it('탑다운 타일셋은 연결 게임에서 두께를 읽거나 옆면 값을 저장하지 않음', async () => {
    const { lib, profile } = await confirmedTileset()
    const { asset } = await createKindAsset({
      root: lib.root, name: '돌', request: '돌', gameId: profile.gameId,
      settings: { kind: 'tileset', tileset: { ...settings, view: 'top-down' } }
    })
    const target = { root: lib.root, assetId: asset.meta.assetId }
    expect(await readTilesetQuarterSides(target)).toEqual({ floorThickness: 0 })
    await expect(setTilesetQuarterSides(target, { left: 70, right: 45, drop: 1 })).rejects.toThrow('쿼터뷰')
  })
})
