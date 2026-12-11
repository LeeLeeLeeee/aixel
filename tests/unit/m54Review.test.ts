/**
 * M54 리뷰 막힘 (review-m54.md 1, 3, 4, 5): a tileset joined from two materials keeps the materials' plain tiles
 * through 05 even where the materials share colours, in quarter view too; an older hand-drawn design keeps its own
 * drawing in 02; an older same-material tileset can still turn motion off.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import type { RunStartRequest } from '../../src/shared/runs'
import type { StageTarget } from '../../src/shared/stages'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import type { TilesetSettings } from '../../src/shared/tileKinds'
import type { AssetHandle } from '../../src/core/asset'
import { tilesetComposed } from '../../src/core/kinds/tileReferences'
import { framePng } from '../../src/core/kinds/run'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import {
  acceptPixelStage, appendDesignCandidates, confirmStage, openStage, pickCandidate, prepareStageRun, runPixelStage
} from '../../src/core/stages'
import { choiceRef, writeAssetInputs } from '../../src/core/stages/assetInputs'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { setTilesetMotion } from '../../src/core/stages/tileMotion'
import { tempDir, tempLibrary } from './helpers'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }
const target = (asset: AssetHandle, stageId = '01-design'): StageTarget => ({ root: asset.lib.root, assetId: asset.meta.assetId, stageId })
type Pattern = (x: number, y: number) => string
const CREAM = '#f4e9d5'
// The review's materials: grass and lake share the cream colour; the stripes share both colours half and half.
const grass: Pattern = (x, y) => (x * 3 + y * 5) % 7 < 3 ? CREAM : '#3c8c3c'
const lake: Pattern = (x, y) => (x * 3 + y * 5) % 7 < 5 ? CREAM : '#2850a0'
const stone: Pattern = (x, y) => (x * 3 + y * 5) % 7 < 5 ? '#36363b' : '#2850a0'
const sand: Pattern = (x, y) => (x * 7 + y * 3) % 11 < 3 ? '#e7cba4' : '#9c5a32'
const rows: Pattern = (_x, y) => y % 2 === 0 ? CREAM : '#3c8c3c'
const columns: Pattern = (x) => x % 2 === 0 ? CREAM : '#3c8c3c'

function tileOf(pattern: Pattern, size = 16): Rgba {
  const image = blankImage(size, size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) setPixel(image, x, y, pattern(x, y))
  return image
}

async function material(root: string, name: string, pattern: Pattern, view: TilesetSettings['view']) {
  const { asset } = await createKindAsset({ root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize: 16, view, repeat: 'both', variants: 1 } } })
  const image = tileOf(pattern)
  const colors = [...new Set(Array.from({ length: 256 }, (_, i) => pixelAt(image, i % 16, Math.floor(i / 16))!))]
  const stage = new StageStore(asset, '05-material')
  await stage.replaceDraft(pixelDocument(16, 16, colors, await asset.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null }, null)
  await stage.commitVersion('human')
  return asset
}

async function pin(asset: AssetHandle, slot: string): Promise<AssetInputChoice> {
  const result = (await new StageStore(asset, '05-material').latestVersion())!
  const { assetId } = asset.meta
  return { slot, assetId, version: { assetId, stageId: '05-material', version: result.version, hash: result.documentHash } }
}

async function joined(upper: Pattern, lower: Pattern, shape: Partial<TilesetSettings> = {}) {
  const lib = await tempLibrary()
  const view = shape.view ?? 'top-down'
  const up = await material(lib.root, '위', upper, view)
  const down = await material(lib.root, '아래', lower, view)
  const settings: TilesetSettings = { tileSize: 16, view, layout: 16, ...shape,
    upper: { source: 'asset', assetId: up.meta.assetId }, lower: { source: 'asset', assetId: down.meta.assetId } }
  const { asset } = await createKindAsset({ root: lib.root, name: '경계', request: '경계', gameId: null,
    settings: { kind: 'tileset', tileset: settings }, assetInputs: [await pin(up, 'upper'), await pin(down, 'lower')] })
  return { asset, up, down, settings }
}

const draftHash = async (asset: AssetHandle, stageId: string): Promise<string> => (await openStage(target(asset, stageId))).draft!.documentHash

async function run(asset: AssetHandle, stageId: string) {
  const prepared = await prepareStageRun({ target: target(asset, stageId), worker: script, task: { kind: 'stage' }, seenDraftHash: (await openStage(target(asset, stageId))).draft?.documentHash ?? null }, { pythonPath })
  const dir = await tempDir()
  const result = await runPixelStage(prepared, dir)
  await acceptPixelStage(prepared, result, `${stageId}-run`)
  return { result, dir }
}

/** 01 as it is picked, then 02–04 and 05 by the app; returns 02's run and 05's checks and tiles (bitmask order). */
async function through05(asset: AssetHandle) {
  await confirmStage(target(asset), await draftHash(asset, '01-design'))
  const pixel = await run(asset, '02-pixel')
  await confirmStage(target(asset, '02-pixel'), await draftHash(asset, '02-pixel'))
  await run(asset, '03-clean')
  await confirmStage(target(asset, '03-clean'), await draftHash(asset, '03-clean'))
  await openStage(target(asset, '04-touch'))
  await confirmStage(target(asset, '04-touch'), await draftHash(asset, '04-touch'))
  const { result } = await run(asset, '05-tileset')
  const { document } = await new StageStore<PixelDocument>(asset, '05-tileset').readDraft()
  if (document.finish?.kind !== 'tileset') throw new Error('마무리 타일이 없습니다')
  const cut = async (id: string): Promise<Rgba> => decodePng(await framePng(asset, document, id))
  const tiles = await Promise.all(document.finish.tiles.map(cut))
  // The plain lower tile: tile 1 (bitmask 0) of 16, the separate 아래 바탕 of 47.
  const lower = document.finish.lower ? await cut(document.finish.lower) : tiles[0]
  return { pixel, checks: result.checks, tiles, lower }
}

