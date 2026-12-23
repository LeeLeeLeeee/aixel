import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { writeExportBundle, type ExportJson } from '../../src/core/exportBundle'
import { writeJsonAtomic } from '../../src/core/fsx'
import { gameExportDir } from '../../src/core/gameExport'
import { createLibrary, libraryPaths, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { assetGameState, sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { gwFile, requirePrereqs } from '../testPrereqs'

const { gw } = requirePrereqs('gw', 'python')
const GW_IMPORT = gwFile(gw ?? '', 'app/src/main/assets/aixelImport.ts')
const GW_LIBRARY = gwFile(gw ?? '', 'app/src/main/aixel/library.ts')

let folder: string
let lib: Library
beforeEach(async () => {
  registerBuiltinMethods()
  folder = await mkdtemp(join(tmpdir(), 'aixel-w154-send-'))
  lib = await createLibrary(join(folder, 'lib'), '보내기')
  for (const gameId of ['first', 'second']) await writeJsonAtomic(join(libraryPaths.profiles(lib.root), `${gameId}.json`), {
    schemaVersion: 1, gameId, name: gameId, version: gameId === 'first' ? 1 : 3, view: 'side', camera: 'side', referenceHeight: 32,
    tileSize: { width: 16, height: 16 }, palette: null, style: null, characters: [], items: []
  })
})
afterEach(() => rm(folder, { recursive: true, force: true }))

async function prop(gameId: string | null): Promise<string> {
  const { asset } = await createKindAsset({ root: lib.root, name: '묘비', request: '묘비', gameId, settings: { kind: 'prop', prop: {
    footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'side', light: null, exitFrame: false } } })
  const image = blankImage(16, 16)
  for (let y = 4; y < 16; y++) for (let x = 4; x < 12; x++) setPixel(image, x, y, '#c0602e')
  const doc = { ...pixelDocument(16, 16, ['#c0602e'], await asset.blobs.put(encodePng(image), 'png')),
    finish: { kind: 'prop' as const, anchor: { x: 8, y: 15 }, collision: { x: 4, y: 10, width: 8, height: 6 }, light: null } }
  const stage = new StageStore<PixelDocument>(asset, '05-prop')
  await stage.createDraft(doc, 'human')
  await stage.commitVersion('human')
  return asset.meta.assetId
}
const options = { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON ?? 'python3' }
const bundle = async (id: string, gameId?: string) =>
  JSON.parse(await readFile(join(gameExportDir(lib.root, id, gameId), 'export.json'), 'utf8')) as ExportJson
const confirmAgain = async (id: string) => {
  const stage = new StageStore<PixelDocument>(await openAsset(lib, id), '05-prop')
  const { document } = (await stage.latestVersion())!
  if (document.finish?.kind !== 'prop') throw new Error('소품 마무리가 없습니다')
  await stage.replaceDraft({ ...document, finish: { ...document.finish, anchor: { x: document.finish.anchor.x - 1, y: 15 } } }, 'human', { inputs: [], startedFrom: null }, await stage.readDraft())
  await stage.commitVersion('human')
}

it('소품을 다른 게임에 보내면 그 게임의 폴더에 따로 내고 처음 게임의 묶음은 그대로 둔다', async () => {
  const id = await prop('first')
  await sendToGame(lib, id, 1, options)
  const first = await readFile(join(gameExportDir(lib.root, id), 'export.json'), 'utf8')
  expect(JSON.parse(first)).toMatchObject({ exportVersion: 1, profile: { gameId: 'first', version: 1 } })
  expect(JSON.parse(first)).not.toHaveProperty('targetProfile')
  await expect(sendToGame(lib, id, 1, { ...options, exportGameId: 'first' })).rejects.toThrow('이미 게임에 보냈습니다')

  expect(await sendToGame(lib, id, 1, { ...options, exportGameId: 'second' })).toMatchObject({ exportVersion: 2 })
  expect(await bundle(id, 'second')).toMatchObject({ exportVersion: 2, profile: { gameId: 'first', version: 1 }, targetProfile: { gameId: 'second', version: 3 } })
  expect(await readFile(join(gameExportDir(lib.root, id), 'export.json'), 'utf8')).toBe(first)
  expect(await assetGameState(lib, id)).toMatchObject({ exported: { exportVersion: 1 }, sentTo: ['second'] })
  await expect(sendToGame(lib, id, 1, { ...options, exportGameId: 'second' })).rejects.toThrow('이미 게임에 보냈습니다')

  await confirmAgain(id)
  expect(await assetGameState(lib, id)).not.toHaveProperty('sentTo')
  expect(await sendToGame(lib, id, 2, options)).toMatchObject({ exportVersion: 3 })
  expect(await bundle(id, 'second')).toMatchObject({ exportVersion: 2 })
  expect(await sendToGame(lib, id, 2, { ...options, exportGameId: 'second' })).toMatchObject({ exportVersion: 4 })
  expect(await bundle(id)).toMatchObject({ exportVersion: 3 })
})

it('처음 보내는 게임이 다른 게임이어도 만든 게임에 보낸 것으로 치지 않는다', async () => {
  const id = await prop('first')
  await sendToGame(lib, id, 1, { ...options, exportGameId: 'second' })
  expect(await assetGameState(lib, id)).toMatchObject({ exported: null, sentTo: ['second'] })
  expect(await sendToGame(lib, id, 1, options)).toMatchObject({ exportVersion: 2 })
})

it('사라진 게임으로는 보내지 않고 앞서 보낸 묶음을 남긴다', async () => {
  const id = await prop('first')
  await sendToGame(lib, id, 1, options)
  await rm(join(libraryPaths.profiles(lib.root), 'second.json'))
  await expect(sendToGame(lib, id, 1, { ...options, exportGameId: 'second' })).rejects.toThrow()
  expect(await bundle(id)).toMatchObject({ exportVersion: 1, profile: { gameId: 'first' } })
})

it('공개한 뒤 멈춘 보내기는 그 게임의 번호로 이어 간다', async () => {
  const id = await prop('first')
  await expect(writeExportBundle(lib, id, { ...options, exportGameId: 'second', afterPublish: async () => { throw new Error('멈춤') } })).rejects.toThrow('멈춤')
  expect(await assetGameState(lib, id)).toMatchObject({ exported: null, sentTo: ['second'] })
  expect(await sendToGame(lib, id, 1, options)).toMatchObject({ exportVersion: 2 })
  expect(await assetGameState(lib, id)).toMatchObject({ exported: { exportVersion: 2 }, sentTo: ['second'] })
})

it('게임 없이 만든 소품은 모든 게임이 받으므로 지금 폴더에 낸다', async () => {
  const id = await prop(null)
  await sendToGame(lib, id, 1, { ...options, exportGameId: 'second' })
  expect((await bundle(id)).profile).toBeNull()
})

it.skipIf(!gw)('두 게임에 번갈아 보낸 소품을 game-workbench의 두 게임이 각각 목록에 보이고 설치하고 갱신한다', async () => {
  type Receiver = { id: string; aixelLibrary: string }
  const { planAixelImport, applyAixelImport } = await import(/* @vite-ignore */ GW_IMPORT) as {
    planAixelImport: (bundle: string, game: string, receiver: Receiver) => { planHash: string; why: string | null }
    applyAixelImport: (game: string, request: { bundle: string; planHash: string; answers: object }, changed: undefined, receiver: Receiver) => { status: string; dir: string; to: number }
  }
  const { readLibraryView } = await import(/* @vite-ignore */ GW_LIBRARY) as {
    readLibraryView: (game: { path: string; aixelLibrary: string }, options: { gameId: string }) => {
      entries: { status: string; bundle: string; source: { exportVersion: number } }[]; otherProfiles: unknown[] }
  }
  const id = await prop('first')
  const path = (gameId: string) => join(folder, `game-${gameId}`)
  for (const gameId of ['first', 'second']) {
    await mkdir(path(gameId))
    await writeFile(join(path(gameId), 'project.godot'), '')
  }
  const view = (gameId: string) => readLibraryView({ path: path(gameId), aixelLibrary: lib.root }, { gameId })
  const install = (gameId: string) => {
    const receiver = { id: gameId, aixelLibrary: lib.root }
    const { bundle } = view(gameId).entries[0]
    return applyAixelImport(path(gameId), { bundle, planHash: planAixelImport(bundle, path(gameId), receiver).planHash, answers: {} }, undefined, receiver)
  }
  await sendToGame(lib, id, 1, options)
  await sendToGame(lib, id, 1, { ...options, exportGameId: 'second' })
  expect(view('first')).toMatchObject({ entries: [{ status: 'new', source: { exportVersion: 1 } }], otherProfiles: [] })
  expect(view('second')).toMatchObject({ entries: [{ status: 'new', source: { exportVersion: 2 } }], otherProfiles: [] })
  const first = install('first')
  const second = install('second')
  expect([first, second]).toMatchObject([{ status: 'installed', to: 1 }, { status: 'installed', to: 2 }])

  await confirmAgain(id)
  await sendToGame(lib, id, 2, { ...options, exportGameId: 'second' })
  expect(view('first').entries).toMatchObject([{ status: 'same', source: { exportVersion: 1 } }])
  expect(view('second').entries).toMatchObject([{ status: 'newer', source: { exportVersion: 3 } }])
  expect(install('second')).toMatchObject({ status: 'updated', to: 3, dir: second.dir })
  await sendToGame(lib, id, 2, options)
  expect(view('second').entries).toMatchObject([{ status: 'same', source: { exportVersion: 3 } }])
  expect(install('first')).toMatchObject({ status: 'updated', to: 4, dir: first.dir })
}, 30_000)
