import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { exists, writeJsonAtomic } from '../../src/core/fsx'
import { sha256 } from '../../src/core/hash'
import { libraryPaths, listAssetIds, listProfiles, profileState, profileText } from '../../src/core/library'
import { parseAseprite } from '../../src/core/methods/pixel/aseprite'
import { migrateRegistered } from '../../src/core/migrate'
import { LOCK_FILE, MigrationDeferred } from '../../src/core/migrateShared'
import { blankImage, decodePng, encodePng, paste, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { assetGameState } from '../../src/core/sendToGame'
import { openStage } from '../../src/core/stages'
import { createCharacter, readCharacterSpec } from '../../src/core/stages/character'
import { summarizeAssets } from '../../src/core/summary'
import { tempDir, tempLibrary } from './helpers'

const lockFile = (game: string) => join(game, 'art', 'make', 'hero', LOCK_FILE)
const fixture = (name: string) => join(__dirname, '..', 'fixtures', 'aseprite', name)

function sheet(frames: Rgba[]): Buffer {
  const out = blankImage(frames[0].width * frames.length, frames[0].height)
  frames.forEach((frame, i) => paste(out, frame, i * frame.width, 0))
  return encodePng(out)
}

/**
 * A game copy with one registered character `hero`: the base picture and a two-frame `walk` whose last hand edit is
 * the `linked.aseprite` fixture (two 3×2 frames). `change` lets a test make the game differ from the hand edit.
 */
const keyPoses = { file: 'references/walk.png', columns: 2, frames: [1, 2] }
const directions = { set: 'top-down', base: 'e', drawn: ['e'], flip: { w: 'e' } }

type Motions = Record<string, Record<string, unknown>>

async function gameCopy(change: { walkPng?: (frames: Rgba[]) => void; durations?: number[]; layout?: (motions: Motions, dir: string) => Promise<void> } = {}) {
  const game = await tempDir()
  const dir = join(game, 'assets', 'characters', 'hero')
  await mkdir(dir, { recursive: true })
  await mkdir(join(game, 'art', 'make', 'hero'), { recursive: true })
  await writeFile(join(game, 'project.godot'), '')
  const aseprite = await readFile(fixture('linked.aseprite'))
  const durations = parseAseprite(aseprite).document.frames.map((f) => f.durationMs)
  const frames = [decodePng(await readFile(fixture('linked-1.png'))), decodePng(await readFile(fixture('linked-2.png')))]
  await writeFile(join(dir, '기준그림.png'), encodePng(frames[0]))
  change.walkPng?.(frames)
  await writeFile(join(dir, 'walk.png'), sheet(frames))
  await writeFile(join(dir, 'walk.aseprite'), aseprite)
  await mkdir(join(dir, 'references'), { recursive: true })
  await writeFile(join(dir, 'references', 'walk.png'), await readFile(fixture('linked-2.png')))
  const motions: Motions = {
    기준그림: { frameWidth: 3, frameHeight: 2, frameCount: 1 },
    walk: { frameWidth: 3, frameHeight: 2, frameCount: 2, durations: change.durations ?? durations, loop: true, keyPoses }
  }
  await change.layout?.(motions, dir)
  await writeJsonAtomic(join(dir, 'asset.json'), { version: 1, kind: 'character', displayName: '나그네', role: 'enemy', directions, motions })
  await writeJsonAtomic(join(dir, '06-parts', 'rig.json'), { body: 'biped', slots: [{ name: 'hand_near', part: 'sword_blade' }, { name: 'torso', part: 'torso' }] })
  await writeJsonAtomic(join(game, 'art', 'make', 'hero', 'registered.json'), { version: 1, asset: 'hero', dir: 'assets/characters/hero', files: {} })
  return { game, dir, durations }
}

describe('migrate: one registered character into the library (plan 7)', () => {
  it('confirms a version, publishes the same pictures and times, and writes the lock file last', async () => {
    const lib = await tempLibrary()
    const { game, dir, durations } = await gameCopy()
    const result = await migrateRegistered(lib, game, 'hero')

    expect(result.version).toBe(1)
    expect(result.exportVersion).toBe(1)
    expect(result.motions).toEqual([
      { name: '기준그림', frames: 1, checkedAgainst: ['assets/characters/hero/기준그림.png'] },
      { name: 'walk', frames: 2, checkedAgainst: ['assets/characters/hero/walk.png', 'assets/characters/hero/walk.aseprite'] }
    ])
    const lock = JSON.parse(await readFile(lockFile(game), 'utf8'))
    expect(lock).toMatchObject({
      version: 1, managedBy: 'aixel', libraryId: lib.info.libraryId, assetId: result.assetId, name: 'hero',
      registeredDir: 'assets/characters/hero', exportVersion: 1
    })
    expect(Object.keys(lock?.motions ?? {})).toEqual(['기준그림', 'walk'])
    expect(lock?.gameFiles['walk.png']).toBe(sha256(await readFile(join(dir, 'walk.png'))))
    expect(Object.keys(lock?.gameFiles ?? {}).sort()).toEqual(['06-parts/rig.json', 'asset.json', 'references/walk.png', 'walk.aseprite', 'walk.png', '기준그림.png'].sort())

    const bundle = libraryPaths.export(lib.root, result.assetId)
    const exportJson = JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8')) as { motions: Record<string, { motionId: string }>; name: string; rig: unknown; files: Record<string, string> }
    // The import compares a later bundle with the files of this one (PNG bytes are re-encoded).
    expect(lock?.bundleFiles).toEqual(exportJson.files)
    // The key pose picture under references/ travels with the bundle, byte for byte.
    expect(exportJson.files['references/walk.png']).toBe(lock?.gameFiles['references/walk.png'])
    expect(sha256(await readFile(join(bundle, 'references', 'walk.png')))).toBe(exportJson.files['references/walk.png'])
    expect(exportJson.name).toBe('hero')
    // The part rig is still in the game (M5 moves it): the bundle keeps the game's rig summary.
    expect(exportJson.rig).toEqual({ body: 'biped', weaponPart: true, hasPartRig: true })
    expect(Object.fromEntries(Object.entries(exportJson.motions).map(([k, v]) => [k, v.motionId]))).toEqual(lock?.motions)
    const assetJson = JSON.parse(await readFile(join(bundle, 'asset.json'), 'utf8')) as { motions: Record<string, unknown>; directions: unknown }
    expect(assetJson.directions).toEqual(directions)
    // Only make fields: the game's displayName and role stay in the game.
    expect(assetJson).not.toHaveProperty('displayName')
    expect(assetJson).not.toHaveProperty('role')
    expect(assetJson.motions.walk).toEqual({ frameWidth: 3, frameHeight: 2, frameCount: 2, durations, loop: true, keyPoses })
    const inGame = decodePng(await readFile(join(dir, 'walk.png')))
    const out = decodePng(await readFile(join(bundle, 'walk.png')))
    for (let y = 0; y < inGame.height; y++) for (let x = 0; x < inGame.width; x++) expect(pixelAt(out, x, y)).toBe(pixelAt(inGame, x, y))

    const asset = await openAsset(lib, result.assetId)
    expect(asset.meta.motionFields).toEqual({ walk: { keyPoses } })
    const stage = await openStage({ root: lib.root, assetId: result.assetId, stageId: '04-touch' })
    expect(stage.checks?.checks.map(({ label }) => label)).toEqual(expect.arrayContaining([
      '팔레트 · 기준그림 1번 컷', '팔레트 · walk 1번 컷', '팔레트 · walk 2번 컷',
      '떨어진 점 · 기준그림 1번 컷', '떨어진 점 · walk 1번 컷', '떨어진 점 · walk 2번 컷'
    ]))
    await expect(migrateRegistered(lib, game, 'hero')).rejects.toThrow('이미 aixel로 옮긴 에셋')
  })

  it('defers when a game frame differs from the last hand edit by one cell, writing nothing', async () => {
    const lib = await tempLibrary()
    const { game } = await gameCopy({ walkPng: (frames) => setPixel(frames[1], 0, 0, pixelAt(frames[1], 0, 0) === null ? '#123456' : null) })
    const error = await migrateRegistered(lib, game, 'hero').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(MigrationDeferred)
    expect((error as MigrationDeferred).differences).toEqual([
      { motion: 'walk', frame: 2, against: 'assets/characters/hero/walk.aseprite', text: '1칸이 다릅니다' }
    ])
    expect(await listAssetIds(lib)).toEqual([])
    expect(await exists(lockFile(game))).toBe(false)
  })

  it('pins the library profile on migration and asks which one when there are several', async () => {
    const lib = await tempLibrary()
    const { game } = await gameCopy()
    const profile = {
      schemaVersion: 1, gameId: 'game', version: 4, view: 'side', camera: 'side', tileSize: null,
      palette: null, style: null, referenceHeight: 32, characters: [], items: []
    }
    const profiles = libraryPaths.profiles(lib.root)
    await writeJsonAtomic(join(profiles, 'game.json'), profile)
    await writeJsonAtomic(join(profiles, 'other.json'), { ...profile, gameId: 'other' })
    await expect(migrateRegistered(lib, game, 'hero')).rejects.toThrow('--profile')
    expect(await listAssetIds(lib)).toEqual([])
    const result = await migrateRegistered(lib, game, 'hero', { gameId: 'game' })
    const asset = await openAsset(lib, result.assetId)
    expect(asset.meta.profile).toEqual({ gameId: 'game', version: 4 })
    expect((await readCharacterSpec(asset)).profile).toEqual(profile)
    expect(JSON.parse(await readFile(join(libraryPaths.export(lib.root, result.assetId), 'export.json'), 'utf8')).profile).toEqual(asset.meta.profile)
  })

  it('refuses a keyPoses the game import could not read, writing nothing', async () => {
    const lib = await tempLibrary()
    const { game, dir } = await gameCopy()
    const layout = JSON.parse(await readFile(join(dir, 'asset.json'), 'utf8')) as { motions: { walk: Record<string, unknown> } }
    layout.motions.walk.keyPoses = [1]
    await writeJsonAtomic(join(dir, 'asset.json'), layout)
    await expect(migrateRegistered(lib, game, 'hero')).rejects.toThrow('게임 형식(file, columns, frames)과 다릅니다')
    expect(await listAssetIds(lib)).toEqual([])
    expect(await exists(lockFile(game))).toBe(false)
  })

  it('keeps the times and repeat the game gives, and leaves out what the game leaves out', async () => {
    const lib = await tempLibrary()
    const { game, durations } = await gameCopy({
      layout: async (motions, dir) => {
        motions.기준그림 = { ...motions.기준그림, durations: [250], loop: false }
        delete motions.walk.durations
        delete motions.walk.loop
        motions.cast = { frameWidth: 3, frameHeight: 2, frameCount: 1, durations: [300], loop: true }
        await writeFile(join(dir, 'cast.png'), await readFile(fixture('group.png')))
      }
    })
    const result = await migrateRegistered(lib, game, 'hero')
    const bundle = libraryPaths.export(lib.root, result.assetId)
    const { motions } = JSON.parse(await readFile(join(bundle, 'asset.json'), 'utf8')) as { motions: Motions }
    expect(motions.기준그림).toEqual({ frameWidth: 3, frameHeight: 2, frameCount: 1, durations: [250], loop: false })
    expect(motions.walk).toEqual({ frameWidth: 3, frameHeight: 2, frameCount: 2, keyPoses })
    expect(motions.cast).toEqual({ frameWidth: 3, frameHeight: 2, frameCount: 1, durations: [300], loop: true })
    // The document plays the hand edit's times where the game leaves them out.
    const asset = await openAsset(lib, result.assetId)
    expect(asset.meta.omittedLayout).toEqual({ walk: { durations, loop: true } })
  })

  it('defers a one-frame motion whose time differs from the hand edit', async () => {
    const lib = await tempLibrary()
    const { game } = await gameCopy({
      layout: async (motions, dir) => {
        motions.cast = { frameWidth: 3, frameHeight: 2, frameCount: 1, durations: [300] }
        await writeFile(join(dir, 'cast.png'), await readFile(fixture('group.png')))
        await writeFile(join(dir, 'cast.aseprite'), await readFile(fixture('group.aseprite')))
      }
    })
    const error = await migrateRegistered(lib, game, 'hero').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(MigrationDeferred)
    expect((error as MigrationDeferred).differences).toEqual([
      { motion: 'cast', frame: 1, against: 'assets/characters/hero/cast.aseprite', text: '시간이 다릅니다(게임 300ms, 손수정본 100ms)' }
    ])
  })

  it('compares a direction picture with its registered 07-directions edit', async () => {
    const lib = await tempLibrary()
    const { game } = await gameCopy({
      layout: async (motions, dir) => {
        motions['기준그림-w'] = { frameWidth: 3, frameHeight: 2, frameCount: 1, of: '기준그림', dir: 'w' }
        await writeFile(join(dir, '기준그림-w.png'), await readFile(fixture('linked-1.png')))
        await mkdir(join(dir, '07-directions'), { recursive: true })
        await writeFile(join(dir, '07-directions', 'w.aseprite'), await readFile(fixture('group.aseprite')))
      }
    })
    const error = await migrateRegistered(lib, game, 'hero').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(MigrationDeferred)
    expect((error as MigrationDeferred).differences.map((d) => [d.motion, d.against])).toEqual([['기준그림-w', 'assets/characters/hero/07-directions/w.aseprite']])
  })

  it('names a key pose picture the way the bundle does (NFC, any-case .png), and refuses a path the import would refuse', async () => {
    const lib = await tempLibrary()
    const nfd = 'references/걷기.png'.normalize('NFD')
    const { game } = await gameCopy({
      layout: async (motions, dir) => {
        motions.walk.keyPoses = { ...keyPoses, file: nfd }
        await writeFile(join(dir, nfd), await readFile(fixture('linked-2.png')))
      }
    })
    const result = await migrateRegistered(lib, game, 'hero')
    const bundle = libraryPaths.export(lib.root, result.assetId)
    const exportJson = JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8')) as { files: Record<string, string> }
    const { motions } = JSON.parse(await readFile(join(bundle, 'asset.json'), 'utf8')) as { motions: Motions }
    const nfc = 'references/걷기.png'.normalize('NFC')
    expect(motions.walk.keyPoses).toEqual({ ...keyPoses, file: nfc })
    expect(exportJson.files[nfc]).toBe(sha256(await readFile(fixture('linked-2.png'))))

    const upper = await gameCopy({
      layout: async (motions, dir) => {
        motions.walk.keyPoses = { ...keyPoses, file: 'references/Pose.PNG' }
        await writeFile(join(dir, 'references', 'Pose.PNG'), await readFile(fixture('linked-2.png')))
      }
    })
    const upperLib = await tempLibrary()
    const upperResult = await migrateRegistered(upperLib, upper.game, 'hero')
    const upperFiles = (JSON.parse(await readFile(join(libraryPaths.export(upperLib.root, upperResult.assetId), 'export.json'), 'utf8')) as { files: Record<string, string> }).files
    expect(upperFiles['references/Pose.PNG']).toBe(sha256(await readFile(fixture('linked-2.png'))))

    const bad = await gameCopy({
      layout: async (motions, dir) => {
        motions.walk.keyPoses = { ...keyPoses, file: 'references/a:b.png' }
        await writeFile(join(dir, 'references', 'a:b.png'), await readFile(fixture('linked-2.png')))
      }
    })
    const other = await tempLibrary()
    await expect(migrateRegistered(other, bad.game, 'hero')).rejects.toThrow('묶음에 넣을 수 없는 경로입니다(references/a:b.png)')
    expect(await listAssetIds(other)).toEqual([])
    expect(await exists(lockFile(bad.game))).toBe(false)
  })

  it('writes no lock when a game picture is saved while the migration runs', async () => {
    const lib = await tempLibrary()
    const { game, dir } = await gameCopy()
    const error = await migrateRegistered(lib, game, 'hero', {
      beforeLock: async () => {
        const sheetPng = decodePng(await readFile(join(dir, 'walk.png')))
        setPixel(sheetPng, 0, 0, '#123456')
        await writeFile(join(dir, 'walk.png'), encodePng(sheetPng))
      }
    }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(MigrationDeferred)
    expect((error as MigrationDeferred).differences).toEqual([
      { motion: 'walk.png', frame: null, against: 'assets/characters/hero/walk.png', text: '이전하는 동안 게임 파일이 바뀌었습니다' }
    ])
    expect(await exists(lockFile(game))).toBe(false)
  })

  it('defers when a frame time differs from the hand edit', async () => {
    const lib = await tempLibrary()
    const { game } = await gameCopy({ durations: [1, 2] })
    const error = await migrateRegistered(lib, game, 'hero').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(MigrationDeferred)
    expect((error as MigrationDeferred).differences.map((d) => d.text)).toEqual(expect.arrayContaining([expect.stringContaining('시간이 다릅니다(게임 1ms')]))
    await expect(readFile(join(game, 'art', 'make', 'hero', LOCK_FILE))).rejects.toThrow()
  })
})

describe('game profile read (plan 5-5)', () => {
  const profile = {
    schemaVersion: 1, gameId: 'game-1', version: 1, view: 'side', tileSize: null, referenceHeight: null, palette: null, style: null,
    characters: [], items: [{ name: '검', file: 'sword.png', grip: { x: 1, y: 2 } }]
  }

  it('copies the reference items with their grip into the asset, and tells when the library profile changes', async () => {
    const lib = await tempLibrary()
    const sword = blankImage(3, 3)
    setPixel(sword, 1, 1, '#aa3300')
    await writeFile(join(lib.root, 'profiles', 'sword.png'), encodePng(sword))
    await writeJsonAtomic(join(lib.root, 'profiles', 'game-1.json'), profile)
    const { asset } = await createCharacter(lib.root, { name: '검사', request: '검을 든 검사', gameId: 'game-1' })

    const spec = await readCharacterSpec(asset)
    expect(spec.items).toEqual([{ name: '검', blob: { hash: sha256(encodePng(sword)), ext: 'png' }, grip: { x: 1, y: 2 } }])
    expect(await asset.blobs.has(spec.items?.[0].blob ?? { hash: '', ext: 'png' })).toBe(true)
    expect(profileText(await profileState(lib, asset.meta.profile))).toBe('게임 프로필 이름 없는 게임 · game-1 1판')

    await writeJsonAtomic(join(lib.root, 'profiles', 'game-1.json'), {
      ...profile, folderName: '검사의 여정', version: 2, camera: 'side', items: [{ name: '검', file: 'game-1/v2/items/sword.png', grip: { x: 1, y: 2 } }]
    })
    expect((await summarizeAssets(lib))[0].profileText).toBe('게임 프로필 검사의 여정 1판')
    expect((await assetGameState(lib, asset.meta.assetId)).profile).toMatchObject({ changed: false })
    await writeJsonAtomic(join(lib.root, 'profiles', 'game-1.json'), { ...profile, version: 3, referenceHeight: 56 })
    expect(await profileState(lib, asset.meta.profile)).toEqual({ state: 'changed', gameId: 'game-1', from: 1, to: 3 })
    const [row] = await summarizeAssets(lib)
    expect((await assetGameState(lib, asset.meta.assetId)).profile).toMatchObject({ changed: true })
    expect(row.profileText).toBe('게임 프로필 이름 없는 게임 · game-1이 1판에서 3판으로 바뀜 · 이 에셋은 1판 기준')

    await writeFile(join(lib.root, 'profiles', 'game-1.json'), '{')
    expect((await profileState(lib, asset.meta.profile)).state).toBe('unreadable')
    expect(await profileState(lib, null)).toEqual({ state: 'none' })
  })

  it('M42: a profile game-workbench wrote with the game name shows the name, not the uuid ID', async () => {
    const lib = await tempLibrary()
    const id = 'f5a44689-0c1e-4d2b-9a7f-1b2c3d4e5f60'
    await writeJsonAtomic(join(lib.root, 'profiles', `${id}.json`), { ...profile, gameId: id, name: '잉걸 광부', items: [] })
    expect((await listProfiles(lib)).map(({ name }) => name)).toEqual(['잉걸 광부'])
    const { asset } = await createCharacter(lib.root, { name: '광부', request: '곡괭이를 든 광부', gameId: id })
    expect(profileText(await profileState(lib, asset.meta.profile))).toBe('게임 프로필 잉걸 광부 1판')
    await writeJsonAtomic(join(lib.root, 'profiles', `${id}.json`), { ...profile, gameId: id, name: '잉걸 광부', items: [], version: 2, referenceHeight: 56 })
    expect(profileText(await profileState(lib, asset.meta.profile))).toBe('게임 프로필 잉걸 광부가 1판에서 2판으로 바뀜 · 이 에셋은 1판 기준')
  })

  it('warns when the camera changes within the same broad view', async () => {
    const lib = await tempLibrary()
    const path = join(lib.root, 'profiles', 'game-1.json')
    const quarter = { ...profile, view: 'top', camera: 'quarter', items: [] }
    await writeJsonAtomic(path, quarter)
    const { asset } = await createCharacter(lib.root, { name: '검사', request: '검을 든 검사', gameId: 'game-1' })
    expect((await assetGameState(lib, asset.meta.assetId)).profile).toMatchObject({ changed: false })
    await writeJsonAtomic(path, { ...quarter, version: 2, camera: 'top-down' })
    expect((await assetGameState(lib, asset.meta.assetId)).profile).toMatchObject({ changed: true })
  })
})
