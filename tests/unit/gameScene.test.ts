import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createPalette, savePalette } from '../../src/core/palette'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { gameScene } from '../../src/core/scene'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages/character'
import { readKindPixelization } from '../../src/core/stages/kindPixelization'
import { createKindAsset, pictureStageOf } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { hitOffset } from '../../src/shared/effectStage'
import { itemScene, scenePrompt } from '../../src/shared/gameScene'
import { DARK, RED, tempLibrary } from './helpers'

it('uses the visible hero height and scene colors without editing the profile or earlier requests', async () => {
  const { root } = await tempLibrary()
  const file = join(root, 'profiles', 'game.json')
  await writeJsonAtomic(file, {
    schemaVersion: 1, gameId: 'game', version: 1, view: 'side', screenHeight: 270, tileSize: null,
    palette: [DARK, RED], referenceHeight: 64, characters: [{ name: '톨', file: 'tol.png' }], items: []
  })
  const before = await readFile(file)
  const hero = blankImage(16, 64)
  for (let y = 8; y < 56; y++) setPixel(hero, 8, y, RED)
  await writeFile(join(root, 'profiles', 'tol.png'), encodePng(hero))
  const first = await gameScene(root, 'game')
  expect(first.screen).toEqual({ width: 480, height: 270 })
  expect(first.snapshot).toMatchObject({ height: 48, colors: [RED], light: 'upperLeft' })
  await gameScene(root, 'game', { light: 'right' })
  expect(JSON.parse(await readFile(join(root, 'scenes/game.json'), 'utf8'))).toEqual({
    background: null, floor: null, hero: null, light: 'right'
  })
  const { snapshot } = await gameScene(root, 'game')
  const defaults = { scene: snapshot, palette: [DARK, RED] }
  expect(scenePrompt('prop', defaults)).toContain('오른쪽에서')
  expect(scenePrompt('character', defaults)).toContain('위에서')
  expect(scenePrompt('item', { ...defaults, scene: first.snapshot })).toContain('왼쪽 위에서')
  expect(scenePrompt('item', { palette: [DARK] })).toBe('')
  expect(await readFile(file)).toEqual(before)
})

it('starts with the only player at game scale and keeps a manual choice', async () => {
  const { root } = await tempLibrary()
  const dir = join(root, 'profiles')
  const image = blankImage(16, 48)
  for (let y = 8; y < 40; y++) for (let x = 2; x < 14; x++) setPixel(image, x, y, RED)
  const other = { name: '구름', file: 'other.png' }
  const player = { name: '도토리', file: 'tol.png', player: true, gameScale: 1.5 }
  for (const { file } of [other, player]) await writeFile(join(dir, file), encodePng(image))
  const profile = { schemaVersion: 1, gameId: 'game', version: 1, view: 'side', tileSize: null,
    palette: null, referenceHeight: 64, characters: [other, player], items: [] }
  await writeJsonAtomic(join(dir, 'game.json'), profile)
  const first = await gameScene(root, 'game')
  expect(first.snapshot).toMatchObject({ hero: 'profile:tol.png', height: 48 })
  expect(first.pictures.hero).toMatchObject({ width: 18, height: 48 })
  expect(scenePrompt('prop', { scene: first.snapshot, palette: null })).toContain('48px')
  await gameScene(root, 'game', { hero: 'profile:other.png' })
  expect((await gameScene(root, 'game')).snapshot).toMatchObject({ hero: 'profile:other.png', height: 32 })
  await writeJsonAtomic(join(dir, 'game.json'), { ...profile, characters: [{ ...other, player: true }, player] })
  expect((await gameScene(root, 'game', { hero: null })).snapshot.hero).toBeNull()
})

it.each([[1.5, 32, 48], [0.5, 31, 16], [1, 32, 32]])('compares held items before applying game scale %s', async (gameScale, height, gameHeight) => {
  const { root } = await tempLibrary()
  const dir = join(root, 'profiles')
  const image = blankImage(16, 48)
  for (let y = 8; y < 8 + height; y++) for (let x = 2; x < 13; x++) setPixel(image, x, y, RED)
  await writeFile(join(dir, 'hero.png'), encodePng(image))
  await writeJsonAtomic(join(dir, 'game.json'), {
    schemaVersion: 1, gameId: 'game', version: 1, view: 'side', tileSize: null, palette: null,
    referenceHeight: 64, characters: [{ name: '나래', file: 'hero.png', player: true, gameScale }], items: []
  })
  const scene = await gameScene(root, 'game')
  for (const held of [true, false]) {
    const preview = itemScene(scene, held)
    const expected = held ? height : gameHeight
    expect(preview.pictures.hero).toMatchObject({ width: held ? 11 : Math.round(11 * gameScale), height: expected })
    const item = { size: 16, held, madeFor: null } as const
    const { asset, defaults } = await createKindAsset({ root, gameId: 'game', name: held ? '횃불' : '물약', request: '작은 불꽃',
      scene: preview.snapshot, settings: { kind: 'item', item } })
    expect(scenePrompt('item', defaults)).toContain(`${expected}px`)
    const changed = await readKindPixelization(asset, { ...item, held: !held })
    expect(scenePrompt('item', changed!.defaults)).toContain(`${held ? gameHeight : height}px`)
  }
  expect(scenePrompt('prop', { scene: scene.snapshot, palette: null })).toContain(`${gameHeight}px`)
})