const blocking = (checks: { ok: boolean; level?: string; id: string; text: string }[]) =>
  checks.filter(({ ok, level }) => !ok && level !== 'notice').map(({ id, text }) => `${id}: ${text}`)

function differing(a: Rgba, b: Rgba): number {
  let count = 0
  for (let i = 0; i < a.width * a.height; i++) if (a.data[i * 4 + 3] && pixelAt(a, i % a.width, Math.floor(i / a.width)) !== pixelAt(b, i % a.width, Math.floor(i / a.width))) count++
  return count
}

describe.skipIf(!pythonPath)('M54 리뷰 막힘', () => {
  it('두 재질이 색을 같이 써도 풀밭 기본 타일은 재질 그대로 남고 두 타일셋에서 같다 (1)', async () => {
    const shared = await through05((await joined(grass, lake)).asset)
    const apart = await through05((await joined(grass, stone)).asset)
    for (const { pixel, checks } of [shared, apart]) {
      expect(blocking(checks)).toEqual([])
      const placed = decodePng(await readFile(join(pixel.dir, 'result.png')))
      expect(differing(placed, decodePng(await readFile(join(pixel.dir, 'island-base.png'))))).toBe(0)
    }
    const plain = shared.tiles.length - 1
    expect(differing(shared.tiles[plain], apart.tiles[plain])).toBe(0)
  }, 120_000)

  it('두 재질이 같은 두 색을 반씩 써도 마무리의 마스크 검사를 통과한다 (1)', async () => {
    const { checks } = await through05((await joined(rows, columns)).asset)
    expect(blocking(checks)).toEqual([])
  }, 120_000)

  it.each([16, 47] as const)('쿼터뷰에서 같은 재질을 위와 아래로 바꿔 써도 기본 타일이 같다 (3, %s장)', async (layout) => {
    const one = await through05((await joined(grass, stone, { view: 'quarter', layout })).asset)
    const two = await through05((await joined(sand, grass, { view: 'quarter', layout })).asset)
    expect(blocking(one.checks)).toEqual([])
    expect(blocking(two.checks)).toEqual([])
    const plainUpper = one.tiles[one.tiles.length - 1]
    expect(differing(plainUpper, two.lower)).toBe(0)
  }, 180_000)

  it('합친 시안이 아닌 옛 확정 시안은 픽셀 단계가 띠 밖을 재질로 덮지 않는다 (4)', async () => {
    const { asset, up, down, settings } = await joined(grass, stone)
    const view = await openStage(target(asset))
    // A Codex drawing of the same island in the same colours, its patterns its own.
    const own = tilesetComposed(settings, tileOf(stone), tileOf(grass)).image
    const inputs = [choiceRef(await pin(up, 'upper')), choiceRef(await pin(down, 'lower'))]
    const [candidate] = await appendDesignCandidates(target(asset), [{ bytes: encodePng(own), inputs, tool: 'codex' }])
    expect(view.design?.candidates[0].tool).toBe('compose')
    await pickCandidate(target(asset), candidate.id)
    await confirmStage(target(asset), await draftHash(asset, '01-design'))
    const { dir } = await run(asset, '02-pixel')
    expect(differing(decodePng(await readFile(join(dir, 'result.png'))), own)).toBe(0)
  }, 60_000)

  it('경계 다듬기로 받은 시안은 픽셀 단계가 띠 밖을 재질로 되돌린다 (4)', async () => {
    const { asset, settings } = await joined(grass, stone)
    const view = await openStage(target(asset))
    const own = tilesetComposed(settings, tileOf(stone), tileOf(grass)).image
    const [candidate] = await appendDesignCandidates(target(asset), [{ bytes: encodePng(own), tool: 'codex', fromCandidate: view.design!.candidates[0].id, band: true }])
    expect(candidate.band).toBe(true)
    await pickCandidate(target(asset), candidate.id)
    await confirmStage(target(asset), await draftHash(asset, '01-design'))
    const { dir } = await run(asset, '02-pixel')
    const { image, band } = tilesetComposed(settings, tileOf(grass), tileOf(stone))
    const placed = decodePng(await readFile(join(dir, 'result.png')))
    let outside = 0
    for (let i = 0; i < band.length; i++) {
      if (band[i] || !image.data[i * 4 + 3]) continue
      if (pixelAt(placed, i % image.width, Math.floor(i / image.width)) !== pixelAt(image, i % image.width, Math.floor(i / image.width))) outside++
    }
    expect(outside).toBe(0)
  }, 60_000)
})

