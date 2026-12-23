import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ExportJson } from '../../src/core/exportBundle'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, libraryPaths, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { assetGameState, sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'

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
const bundle = async (id: string) => JSON.parse(await readFile(join(libraryPaths.export(lib.root, id), 'export.json'), 'utf8')) as ExportJson

it('한 번 보낸 소품을 다른 게임에 보내고, 처음 게임의 묶음도 다시 보낸다', async () => {
  const id = await prop('first')
  await sendToGame(lib, id, 1, options)
  expect((await bundle(id)).profile).toEqual({ gameId: 'first', version: 1 })
  await expect(sendToGame(lib, id, 1, { ...options, exportGameId: 'first' })).rejects.toThrow('이미 게임에 보냈습니다')

  expect(await sendToGame(lib, id, 1, { ...options, exportGameId: 'second' })).toMatchObject({ exportVersion: 2 })
  expect((await bundle(id)).profile).toEqual({ gameId: 'second', version: 3 })
  expect((await assetGameState(lib, id)).exported).toMatchObject({ exportVersion: 2, gameId: 'second' })
  await expect(sendToGame(lib, id, 1, { ...options, exportGameId: 'second' })).rejects.toThrow('이미 게임에 보냈습니다')

  expect(await sendToGame(lib, id, 1, { ...options, exportGameId: null })).toMatchObject({ exportVersion: 3 })
  expect((await bundle(id)).profile).toEqual({ gameId: 'first', version: 1 })
})

it('사라진 게임으로는 보내지 않고 앞서 보낸 묶음을 남긴다', async () => {
  const id = await prop('first')
  await sendToGame(lib, id, 1, options)
  await rm(join(libraryPaths.profiles(lib.root), 'second.json'))
  await expect(sendToGame(lib, id, 1, { ...options, exportGameId: 'second' })).rejects.toThrow()
  expect(await bundle(id)).toMatchObject({ exportVersion: 1, profile: { gameId: 'first' } })
})

it('게임 없이 만든 소품은 모든 게임이 받으므로 묶음에 게임을 적지 않는다', async () => {
  const id = await prop(null)
  await sendToGame(lib, id, 1, { ...options, exportGameId: 'second' })
  expect((await bundle(id)).profile).toBeNull()
})
