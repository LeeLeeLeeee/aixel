import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import type { RunStartRequest, RunTask } from '../../src/shared/runs'
import type { StageTarget } from '../../src/shared/stages'
import { joinedTilesetWords, tilesetCanvas, tileKindSettingsProblem, type TilesetSettings } from '../../src/shared/tileKinds'
import type { AssetHandle } from '../../src/core/asset'
import { tilesetBandWidth, tilesetComposed, tilesetScale } from '../../src/core/kinds/tileReferences'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { summarizeAssets } from '../../src/core/summary'
import {
  acceptPixelStage, appendDesignCandidates, chooseUpstream, confirmStage, openStage, pickCandidate, prepareDesignRun, prepareStageRun, readDesignOutputs, runPixelStage
} from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const codex: RunStartRequest['worker'] = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }
const target = (asset: AssetHandle, stageId = '01-design'): StageTarget => ({ root: asset.lib.root, assetId: asset.meta.assetId, stageId })
const GRASS = ['#3c8c3c', '#5aa050']
const STONE = ['#4a4a52', '#6a6a72']
const LAKE = ['#2850a0', '#3c64b4']
const exec = promisify(execFile)

/** A confirmed 16px material whose first tile is a small two-colour pattern. */
async function material(root: string, name: string, colors: string[], tileSize = 16) {
  const { asset } = await createKindAsset({ root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize, view: 'top-down', repeat: 'both', variants: 1 } } })
  await publish(asset, colors, tileSize)
  return asset
}

async function publish(asset: AssetHandle, colors: string[], tileSize = 16) {
  const stage = new StageStore(asset, '05-material')
  const image = blankImage(tileSize, tileSize)
  for (let y = 0; y < tileSize; y++) for (let x = 0; x < tileSize; x++) setPixel(image, x, y, colors[(x * 3 + y * 5) % 7 === 0 ? 1 : 0])
  const document = pixelDocument(tileSize, tileSize, colors, await asset.blobs.put(encodePng(image), 'png'))
  await stage.replaceDraft(document, 'human', { inputs: [], startedFrom: null }, await stage.hasDraft() ? await stage.readDraft() : null)
  return stage.commitVersion('human')
}

async function pin(asset: AssetHandle, slot: string): Promise<AssetInputChoice> {
  const result = (await new StageStore(asset, '05-material').latestVersion())!
  const { assetId } = asset.meta
  return { slot, assetId, version: { assetId, stageId: '05-material', version: result.version, hash: result.documentHash } }
}

async function tileset(shape: Partial<TilesetSettings> = {}, lowerColors = STONE) {
  const lib = await tempLibrary()
  const upper = await material(lib.root, '풀밭', GRASS)
  const lower = await material(lib.root, '돌바닥', lowerColors)
  const settings: TilesetSettings = {
    tileSize: 16, view: 'top-down', layout: 16, upper: { source: 'asset', assetId: upper.meta.assetId },
    lower: { source: 'asset', assetId: lower.meta.assetId }, ...shape
  }
  const pins = [await pin(upper, 'upper'), ...(settings.lower.source === 'asset' ? [await pin(lower, 'lower')] : [])]
  const { asset } = await createKindAsset({ root: lib.root, name: '풀밭 돌바닥', request: '풀밭과 돌바닥', gameId: null,
    settings: { kind: 'tileset', tileset: settings }, assetInputs: pins })
  return { asset, upper, lower, settings }
}

async function confirmDesign(asset: AssetHandle) {
  const { draft } = await openStage(target(asset))
  return confirmStage(target(asset), draft!.documentHash)
}

const bandTask = (fromCandidate: string): RunTask => ({
  kind: 'redo', redo: { kind: 'reason', reason: '두 재질이 만나는 경계 띠만 자연스럽게 다시 그립니다' }, design: { count: 2, fromCandidate, band: true }
})

