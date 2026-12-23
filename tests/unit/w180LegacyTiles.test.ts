import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { tilesetComposed } from '../../src/core/kinds/tileReferences'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { acceptPixelStage, openStage, prepareDesignRun, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { acceptEdgeResult, askEdge } from '../../src/core/stages/edgePieces'
import { rebuildTileset } from '../../src/core/stages/rebuildTileset'
import { createKindAsset } from '../../src/core/stages/kinds'
import { versionRef } from '../../src/core/stages/state'
import { pixelDocument, reference } from '../../src/core/stages/pictures'
import type { TileKindSettings } from '../../src/shared/tileKinds'
import { requirePrereqs } from '../testPrereqs'
import { tempDir, tempLibrary } from './helpers'

requirePrereqs('python')
const pythonPath = process.env.AIXEL_TEST_PYTHON
// PNGs exported by cabb533c from the same legacy fixtures.
const priorExport = {
  material: '0362223204bc7c5cecc65226e74cc969bbd60a2c91deb66843c439b496864d83',
  tileset: 'd8d26f3aef2c9943dee437258b0703dc2a8647d651116e8a1b7f31dea19cff4f'
}
const colors = ['#34343b', '#82737b', '#b19d89']

async function snapshot(dir: string) {
  const files = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((file) => file.isFile())
  return Object.fromEntries(await Promise.all(files.map(async (file) => {
    const path = join(file.parentPath, file.name)
    return [path.slice(dir.length + 1), await readFile(path)]
  })))
}

it.each(['material', 'tileset'] as const)('옛 %s 확정판의 열기, 다시 마무리와 내보내기는 같은 바이트를 쓴다', async (kind) => {
  const lib = await tempLibrary()
  const settings: TileKindSettings = kind === 'material'
    ? { kind, material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } }
    : { kind, tileset: { tileSize: 16, view: 'top-down', layout: 16, upper: { source: 'words', description: '돌' }, lower: { source: 'empty' } } }
  const { asset } = await createKindAsset({ root: lib.root, name: kind, request: kind, gameId: null, settings })
  const metaPath = join(asset.dir, 'meta.json')
  const meta = JSON.parse(await readFile(metaPath, 'utf8'))
  delete meta.nativeTiles
  await writeFile(metaPath, JSON.stringify(meta))
  const tile = blankImage(16, 16)
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(tile, x, y, colors[(Math.floor(x / 4) + Math.floor(y / 4)) % 3])
  const image = settings.kind === 'material' ? tile : tilesetComposed(settings.tileset, tile, blankImage(16, 16)).image
  const document = pixelDocument(image.width, image.height, colors, await asset.blobs.put(encodePng(image), 'png'))
  if (kind === 'material') {
    const swatch = blankImage(32, 32)
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) setPixel(swatch, x, y, colors[(Math.floor(x / 4) + Math.floor(y / 4)) % 3])
    document.layers.push(reference('swatch', 'swatch', await asset.blobs.put(encodePng(swatch), 'png'), false))
  }
  const touch = new StageStore(asset, '04-touch')
  if (kind === 'material') {
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    await pixel.createDraft(document, 'human')
    const original = versionRef(asset, await pixel.commitVersion('human'))
    const clean = new StageStore<PixelDocument>(asset, '03-clean')
    await clean.createDraft(document, 'human', { inputs: [original], startedFrom: original })
    const cleaned = versionRef(asset, await clean.commitVersion('human'))
    await touch.createDraft(document, 'human', { inputs: [cleaned], startedFrom: cleaned })
  } else {
    await touch.createDraft(document, 'human')
  }
  await touch.commitVersion('human')
  const target = { root: lib.root, assetId: asset.meta.assetId, stageId: `05-${kind}` }
  const stage = new StageStore<PixelDocument>(asset, target.stageId)
  const finish = async (seenDraftHash: string | null) => {
    const prepared = await prepareStageRun({
      target, worker: { type: 'app', job: 'script', name: '마무리' }, seenDraftHash,
      task: seenDraftHash ? { kind: 'redo', redo: { kind: 'restart', reason: null } } : { kind: 'stage' }
    }, { pythonPath })
    const result = await runPixelStage(prepared, await tempDir())
    await acceptPixelStage(prepared, result, seenDraftHash ? 'refinish' : 'finish')
    return result.document
  }
  const first = await finish(null)
  await stage.commitVersion('human')
  const confirmed = (await stage.latestVersion())!
  const before = await snapshot(asset.dir)
  expect((await openStage(target)).draft?.documentHash).toBe(confirmed.documentHash)
  expect(await snapshot(asset.dir)).toEqual(before)

  if (kind === 'tileset') {
    const message = '같은 재질과 설정으로 새 타일셋을 만들어 주세요.'
    for (const stageId of ['01-design', '02-pixel']) {
      await expect(prepareStageRun({ target: { ...target, stageId },
        worker: { type: 'app', job: 'script', name: '다시 실행' }, task: { kind: 'stage' }, seenDraftHash: null
      }, { pythonPath })).rejects.toThrow(message)
    }
    const design = { ...target, stageId: '01-design' }
    await expect(askEdge(design, 2, '경계')).rejects.toThrow(message)
    await expect(prepareStageRun({
      target: design, worker: { type: 'app', job: 'script', name: '다시 실행' }, seenDraftHash: null,
      task: { kind: 'redo', redo: { kind: 'painted', reason: '막힌 조각만 다시', cells: [{ x: 0, y: 0 }] } }
    }, { pythonPath })).rejects.toThrow(message)
    await expect(acceptEdgeResult(design, 'edge', { pythonPath })).rejects.toThrow(message)
    await expect(rebuildTileset(target, { pythonPath })).rejects.toThrow(message)
    expect(await snapshot(asset.dir)).toEqual(before)
  }

  const bundle = join(lib.root, 'exports', asset.meta.assetId)
  await sendToGame(lib, asset.meta.assetId, confirmed.version, { resourceRoot: process.cwd(), pythonPath })
  const pixels = await readFile(join(bundle, 'tiles.png'))
  expect(createHash('sha256').update(pixels).digest('hex')).toBe(priorExport[kind])
  expect(await finish(confirmed.documentHash)).toEqual(first)
  const repeated = await stage.commitVersion('human')
  await sendToGame(lib, asset.meta.assetId, repeated.version, { resourceRoot: process.cwd(), pythonPath })
  expect(await readFile(join(bundle, 'tiles.png'))).toEqual(pixels)
})

