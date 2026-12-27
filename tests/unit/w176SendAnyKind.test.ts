import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { AssetHandle } from '../../src/core/asset'
import type { ExportJson } from '../../src/core/exportBundle'
import { writeJsonAtomic } from '../../src/core/fsx'
import { gameExportDir } from '../../src/core/gameExport'
import { libraryPaths, type Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { assetGameState, sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { TILESET_FINISH_STAGE } from '../../src/shared/tileKinds'
import { gwFile, requirePrereqs } from '../testPrereqs'
import { tempLibrary } from './helpers'

const { gw } = requirePrereqs('gw', 'python')
const GW_IMPORT = gwFile(gw ?? '', 'app/src/main/assets/aixelImport.ts')
const GW_LIBRARY = gwFile(gw ?? '', 'app/src/main/aixel/library.ts')
const options = { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON ?? 'python3' }

async function twoGames(camera: 'side' | 'quarter'): Promise<Library> {
  const lib = await tempLibrary()
  for (const gameId of ['first', 'second']) await writeJsonAtomic(join(libraryPaths.profiles(lib.root), `${gameId}.json`), {
    schemaVersion: 1, gameId, name: gameId, version: gameId === 'first' ? 1 : 3, view: camera === 'side' ? 'side' : 'top', camera, referenceHeight: 32,
    ...(camera === 'quarter' && gameId === 'second' && { floorThickness: 3 }),
    tileSize: { width: 8, height: camera === 'side' ? 8 : 4 }, palette: null, style: null, characters: [], items: []
  })
  return lib
}

async function confirm(asset: AssetHandle, stageId: string, doc: PixelDocument): Promise<string> {
  const stage = new StageStore<PixelDocument>(asset, stageId)
  await stage.createDraft(doc, 'human')
  await stage.commitVersion('human')
  return asset.meta.assetId
}

async function item(lib: Library, gameId: string | null = 'first'): Promise<string> {
  const { asset } = await createKindAsset({ root: lib.root, name: '지팡이', request: '지팡이', gameId,
    settings: { kind: 'item', item: { size: 16, held: true, madeFor: null } } })
  const image = blankImage(16, 16)
  for (let i = 2; i < 14; i++) { setPixel(image, i, 8, '#c0602e'); setPixel(image, i, 9, '#602ec0') }
  return confirm(asset, '05-item', { ...pixelDocument(16, 16, ['#c0602e', '#602ec0'], await asset.blobs.put(encodePng(image), 'png')),
    finish: { kind: 'item', grip: { x: 4, y: 8 } } })
}

async function tileset(lib: Library): Promise<string> {
  const { asset } = await createKindAsset({ root: lib.root, name: '돌 바닥', request: '돌 바닥', gameId: 'first', settings: { kind: 'tileset', tileset: {
    tileSize: 8, view: 'quarter', layout: 47, upper: { source: 'words', description: '돌' }, lower: { source: 'words', description: '빈 곳' } } } })
  const png = await readFile('tests/fixtures/quarter-sides/tile.png')
  const image = decodePng(png)
  const colors = new Set<string>()
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) { const color = pixelAt(image, x, y); if (color) colors.add(color) }
  const blob = await asset.blobs.put(png, 'png')
  const frames = Array.from({ length: 48 }, (_, i) => ({ id: `f${i + 1}`, durationMs: 100 }))
  return confirm(asset, TILESET_FINISH_STAGE, { ...pixelDocument(8, 4, [...colors], blob), frames,
    layers: [{ id: 'body', name: '기준 그림', visible: true, kind: 'pixel', cels: Object.fromEntries(frames.map(({ id }) => [id, { image: blob, x: 0, y: 0, z: 0 }])) }],
    finish: { kind: 'tileset', tiles: frames.slice(0, 47).map(({ id }) => id), lower: frames[47].id, variants: { upper: [], lower: [] }, weights: null, harmonized: null } })
}

const bundle = async (lib: Library, id: string, gameId?: string) => JSON.parse(await readFile(join(gameExportDir(lib.root, id, gameId), 'export.json'), 'utf8')) as ExportJson

it.each([null, 'second'])('프로필 없는 아이템을 %s부터 보내도 기본 폴더와 게임의 보냄 기록이 섞이지 않는다', async (first) => {
  const lib = await twoGames('side')
  const id = await item(lib, null)
  const next = first ? null : 'second'
  const send = (exportGameId: string | null) => sendToGame(lib, id, 1, { ...options, exportGameId })
  await send(first)
  const saved = await bundle(lib, id, first ?? undefined)
  await send(next)
  expect(await bundle(lib, id, first ?? undefined)).toEqual(saved)
  expect((await bundle(lib, id)).targetProfile).toBeUndefined()
  expect((await bundle(lib, id, 'second')).targetProfile).toEqual({ gameId: 'second', version: 3 })
  expect((await assetGameState(lib, id)).sentTo).toEqual(['second'])
  for (const game of [first, next]) await expect(send(game)).rejects.toThrow('이미 게임에 보냈습니다')
})

it.each([['아이템', 'side', item], ['타일셋', 'quarter', tileset]] as const)('%s을 다른 게임에 보내고 그 게임에서 설치한다', async (_, camera, make) => {
  const lib = await twoGames(camera)
  const id = await make(lib)
  await sendToGame(lib, id, 1, options)
  const first = await bundle(lib, id)
  await sendToGame(lib, id, 1, { ...options, exportGameId: 'second' })
  expect(await bundle(lib, id, 'second')).toMatchObject({ exportVersion: 2, profile: { gameId: 'first' }, targetProfile: { gameId: 'second', version: 3 } })
  expect(await bundle(lib, id)).toEqual(first)
  expect(await assetGameState(lib, id)).toMatchObject({ exported: { exportVersion: 1 }, sentTo: ['second'] })
  for (const exportGameId of ['first', 'second']) await expect(sendToGame(lib, id, 1, { ...options, exportGameId })).rejects.toThrow('이미 게임에 보냈습니다')

  const { planAixelImport, applyAixelImport } = await import(/* @vite-ignore */ GW_IMPORT) as {
    planAixelImport: (bundle: string, game: string, receiver: object) => { planHash: string; why: string | null }
    applyAixelImport: (game: string, request: object, changed: undefined, receiver: object) => { status: string; to: number }
  }
  const { readLibraryView } = await import(/* @vite-ignore */ GW_LIBRARY) as {
    readLibraryView: (game: object, options: { gameId: string }) => { entries: { status: string; bundle: string }[]; otherProfiles: unknown[] }
  }
  const path = join(lib.root, '..', `game-${id}`)
  await mkdir(join(path, 'art/make'), { recursive: true })
  await writeFile(join(path, 'project.godot'), '')
  await writeFile(join(path, 'art/make/settings.json'), JSON.stringify({ view: camera, tileSize: 8 }))
  const view = readLibraryView({ path, aixelLibrary: lib.root }, { gameId: 'second' })
  expect(view).toMatchObject({ entries: [{ status: 'new' }], otherProfiles: [] })
  const receiver = { id: 'second', aixelLibrary: lib.root }
  const plan = planAixelImport(view.entries[0].bundle, path, receiver)
  expect(plan.why).toBeNull()
  expect(applyAixelImport(path, { bundle: view.entries[0].bundle, planHash: plan.planHash, answers: {} }, undefined, receiver)).toMatchObject({ status: 'installed', to: 2 })
}, 60_000)

it('쿼터뷰 타일셋의 기본 옆면은 받는 게임의 바닥 두께를 따른다', async () => {
  const lib = await twoGames('quarter')
  const id = await tileset(lib)
  await sendToGame(lib, id, 1, options)
  await sendToGame(lib, id, 1, { ...options, exportGameId: 'second' })
  const sides = async (gameId?: string) => (JSON.parse(await readFile(join(gameExportDir(lib.root, id, gameId), 'tileset.json'), 'utf8')) as { quarterSides?: object }).quarterSides
  expect(await sides()).toBeUndefined()
  expect(await sides('second')).toBeDefined()
}, 60_000)
