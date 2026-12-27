import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { framePng } from '../../src/core/kinds/run'
import { exportTileFiles } from '../../src/core/kinds/tileExport'
import { createPalette } from '../../src/core/palette'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { confirmStage, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { saveTilePack } from '../../src/core/stages/runs'
import { completeTilePackCli, prepareTilePackCli } from '../../src/core/stages/tilePackRun'
import { TILE_PACK_BORDER_CHECK, tilePackParts } from '../../src/shared/tilePack'
import type { TileKindSettings } from '../../src/shared/tileKinds'
import { patternMaterial, pinMaterial } from '../fixtures/patternMaterial'
import { requirePrereqs } from '../testPrereqs'
import { stageTarget, tempDir, tempLibrary } from './helpers'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const size = 16
const colors = ['#40281c', '#6a4232']
const edge = [[0, 0], [6, 0], [15, 5], [7, 15], [0, 8]] as const

function tile(variant: boolean, innerY: number, cells = 1) {
  const picture = blankImage(size * cells, size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size * cells; x++) setPixel(picture, x, y, colors[0])
  if (variant) {
    for (const [x, y] of edge) setPixel(picture, x, y, colors[1])
    for (let x = 1; x <= 5; x++) setPixel(picture, x, innerY, colors[1])
  }
  return picture
}

it.skipIf(!pythonPath)('AI 마루의 새 바탕, 부분 재시도, 예전 확정 판에서 바깥 한 줄만 맞춘다', async () => {
  const { root } = await tempLibrary()
  const upper = await patternMaterial(root, '마루 재질', colors, size, 'side')
  const settings: TileKindSettings = { kind: 'tileset', tileset: { tileSize: size, view: 'side', layout: 16,
    upper: { source: 'asset', assetId: upper.meta.assetId }, lower: { source: 'empty' } } }
  const { asset } = await createKindAsset({ root, name: '마루 타일', request: '마루', gameId: null, settings, nativeTiles: true,
    assetInputs: [await pinMaterial(upper, 'upper')], palette: await createPalette(upper.lib, '마루', colors) })
  const target = stageTarget(asset, '05-material')
  const options = { pythonPath, resourceRoot: process.cwd(), workRoot: await tempDir() }
  const out = join(options.workRoot, 'out')
  await mkdir(out)
  await writeFile(join(out, 'layout.json'), '{"layout":"continuous"}')
  for (const { id, rule } of tilePackParts('continuous')) {
    await writeFile(join(out, `${id}.png`), encodePng(tile(/^base-[234]$/.test(id), Number(id.slice(-1)) + 2, rule?.place === 'top' ? rule.cells[0] : 1)))
  }
  const prepare = (part: string | null, seenDraftHash: string | null) => prepareStageRun({ target, seenDraftHash,
    worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }, task: { kind: 'stage', tilePack: { part } } }, options)
  const first = await prepare(null, null)
  const full = await completeTilePackCli(first, options.workRoot)
  const picture = async (doc: typeof full.document, id: string) => decodePng(await framePng(asset, doc, id))
  for (const id of ['base-2', 'base-3', 'base-4']) {
    const image = await picture(full.document, id)
    for (const [x, y] of edge) expect(pixelAt(image, x, y)).toBe(colors[0])
    expect(pixelAt(image, 1, Number(id.slice(-1)) + 2)).toBe(colors[1])
  }

  // Simulate a draft saved before automatic border matching.
  const old = structuredClone(full.document)
  const layer = old.layers.find(entry => entry.kind === 'pixel')!
  layer.cels['base-3'].image = await asset.blobs.put(encodePng(tile(true, 5)), 'png')
  await saveTilePack(first, { ...full, document: old }, 'old-pack', () => {})
  await writeFile(join(out, 'base-2.png'), encodePng(tile(true, 7)))
  const retry = await prepare('base-2', documentHash(old))
  const partial = await completeTilePackCli(retry, options.workRoot)
  const retried = await picture(partial.document, 'base-2')
  for (const [x, y] of edge) expect(pixelAt(retried, x, y)).toBe(colors[0])
  expect(pixelAt(retried, 1, 7)).toBe(colors[1])
  expect(await picture(partial.document, 'base-3')).toEqual(await picture(old, 'base-3'))
  expect(partial.document.finish).toEqual(old.finish)

  // A person's edit makes the checks stale; the app's own check judges the draft without any AI output.
  const drafts = new StageStore<typeof old>(asset, target.stageId)
  const recheck = async (cell: string | null) => {
    const draft = await drafts.readDraft()
    const edited = structuredClone(old)
    const image = tile(false, 0)
    if (cell) setPixel(image, 8, 8, cell)
    else image.data[(8 * size + 8) * 4 + 3] = 0
    const cels = edited.layers.find(entry => entry.kind === 'pixel')!.cels
    cels['base-1'].image = await asset.blobs.put(encodePng(image), 'png')
    await drafts.replaceDraft(edited, 'human', draft.origin!, draft)
    expect((await openStage(target)).confirmWhy).not.toBeNull()
    const run = await prepareStageRun({ target, worker: { type: 'app', job: 'script', name: '검사' }, task: { kind: 'check', question: '다시 검사' },
      seenDraftHash: documentHash(edited) }, options)
    await runPixelStage(run, await tempDir())
    return openStage(target)
  }
  expect((await recheck(colors[1])).confirmWhy).toBeNull()
  expect((await recheck(null)).checks?.checks.find(({ id }) => id === 'tileFinish')?.text).toContain('빈 칸 없이')
  await drafts.replaceDraft(old, 'human', (await drafts.readDraft()).origin!, await drafts.readDraft())

  // The one redrawn base is checked against base-1 like a full run. Other parts stay free to change.
  await writeFile(join(out, 'base-2.png'), encodePng(tile(false, 0)))
  await expect(completeTilePackCli(retry, options.workRoot)).rejects.toThrow('base-2 · base-1과 거의 같습니다')
  await writeFile(join(out, 'surface-2.png'), encodePng(tile(false, 0, 2.125)))
  const top = { ...retry, task: { kind: 'stage' as const, tilePack: { part: 'surface-2' } } }
  await expect(completeTilePackCli(top, options.workRoot)).rejects.toThrow('32×16 격자가 필요합니다')

  // The AI's preview mixes the depth tiles as often as the game does.
  await prepareTilePackCli(first, options.workRoot)
  const { parts } = JSON.parse(await readFile(join(options.workRoot, 'tiles.json'), 'utf8')) as { parts: { id: string; limit: number[]; rule?: { weight?: number } }[] }
  expect(parts.flatMap(({ id, rule }) => id.startsWith('deep') && rule?.weight ? [[id, rule.weight]] : [])).toEqual([['deep', 13], ['deep-b', 13], ['deep-c', 13], ['deep-d', 1]])
  expect(parts.find(({ id }) => id === 'surface-2')?.limit).toEqual([32, 16])

  // A pack saved with one near and one deep tile keeps them when a single part is drawn again.
  const pack = full.document.finish
  if (pack?.kind !== 'material' || !pack.terrainPack) throw new Error('AI 타일 한 벌이 없습니다.')
  const places = (doc: typeof full.document) => doc.finish?.kind === 'material'
    ? doc.finish.terrainPack?.pictures.flatMap(({ id, rule }) => 'weight' in rule ? [`${id}:${rule.weight}`] : []) : []
  expect(places(full.document)).toEqual(['near:1', 'deep:13', 'near-b:1', 'near-c:1', 'deep-b:13', 'deep-c:13', 'deep-d:1'])
  const single = structuredClone(old)
  single.finish = { ...pack, terrainPack: { ...pack.terrainPack, pictures: pack.terrainPack.pictures.filter(({ id }) => !/^(near|deep)-[bcd]$/.test(id))
    .map(picture => picture.id === 'deep' ? { ...picture, rule: { place: 'deep', weight: 1 } } : picture) } }
  const redrawn = await completeTilePackCli({ ...retry, baseDocument: single, task: { kind: 'stage', tilePack: { part: 'deep' } } }, options.workRoot)
  expect(places(redrawn.document)).toEqual(['near:1', 'deep:1'])

  const view = await openStage(target)
  expect(view.checks?.checks.find(row => row.id === TILE_PACK_BORDER_CHECK && row.frameId === 'base-3')).toMatchObject({ level: 'notice', ok: false, cellCount: edge.length })
  await confirmStage(target, documentHash(old))
  const confirmed = await new StageStore<typeof old>(asset, target.stageId).readVersion(1)
  const finish = confirmed.document.finish
  if (finish?.kind !== 'material') throw new Error('확정 판에 AI 타일 한 벌이 없습니다.')
  const { files } = await exportTileFiles(asset, confirmed, settings, finish, options)
  const sheet = decodePng(files.find(file => file.path === 'variants.png')!.bytes)
  for (const [x, y] of edge) expect(pixelAt(sheet, size + x, y)).toBe(colors[0])
  expect(pixelAt(sheet, size + 1, 5)).toBe(colors[1])
  expect(pixelAt(await picture(confirmed.document, 'base-3'), 0, 0)).toBe(colors[1])

  const invalid = tile(true, 5)
  setPixel(invalid, 0, 0, null)
  layer.cels['base-3'].image = await asset.blobs.put(encodePng(invalid), 'png')
  await expect(exportTileFiles(asset, { ...confirmed, document: old }, settings, finish, options)).rejects.toThrow('빈 칸')
}, 30_000)

it.skipIf(!pythonPath)('색이 1씩만 다른 변형은 이어지는 한 벌의 바탕일 때만 받는다', () => {
  const code = `
import json, numpy as np, kinds_tileset as k
settings = {"tileSize": 32, "view": "top-down", "layout": 16}
base = np.full((32, 32, 4), 128, np.uint8); base[..., 3] = 255
faint = base.copy(); faint[5, 5:19, 0] += 1
rows = lambda **pack: k.variant_rows({"upper": [faint, faint], "lower": []}, [base] * 16, base, settings, **pack)[0]
print(json.dumps([[row["ok"], row["detail"].split(":")[0]] for row in (rows(), rows(calm={"upper": 1}), rows(calm={"upper": 2}))]))
`
  const run = spawnSync(pythonPath!, ['-c', code], { encoding: 'utf8', env: { ...process.env, PYTHONPATH: join(process.cwd(), 'python') } })
  expect(run.stderr).toBe('')
  expect(JSON.parse(run.stdout).map(([ok, detail]: [boolean, string]) => ok ? true : detail)).toEqual(['위 변형 1번, 2번', '위 변형 2번', true])
})