it.each([
  { patterned: true, withInside: true, filename: 'confirmed-material.png' },
  { patterned: false, withInside: true, filename: 'confirmed-inside.png' },
  { patterned: false, withInside: false, filename: 'confirmed-material.png' }
])('옛 재질을 다시 그릴 때 $filename을 참고로 보낸다 (무늬 $patterned, 속 조각 $withInside)', async ({ patterned, withInside, filename }) => {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: '돌', request: '돌', gameId: null,
    settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } } })
  const metaPath = join(asset.dir, 'meta.json')
  const meta = JSON.parse(await readFile(metaPath, 'utf8'))
  delete meta.nativeTiles
  await writeFile(metaPath, JSON.stringify(meta))

  const base = blankImage(16, 16)
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(base, x, y, colors[patterned && y >= 8 ? 1 : 0])
  const basePng = encodePng(base)
  const document = pixelDocument(16, 16, colors, await asset.blobs.put(basePng, 'png'))
  const inside = blankImage(32, 16)
  for (let y = 0; y < 16; y++) for (let x = 0; x < 32; x++) setPixel(inside, x, y, colors[x >= 16 ? 1 : 2])
  const insidePng = encodePng(inside)
  if (withInside) {
    const picture = await asset.blobs.put(insidePng, 'png')
    const deep = await asset.blobs.put(basePng, 'png')
    document.finish = {
      kind: 'material', route: 'drafts', swatch: null,
      terrainPack: {
        weights: [100],
        pictures: [
          { id: 'deep', name: '깊은 돌', picture: { hash: deep.hash, ext: 'png' }, rule: { place: 'inside', depth: 'deep', cells: [1, 1], offset: [0, 0], chance: 100 } },
          { id: 'inside', name: '속 돌', picture: { hash: picture.hash, ext: 'png' }, rule: { place: 'inside', cells: [2, 1], offset: [0, 0], chance: 100 } }
        ]
      }
    }
  }
  const finish = new StageStore<PixelDocument>(asset, '05-material')
  await finish.createDraft(document, 'human')
  await finish.commitVersion('human')
  const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
  const prepared = await prepareStageRun({
    target, worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } },
    task: { kind: 'stage', design: { count: 1 } }, seenDraftHash: null
  }, { pythonPath })
  const before = await snapshot(asset.dir)
  const folder = await tempDir()
  const plan = await prepareDesignRun(prepared, folder)
  const referencePath = join(folder, filename)
  expect(plan.images).toContain(referencePath)
  expect(plan.prompt).toContain(`Use ${filename} as the reference for this material.`)
  expect(await readFile(referencePath)).toEqual(Buffer.from(filename === 'confirmed-inside.png' ? insidePng : basePng))
  expect(await snapshot(asset.dir)).toEqual(before)
})