describe('M54 리뷰 막힘 5', () => {
  it('위·아래가 같은 재질인 옛 타일셋도 움직임을 끌 수 있다', async () => {
    const lib = await tempLibrary()
    const water = await material(lib.root, '물', lake, 'top-down')
    const other = await material(lib.root, '돌', stone, 'top-down')
    const side = { source: 'asset', assetId: water.meta.assetId } as const
    const settings: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 16, upper: side,
      lower: { source: 'asset', assetId: other.meta.assetId }, motion: 'scroll' }
    const { asset } = await createKindAsset({ root: lib.root, name: '옛 물결', request: '옛 물결', gameId: null,
      settings: { kind: 'tileset', tileset: settings }, assetInputs: [await pin(water, 'upper'), await pin(other, 'lower')] })
    // What an older build saved: the same material on both sides.
    const path = join(asset.dir, 'kind-request.json')
    const old = JSON.parse(await readFile(path, 'utf8'))
    old.settings.tileset.lower = side
    await writeFile(path, JSON.stringify(old))
    await writeAssetInputs(asset, [await pin(water, 'upper'), await pin(water, 'lower')])
    await setTilesetMotion(target(asset), false)
    expect(JSON.parse(await readFile(path, 'utf8')).settings.tileset.motion).toBeUndefined()
    await setTilesetMotion(target(asset), true)
    expect(JSON.parse(await readFile(path, 'utf8')).settings.tileset.motion).toBe('scroll')
  })
})