it('keeps following new confirmations after a light change until a hero is chosen', async () => {
  const { root } = await tempLibrary('game')
  const confirm = async (name: string) => {
    const { asset } = await createCharacter(root, { name, request: name, gameId: 'game' })
    const store = new StageStore(asset, await pictureStageOf(asset))
    const image = blankImage(16, 16)
    setPixel(image, 8, 8, RED)
    const doc = pixelDocument(16, 16, [DARK, RED], await asset.blobs.put(encodePng(image), 'png'))
    await store.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    await store.commitVersion('human')
    return asset.meta.assetId
  }
  const first = await confirm('하나')
  expect((await gameScene(root, 'game', { light: 'right' })).snapshot.hero).toBe(first)
  const second = await confirm('둘')
  expect((await gameScene(root, 'game')).snapshot.hero).toBe(second)
  await gameScene(root, 'game', { hero: first })
  expect((await gameScene(root, 'game', { light: 'top' })).snapshot.hero).toBe(first)
})

it('places the hit on the selected character and falls back to the scene hero', () => {
  expect(hitOffset({ heightCells: 96 }, 48)).toBe(53)
  expect(hitOffset(null, 48)).toBe(26)
})

it('uses the 64px model when the game has no character', async () => {
  const { root } = await tempLibrary('game')
  const scene = await gameScene(root, 'game')
  expect(scene.snapshot).toMatchObject({ hero: null, height: 64 })
  expect(scene.pictures.hero).toBeNull()
})

it('opens defaults on corrupt scene data and backs it up only on a user change', async () => {
  const { root } = await tempLibrary('game')
  const dir = join(root, 'scenes')
  const file = join(dir, 'game.json')
  await mkdir(dir, { recursive: true })
  await writeFile(file, '{bad')
  const scene = await gameScene(root, 'game')
  expect(scene.warning).toContain('기본 장면')
  expect(scene.snapshot.light).toBe('upperLeft')
  expect(await readdir(dir)).toEqual(['game.json'])
  await gameScene(root, 'game', { light: 'left' })
  const backup = (await readdir(dir)).find(name => name.startsWith('game.json.broken-'))
  expect(await readFile(join(dir, backup!), 'utf8')).toBe('{bad')
  expect((await gameScene(root, 'game')).snapshot.light).toBe('left')
})

it('keeps a legacy hero across profile versions but asks again after removal', async () => {
  const { root } = await tempLibrary()
  const dir = join(root, 'profiles')
  const hero = blankImage(2, 2)
  setPixel(hero, 0, 0, RED)
  await mkdir(join(dir, 'game/v3/characters'), { recursive: true })
  const characters = ['tol', 'other'].map(name => ({ name, file: 'game/v3/characters/' + name + '.png' }))
  for (const entry of characters) await writeFile(join(dir, entry.file), encodePng(hero))
  const profile = { schemaVersion: 1, gameId: 'game', version: 3, view: 'side', tileSize: null,
    palette: null, referenceHeight: null, characters, items: [] }
  await writeJsonAtomic(join(dir, 'game.json'), profile)
  expect((await gameScene(root, 'game')).snapshot.hero).toBeNull()
  await writeJsonAtomic(join(root, 'scenes/game.json'), { hero: 'profile:game/v2/characters/tol.png', floor: null, background: null, light: 'left' })
  expect((await gameScene(root, 'game')).snapshot.hero).toBe('profile:game/characters/tol.png')
  await writeJsonAtomic(join(dir, 'game.json'), { ...profile, characters: characters.slice(1) })
  expect((await gameScene(root, 'game')).snapshot.hero).toBeNull()
  await gameScene(root, 'game', { light: 'right' })
  expect(JSON.parse(await readFile(join(root, 'scenes/game.json'), 'utf8')).hero).toBe('profile:game/v2/characters/tol.png')
  expect((await gameScene(root, 'game')).snapshot.hero).toBeNull()
})

it('uses the palette version in the profile and reports a missing version', async () => {
  const lib = await tempLibrary()
  const { paletteId } = await createPalette(lib, '색', [DARK, RED])
  await savePalette(lib, paletteId, { name: '색', colors: [DARK, '#ffffff'] })
  const dir = join(lib.root, 'profiles')
  const hero = blankImage(2, 2)
  setPixel(hero, 0, 0, RED)
  await writeFile(join(dir, 'tol.png'), encodePng(hero))
  const save = (version: number) => writeJsonAtomic(join(dir, 'game.json'), {
    schemaVersion: 1, gameId: 'game', version: 1, view: 'side', tileSize: null, palette: null, paletteRef: { paletteId, version },
    referenceHeight: null, characters: [{ name: '톨', file: 'tol.png' }], items: []
  })
  await save(1)
  expect((await gameScene(lib.root, 'game')).snapshot.colors).toEqual([RED])
  await save(9)
  expect((await gameScene(lib.root, 'game')).warning).toContain('9판')
})