describe('M54 두 재질로 타일셋', () => {
  it('두 쪽이 모두 재질이면 디자인 단계에 합친 시안 1장이 골라져 있고 AI 실행은 없다', async () => {
    const { asset, settings } = await tileset()
    const rows = await summarizeAssets(asset.lib)
    expect(rows.filter(({ kind }) => kind === 'material').map(({ exportText }) => exportText))
      .toEqual(Array(2).fill('타일셋 풀밭 돌바닥에 들어감 · 따로 보낼 필요 없음'))
    const view = await openStage(target(asset))
    expect(view.design!.candidates).toHaveLength(1)
    const [joined] = view.design!.candidates
    expect(joined).toMatchObject({ tool: 'compose', runId: null, width: 208, height: 208 })
    expect(joined.tileJoinCorrections?.length).toBeGreaterThan(0)
    expect(joined.tileJoinCorrections?.every((i) => i >= 0 && i < joined.width * joined.height)).toBe(true)
    expect(joined.note).toBe('풀밭 1판과 돌바닥 1판을 섬 모양대로 합쳤습니다')
    expect(view.design!.pickedId).toBe(joined.id)
    expect(view.draft).not.toBeNull()
    // The joined island repeats each material from the canvas origin: a plain cell equals the material's first tile.
    const island = decodePng(await asset.blobs.get({ hash: joined.blob, ext: 'png' }))
    expect(island.width).toBe(tilesetCanvas(settings).width)
    const colours = new Set<string>()
    for (let y = 0; y < island.height; y++) for (let x = 0; x < island.width; x++) colours.add(pixelAt(island, x, y)!)
    expect([...colours].sort()).toEqual([...GRASS, ...STONE].sort())
    // Opening again does not add another.
    const reopened = (await openStage(target(asset))).design!.candidates
    expect(reopened).toHaveLength(1)
    expect(reopened[0].tileJoinCorrections).toEqual(joined.tileJoinCorrections)
  })

  it('한쪽이 말로 설명이면 합친 시안이 없다', async () => {
    const { asset } = await tileset({ lower: { source: 'words', description: '진흙' } })
    expect((await openStage(target(asset))).design!.candidates).toEqual([])
  })

  it('시안이 이미 있는 옛 타일셋은 열어도 합친 시안을 더하지 않는다', async () => {
    const { asset, settings } = await tileset()
    const image = blankImage(tilesetCanvas(settings).width, tilesetCanvas(settings).height)
    setPixel(image, 0, 0, GRASS[0])
    await appendDesignCandidates(target(asset), [{ bytes: encodePng(image), tool: 'codex' }])
    expect((await openStage(target(asset))).design!.candidates.map(({ tool }) => tool)).toEqual(['codex'])
  })

  it('재질 새 판으로 다시 시작하면 새 판으로 합친 시안을 더해 고른다', async () => {
    const { asset, lower } = await tileset()
    await openStage(target(asset))
    await confirmDesign(asset)
    await publish(lower, LAKE)
    const view = await openStage(target(asset))
    expect(view.upstream).toMatchObject([{ asset: { slot: 'lower' }, latest: { version: 2 } }])
    const restarted = await chooseUpstream(target(asset), view.upstream[0].key!, 'restart')
    const list = restarted.design!.candidates
    expect(list.map(({ tool }) => tool)).toEqual(['compose', 'compose'])
    expect(list[1].note).toBe('풀밭 1판과 돌바닥 2판을 섬 모양대로 합쳤습니다')
    expect(restarted.design!.pickedId).toBe(list[1].id)
  })

  it('같은 재질을 위와 아래에 고르면 만들지 않는다', () => {
    const side = { source: 'asset' as const, assetId: 'a' }
    expect(tileKindSettingsProblem({ kind: 'tileset', tileset: { tileSize: 16, view: 'top-down', layout: 16, upper: side, lower: side } }))
      .toBe('위와 아래에 서로 다른 재질을 고르거나 설명해 주세요.')
  })

  it('띠는 재질이 만나는 선을 따라가고 민 타일과 타일 가장자리는 비운다', () => {
    const grass = blankImage(16, 16)
    const stone = blankImage(16, 16)
    for (let i = 0; i < 256; i++) { grass.data.set([60, 140, 60, 255], i * 4); stone.data.set([74, 74, 82, 255], i * 4) }
    for (const layout of [16, 47] as const) {
      const settings: TilesetSettings = { tileSize: 16, view: 'top-down', layout, upper: { source: 'asset', assetId: 'a' }, lower: { source: 'asset', assetId: 'b' } }
      const { image, band } = tilesetComposed(settings, grass, stone)
      expect(band.some(Boolean)).toBe(true)
      for (let cy = 0; cy < image.height / 16; cy++) {
        for (let cx = 0; cx < image.width / 16; cx++) {
          const colours = new Set<string>()
          let marked = false
          for (let y = cy * 16; y < cy * 16 + 16; y++) {
            for (let x = cx * 16; x < cx * 16 + 16; x++) {
              colours.add(pixelAt(image, x, y) ?? 'clear')
              if (!band[y * image.width + x]) continue
              marked = true
              // Off the tile's outer pixels, which 05 matches with the neighbour tiles.
              expect([x % 16, y % 16].some((n) => n === 0 || n === 15)).toBe(false)
            }
          }
          // Only tiles that hold both materials: plain tiles stay the materials'.
          if (marked) expect(colours.size).toBe(2)
        }
      }
    }
    expect(tilesetBandWidth({ tileSize: 16 } as TilesetSettings)).toBe(3)
    expect(tilesetBandWidth({ tileSize: 8 } as TilesetSettings)).toBe(2)
  })

  it('경계 다듬기는 키운 합친 섬과 띠 마스크를 보내고 섬 본보기는 빼다', async () => {
    const { asset, settings } = await tileset()
    const joined = (await openStage(target(asset))).design!.candidates[0]
    const prepared = await prepareStageRun({ target: target(asset), worker: codex, task: bandTask(joined.id), seenDraftHash: null })
    expect(prepared.design).toEqual({ count: 2, fromCandidate: joined.id, band: true })
    const dir = await tempDir()
    const { prompt } = await prepareDesignRun(prepared, dir)
    const runFiles = JSON.parse(await readFile(join(dir, 'design.json'), 'utf8'))
    const names: string[] = runFiles.references.map(({ name }: { name: string }) => name)
    expect(names).not.toContain('섬 본보기')
    expect(names[0]).toContain('다시 그릴 시안 · 풀밭 1판과 돌바닥 1판을 합친 섬')
    expect(names).toContain('위 재질 무늬(첫 타일 2×2)')
    expect(prompt).toContain('경계 다듬기:')
    const scale = tilesetScale(settings)
    const source = decodePng(await readFile(join(dir, 'source-candidate.png')))
    const mask = decodePng(await readFile(join(dir, 'painted-mask.png')))
    expect([source.width, mask.width]).toEqual([208 * scale, 208 * scale])
    const { band } = tilesetComposed(settings, decodePng(await readFile(join(dir, 'reference-auto-001-material-upper.png'))), decodePng(await readFile(join(dir, 'reference-auto-002-material-lower.png'))))
    let white = 0
    for (let i = 0; i < mask.width * mask.height; i++) if (mask.data[i * 4] === 255) white++
    expect(white).toBe(band.reduce((sum, on) => sum + on, 0) * scale * scale)
  })

  it('같은 두 재질로 만든 16장과 47장은 기본 이름이 다르다', () => {
    expect(joinedTilesetWords('풀밭', '호수', 16)).toEqual({ request: '풀밭과 호수 경계', name: '풀밭과 호수 16장' })
    expect(joinedTilesetWords('돌바닥', '풀밭', 47)).toEqual({ request: '돌바닥과 풀밭 경계', name: '돌바닥과 풀밭 47장' })
    expect(joinedTilesetWords('호수', '흙', 16).name).toBe('호수와 흙 16장')
  })

  it('디자인 새 판의 크기가 다르면 픽셀 단계는 칸을 비교하지 않고 두 크기를 알린다', async () => {
    const { asset } = await tileset()
    await openStage(target(asset))
    await confirmDesign(asset)
    const design = (await new StageStore(asset, '01-design').latestVersion())!
    // A confirmed 02 made from the joined design v1.
    const pixel = new StageStore(asset, '02-pixel')
    const flat = blankImage(208, 208)
    for (let y = 0; y < 208; y++) for (let x = 0; x < 208; x++) setPixel(flat, x, y, GRASS[0])
    await pixel.replaceDraft(pixelDocument(208, 208, GRASS, await asset.blobs.put(encodePng(flat), 'png')), 'human',
      { inputs: [{ assetId: asset.meta.assetId, stageId: '01-design', version: design.version, hash: design.documentHash }], startedFrom: null }, null)
    await pixel.commitVersion('human')
    // 경계 다듬기 brings back the AI's own size: v2 is 1248×1248, not the 208×208 canvas.
    const big = blankImage(1248, 1248)
    for (let y = 0; y < 1248; y++) for (let x = 0; x < 1248; x++) setPixel(big, x, y, LAKE[(x + y) % 2])
    const [candidate] = await appendDesignCandidates(target(asset), [{ bytes: encodePng(big), tool: 'codex' }])
    await pickCandidate(target(asset), candidate.id)
    await confirmDesign(asset)
    const [change] = (await openStage(target(asset, '02-pixel'))).upstream
    expect(change).toMatchObject({ stageId: '01-design', changedCells: [], resized: { from: { width: 208, height: 208 }, to: { width: 1248, height: 1248 } } })
  })

  it('말로 설명한 쪽이 있으면 경계 다듬기를 받지 않는다', async () => {
    const { asset, settings } = await tileset({ lower: { source: 'words', description: '진흙' } })
    const image = blankImage(tilesetCanvas(settings).width, tilesetCanvas(settings).height)
    setPixel(image, 0, 0, GRASS[0])
    const [candidate] = await appendDesignCandidates(target(asset), [{ bytes: encodePng(image), tool: 'codex' }])
    await expect(prepareStageRun({ target: target(asset), worker: codex, task: bandTask(candidate.id), seenDraftHash: null }))
      .rejects.toThrow('경계 다듬기는 위와 아래가 모두 재질 에셋인 타일셋에서 할 수 있습니다')
  })

  it.skipIf(!pythonPath).each([[16, 'top-down'], [47, 'top-down'], [16, 'quarter'], [47, 'quarter']] as const)(
    '합친 시안은 픽셀 단계의 정지 검사를 통과한다 (%s장 %s)', async (layout, view) => {
    const { asset } = await tileset({ layout, view })
    await openStage(target(asset))
    await confirmDesign(asset)
    const prepared = await prepareStageRun({ target: target(asset, '02-pixel'), worker: script, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    const dir = await tempDir()
    const result = await runPixelStage(prepared, dir)
    expect(result.document.tileContactsPrepared).toBe(true)
    expect(result.checks.filter(({ ok, level }) => !ok && level === 'block').map(({ id, text }) => `${id}: ${text}`)).toEqual([])
    for (const id of ['tileJoinAdjusted', 'tileBaseDrift']) {
      expect(result.checks.find((row) => row.id === id)).toMatchObject({ level: 'notice', areas: expect.arrayContaining([expect.objectContaining({ width: expect.any(Number) })]) })
    }
    expect(result.checks.map(({ id }) => id)).not.toContain('restore')
    expect(result.checks.map(({ id }) => id)).not.toContain('snap')
    // 02 reads the 1:1 island as it is: every pixel stays the joined one.
    expect(await readFile(join(dir, 'result.png')).then(decodePng)).toEqual(await readFile(join(dir, 'island-base.png')).then(decodePng))
    if (view === 'quarter' && layout === 47) {
      const diagonal = result.checks.find(({ id }) => id === 'tileDiagonal')!
      await expect(acceptPixelStage(prepared, { ...result, checks: [{ ...diagonal, ok: false }] }, 'blocked-test')).rejects.toThrow(diagonal.text)
      expect(await new StageStore(asset, '02-pixel').hasDraft()).toBe(false)
    }
    await acceptPixelStage(prepared, result, 'pixel-test')
  })

  it.skipIf(!pythonPath)('손질에서 반복 조각의 편집 누락을 막고, 기존 손질 판은 이전 방식으로 마무리한다', async () => {
    const { asset } = await tileset()
    await openStage(target(asset))
    await confirmDesign(asset)
    const run = async (stageId: string, task: RunTask = { kind: 'stage' }) => {
      const seenDraftHash = (await openStage(target(asset, stageId))).draft?.documentHash ?? null
      const prepared = await prepareStageRun({ target: target(asset, stageId), worker: script, task, seenDraftHash }, { pythonPath })
      const result = await runPixelStage(prepared, await tempDir())
      if (task.kind !== 'check') await acceptPixelStage(prepared, result, `${stageId}-test`)
      return result
    }
    for (const stageId of ['02-pixel', '03-clean']) {
      const result = await run(stageId)
      expect(result.document.tileContactsPrepared).toBe(true)
      await confirmStage(target(asset, stageId), documentHash(result.document))
    }
    const touchTarget = target(asset, '04-touch')
    await openStage(touchTarget)
    const touch = new StageStore<PixelDocument>(asset, touchTarget.stageId)
    const draft = await touch.readDraft()
    const layer = draft.document.layers[0]
    if (layer.kind !== 'pixel') throw new Error('기준 그림이 없습니다.')
    const original = decodePng(await asset.blobs.get(layer.cels.f1.image))
    const colorChange = (x: number, y: number) => {
      const before = pixelAt(original, x, y)!
      const after = draft.document.palette.find((color) => color !== before)!
      return { x, y, before, after }
    }
    const edit: CellsChange = { type: 'cells', frameId: 'f1', layerId: layer.id, cells: [colorChange(77, 5)] }
    await touch.applyEdit({ author: 'human', baseHash: documentHash(draft.document), changes: [edit] })
    const edited = await openStage(touchTarget)
    expect(edited.checks?.checks.find(({ id }) => id === 'tileRepeatDiff')).toMatchObject({
      ok: false, level: 'block', cells: expect.arrayContaining([{ x: 29, y: 5 }, { x: 77, y: 5 }])
    })
    await expect(confirmStage(touchTarget, edited.draft!.documentHash)).rejects.toThrow('확정을 막는 검사')

    // A 04 version written before the 02 preparation marker was introduced.
    const { tileContactsPrepared: _prepared, ...legacy } = draft.document
    const edge = colorChange(31, 1)
    setPixel(original, edge.x, edge.y, edge.after)
    legacy.layers = [{ ...layer, cels: { f1: { ...layer.cels.f1, image: await asset.blobs.put(encodePng(original), 'png') } } }]
    const legacyHash = documentHash(legacy)
    await touch.replaceDraft(legacy, 'human', draft.origin!, await touch.readDraft())
    expect((await run('04-touch', { kind: 'check', question: '다시 검사' })).checks.map(({ id }) => id)).not.toContain('tileContacts')
    await touch.commitVersion('human')
    const finish = await run('05-tileset')
    expect(finish.document.finish).toMatchObject({ kind: 'tileset', harmonized: { changedPixels: expect.any(Number) } })
    if (finish.document.finish?.kind !== 'tileset') throw new Error('타일셋 마무리가 없습니다.')
    expect(finish.document.finish.contactsPrepared).toBeUndefined()
    expect(finish.document.finish.harmonized?.changedPixels).toBeGreaterThan(0)
    await confirmStage(target(asset, '05-tileset'), documentHash(finish.document))
    expect((await touch.latestVersion())?.documentHash).toBe(legacyHash)
  }, 30000)

  it.skipIf(!pythonPath).each([16, 47] as const)('두 단색의 합성 직후와 마무리 접합이 같다 (%s장)', async (layout) => {
    for (const [view, size] of [['top-down', 16], ['side', 16], ['quarter', 16], ['quarter', 18]] as const) {
      const plain = (color: string) => {
        const picture = blankImage(size, size)
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) setPixel(picture, x, y, color)
        return picture
      }
      const settings: TilesetSettings = { view, tileSize: size, layout, upper: { source: 'asset', assetId: 'a' }, lower: { source: 'asset', assetId: 'b' } }
      const lower = plain('#3d8d3d')
      const upper = plain(GRASS[0])
      const { image, band } = tilesetComposed(settings, upper, lower)
      expect(band.some(Boolean)).toBe(true)
      const work = await tempDir()
      await writeFile(join(work, 'picture.png'), encodePng(image))
      await writeFile(join(work, 'settings.json'), JSON.stringify(settings))
      await exec(pythonPath!, ['-c', `
import json, sys
from pathlib import Path
import numpy as np
from kinds_tileset import align_sample, contact_problems, edge_pairs, extract, pure_cells, start
from pixel import load_rgba
from tileset_geometry import canvas, entries, position, tile_mask, tile_size
folder = Path(sys.argv[1])
settings = json.loads((folder / "settings.json").read_text())
settings["variantPatch"] = settings["layout"] == 47
spec = {"tileset": settings, "criteria": {"palette": {"colors": ["#3c8c3c", "#3d8d3d"]}}}
sample = load_rgba(folder / "picture.png")
def assert_plain(picture):
    tw, th = tile_size(settings)
    for side, cells in pure_cells(settings).items():
        expected = (60, 140, 60, 255) if side == "upper" else (61, 141, 61, 255)
        for gx, gy in cells:
            px, py = position(settings, gx, gy)
            assert np.all(picture[py:py + th, px:px + tw][tile_mask(settings)] == expected), (settings, side, gx, gy)
assert_plain(sample)
sides, corners = contact_problems(sample, settings)
assert sides[0] == corners[0] == 0, (settings, sides[:2], corners[:2])
_, changed = align_sample(sample, settings)
w, h = canvas(settings)
assert not changed.any(), (settings, int(changed[:h, :w].sum()), int(changed[:, w:].sum()))
assert (corners[1] > 0) == (settings["view"] == "quarter"), corners[:2]
def review(name, label, image):
    image.save(folder / name)
checks, fields = start(folder, spec, {"keepContacts": True}, review)
assert all(row["ok"] for row in checks), checks
tiles, _ = extract(sample, settings)
assert fields["sheet"]["harmonized"]["changedPixels"] == 0
for tile, file in zip(tiles, fields["sheet"]["tiles"], strict=True):
    np.testing.assert_array_equal(tile, load_rgba(folder / "out" / file))
w, h = canvas(settings)
np.testing.assert_array_equal(sample[:h, :w], load_rgba(folder / "island.png"))
assert_plain(load_rgba(folder / "island.png"))
damaged = sample.copy()
row = entries(settings)[-1]
x, y = position(settings, *row["source"])
ey, ex, _, _ = edge_pairs(settings, "right")
px, py = x + ex[0], y + ey[0]
damaged[py, px, :3] = (61, 141, 61) if damaged[py, px, 0] == 60 else (60, 140, 60)
from PIL import Image
Image.fromarray(damaged).save(folder / "picture.png")
checks, fields = start(folder, spec, {"keepContacts": True}, review)
assert not fields and any(row["id"] == "tileJoinDrift" and row["areas"] for row in checks), checks
assert (folder / "join-drift.png").exists()
      `, work], { env: { ...process.env, PYTHONPATH: join(process.cwd(), 'python') } })
    }
  }, 30000)
})

/** A material as image_gen draws it: 2×2 tiles of a small pattern, magnified, with a little colour noise. */
function drawnMaterial([base, spot]: string[], tileSize = 16, scale = 32): Uint8Array {
  const size = tileSize * 2
  const image = blankImage(size * scale, size * scale)
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const [lx, ly] = [Math.floor(x / scale) % tileSize, Math.floor(y / scale) % tileSize]
    const color = rgb((lx * 3 + ly * 5) % 7 < 2 ? spot : base)
    image.data.set([...color.map((value) => value + (x * 7 + y * 11) % 3), 255], (y * image.width + x) * 4)
  }
  return encodePng(image)
}

async function wordsTileset(shape: Partial<TilesetSettings> = {}) {
  const lib = await tempLibrary()
  const settings: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 16,
    upper: { source: 'words', description: '풀밭' }, lower: { source: 'words', description: '호수', opaque: true }, ...shape }
  const { asset } = await createKindAsset({ root: lib.root, name: '글 섬', request: '호수에 둘러싸인 섬', gameId: null, settings: { kind: 'tileset', tileset: settings } })
  return { asset, settings }
}

async function designRun(asset: AssetHandle, count: number, task?: RunTask, worker = codex) {
  const prepared = await prepareStageRun({ target: target(asset), worker, task: task ?? { kind: 'stage', design: { count } }, seenDraftHash: null }, { pythonPath })
  const dir = await tempDir()
  const run = await prepareDesignRun(prepared, dir)
  const { references } = JSON.parse(await readFile(join(dir, 'design.json'), 'utf8')) as { references: { name: string }[] }
  await mkdir(join(dir, 'out'), { recursive: true })
  const draw = (n: number, picture: Uint8Array) => writeFile(join(dir, 'out', `candidate-${n}.png`), picture)
  const append = async () => appendDesignCandidates(target(asset), (await readDesignOutputs(prepared, dir)).map((output) => ({ ...output, tool: 'codex', runId: 'test' })))
  return { ...run, references: references.map(({ name }) => name), draw, append }
}

describe('W107 글로 설명한 재질을 따로 그려 타일셋으로 합치기', () => {
  it('두 쪽이 글이면 시안마다 재질 두 장을 번호 순서로 요청하고 두 배 걸린다고 알린다', async () => {
    const { asset } = await wordsTileset()
    const run = await designRun(asset, 2)
    expect(run).toMatchObject({ count: 2, draws: 4, references: [] })
    expect(run.notice).toContain('약 두 배')
    expect(run.prompt).toContain('candidate-1.png · 위 재질\ncandidate-2.png · 아래 재질\ncandidate-3.png · 위 재질\ncandidate-4.png · 아래 재질')
    expect(run.prompt).toContain('image_gen을 4번 따로 호출')
    expect(run.prompt).toContain('candidate-4.png까지')
    expect(run.prompt).not.toContain('섬 본보기')
    expect(run.prompt).toContain('거절된 그 그림만 한 번 더 부릅니다')
    const claude = await designRun(asset, 9, undefined, { type: 'cli', choice: { tool: 'claude', account: null, model: null, effort: null } })
    expect(claude.prompt).toMatch(/gen\.sh" ".+" 18 명령/)
  })

  it('한쪽만 글이면 그쪽만 그리고 재질 에셋은 참조로 보낸다', async () => {
    const { asset } = await tileset({ lower: { source: 'words', description: '진흙' } })
    const run = await designRun(asset, 2)
    expect(run).toMatchObject({ count: 2, draws: 2, references: ['옆에 놓일 재질(그리지 않고 색과 밀도만 맞춥니다)'] })
    expect(run.notice).toBeUndefined()
    expect(run.prompt).toContain('candidate-1.png · 아래 재질\ncandidate-2.png · 아래 재질')
  })

  it('아래가 빈 곳일 수 있는 옆모습은 지금처럼 섬을 한 장에 그린다', async () => {
    const { asset } = await wordsTileset({ view: 'side', lower: { source: 'words', description: '하늘' } })
    const run = await designRun(asset, 2)
    expect(run).toMatchObject({ count: 2, draws: 2 })
    expect(run.references).toContain('섬 본보기')
  })

  it.skipIf(!pythonPath)('짝이 모자란 시안은 빼고, 합치지 못한 시안은 메모에 남긴다', async () => {
    const { asset } = await wordsTileset()
    const run = await designRun(asset, 3)
    await run.draw(1, drawnMaterial(GRASS))
    await run.draw(2, drawnMaterial(LAKE))
    await run.draw(3, Buffer.from('not a png'))
    await run.draw(4, drawnMaterial(LAKE))
    await run.draw(5, drawnMaterial(GRASS))
    const added = await run.append()
    expect(added).toHaveLength(1)
    expect(added[0].note).toContain('위 재질과 아래 재질을 따로 그려')
    expect(added[0].note).toContain('합치지 못한 시안 1장')
  }, 60_000)

  it.skipIf(!pythonPath).each([[16, 'top-down'], [47, 'top-down'], [16, 'quarter'], [47, 'quarter'], [16, 'side'], [47, 'side']] as const)(
    '따로 그린 두 재질은 마무리까지 막힘 없이 간다 (%s장 %s)', async (layout, view) => {
    const { asset, settings } = await wordsTileset({ layout, view })
    const run = await designRun(asset, 1)
    await run.draw(1, drawnMaterial(GRASS))
    await run.draw(2, drawnMaterial(LAKE))
    const [joined] = await run.append()
    expect(joined).toMatchObject({ tool: 'codex', ...tilesetCanvas(settings).width && { width: tilesetCanvas(settings).width } })
    const picked = await pickCandidate(target(asset), joined.id)
    await confirmStage(target(asset), picked.draft!.documentHash)
    for (const stageId of ['02-pixel', '03-clean', '04-touch', '05-tileset']) {
      const seenDraftHash = (await openStage(target(asset, stageId))).draft?.documentHash ?? null
      if (stageId !== '04-touch') {
        const prepared = await prepareStageRun({ target: target(asset, stageId), worker: script, task: { kind: 'stage' }, seenDraftHash }, { pythonPath })
        const dir = await tempDir()
        const result = await runPixelStage(prepared, dir)
        expect(result.checks.filter(({ ok, level }) => !ok && level === 'block').map(({ id, text }) => `${stageId} ${id}: ${text}`)).toEqual([])
        if (stageId === '02-pixel') {
          expect(result.document.tileContactsPrepared).toBe(true)
          expect(await readFile(join(dir, 'result.png')).then(decodePng)).toEqual(await readFile(join(dir, 'island-base.png')).then(decodePng))
        }
        await acceptPixelStage(prepared, result, `${stageId}-test`)
      }
      const { draft } = await openStage(target(asset, stageId))
      await confirmStage(target(asset, stageId), draft!.documentHash)
    }
  }, 60_000)

  it.skipIf(!pythonPath)('합친 시안을 다시 요청하면 지난 그림을 키워 참고로 보내고 재질을 다시 그린다', async () => {
    const { asset } = await wordsTileset()
    const run = await designRun(asset, 1)
    await run.draw(1, drawnMaterial(GRASS))
    await run.draw(2, drawnMaterial(LAKE))
    const [joined] = await run.append()
    const redo = await designRun(asset, 1, { kind: 'redo', redo: { kind: 'reason', reason: '풀을 더 어둡게' }, design: { count: 1, fromCandidate: joined.id } })
    expect(redo).toMatchObject({ draws: 2, references: [`지난 시안 ${joined.number}(재질과 색만 참고하고 섬 모양은 그리지 않습니다)`] })
    expect(decodePng(await readFile(redo.images[0])).width).toBeGreaterThanOrEqual(joined.width * 4)
    expect(redo.prompt).toContain('풀을 더 어둡게')
    await redo.draw(1, drawnMaterial(STONE))
    await redo.draw(2, drawnMaterial(LAKE))
    expect((await redo.append())[0]).toMatchObject({ fromCandidate: joined.id })
    // 칠한 곳만 다시: the island is redrawn as one picture, seen magnified and put back at 1:1.
    const painted = await designRun(asset, 1, { kind: 'redo', redo: { kind: 'painted', cells: [{ x: 100, y: 100 }], reason: '꽃' }, design: { count: 1, fromCandidate: joined.id } })
    expect(painted).toMatchObject({ draws: 1, references: [`다시 그릴 시안 ${joined.number}`, '섬 본보기', expect.stringContaining('흰 칸')] })
    const [source, mask] = await Promise.all([painted.images[0], painted.images[2]].map(async (file) => decodePng(await readFile(file))))
    expect([source.width, mask.width]).toEqual([joined.width * 4, joined.width * 4])
    const picture = blankImage(source.width, source.height)
    for (let i = 0; i < picture.data.length; i += 4) picture.data.set([255, 0, 0, 255], i)
    await painted.draw(1, encodePng(picture))
    const [kept] = await painted.append()
    const [was, now] = await Promise.all([joined, kept].map(async ({ blob }) => decodePng(await asset.blobs.get({ hash: blob, ext: 'png' }))))
    expect(pixelAt(now, 100, 100)).toBe('#ff0000')
    setPixel(now, 100, 100, pixelAt(was, 100, 100)!)
    expect(now).toEqual(was)
  }, 60_000)
})
