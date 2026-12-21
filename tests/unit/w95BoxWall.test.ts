/**
 * W95 ②: a box wall set from choosing its material to the bundle game-workbench reads, the material's new version
 * (그대로 쓰기 / 새 판에서 다시), a join broken in 손질 and put back, and the four door frame sides.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import boxWallRules from '../../resources/rules/boxWallRules.json'
import type { AssetHandle } from '../../src/core/asset'
import { sha256 } from '../../src/core/hash'
import { propExitFields } from '../../src/core/kinds/propCanvas'
import { boxWallJson, exportTileFiles, wallJson } from '../../src/core/kinds/tileExport'
import { tileEditableMask } from '../../src/core/kinds/tileProtection'
import { framePng } from '../../src/core/kinds/run'
import type { Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { bundleExportedAs, sendToGame } from '../../src/core/sendToGame'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, chooseUpstream, confirmStage, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { editTileWorkspace } from '../../src/core/stages/tileWorkspace'
import { exitSidesOf, propSettingsProblem, type PropSettings } from '../../src/shared/kinds'
import type { RunStartRequest } from '../../src/shared/runs'
import type { StageCheck, StageTarget, StageView } from '../../src/shared/stages'
import {
  BOX_SEAMS_CHECK, BOX_WALL_MATERIAL_SLOT, isBoxWall, tileKindSettingsProblem, wallPieceHeight, wallSlots, type TileKindSettings, type WallSettings
} from '../../src/shared/tileKinds'
import { tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }
const T = 16
const hash = (view: StageView): string => {
  if (!view.draft) throw new Error(`${view.def.id}: 작업본이 없습니다`)
  return view.draft.documentHash
}
const row = (checks: readonly StageCheck[] | undefined, id: string) => checks?.find((check) => check.id === id)

/** A stone tile in shades of `base`: courses with mortar lines, so the pattern survives the wall's light. */
function stone(base: [number, number, number], seed: number): Rgba {
  const image = blankImage(T, T)
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
    const mortar = y % 8 === 0 || (x + (Math.floor(y / 8) % 2) * 4) % 8 === 0
    const step = mortar ? -48 : ((x * 7 + y * 13 + seed * 5) % 3) * 12 - 12
    setPixel(image, x, y, `#${base.map((value) => Math.max(0, Math.min(255, value + step)).toString(16).padStart(2, '0')).join('')}`)
  }
  return image
}

const RED: [number, number, number] = [170, 80, 70]
const GREEN: [number, number, number] = [80, 150, 90]
const BLUE: [number, number, number] = [80, 100, 180]
const GOLD: [number, number, number] = [190, 160, 70]

/** Publishes a 05 version of a material whose variants are `tiles` (one cut each), as its 마무리 leaves it. */
async function publishMaterial(asset: AssetHandle, tiles: Rgba[]) {
  const stage = new StageStore<PixelDocument>(asset, '05-material')
  const palette = [...new Set(tiles.flatMap((tile) => Array.from({ length: T * T }, (_, i) => pixelAt(tile, i % T, Math.floor(i / T))!)))]
  const document = pixelDocument(T, T, palette, await asset.blobs.put(encodePng(tiles[0]), 'png'))
  const layer = document.layers[0]
  if (layer.kind !== 'pixel') throw new Error('몸 레이어가 없습니다')
  document.frames = []
  for (const [index, tile] of tiles.entries()) {
    const id = `f${index + 1}`
    document.frames.push({ id, durationMs: 100 })
    layer.cels[id] = { image: await asset.blobs.put(encodePng(tile), 'png'), x: 0, y: 0, z: 0 }
  }
  document.finish = { kind: 'material', route: 'drafts', swatch: null }
  await stage.replaceDraft(document, 'human', { inputs: [], startedFrom: null }, await stage.hasDraft() ? await stage.readDraft() : null)
  return stage.commitVersion('human')
}

async function material(lib: Library, name: string, tiles: Rgba[]) {
  const { asset } = await createKindAsset({ root: lib.root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize: T, view: 'top-down', repeat: 'both', variants: Math.min(4, tiles.length) as 1 | 2 | 3 | 4 } } })
  const version = await publishMaterial(asset, tiles)
  return { asset, ref: { assetId: asset.meta.assetId, stageId: '05-material', version: version.version, hash: version.documentHash } }
}

/** A box wall made from a three-variant material asset over a floor, and helpers for its stages. */
async function boxWall(floorTile: Rgba = stone([150, 120, 80], 4)) {
  const lib = await tempLibrary()
  const wallMaterial = await material(lib, '세 빛 돌', [stone(RED, 1), stone(GREEN, 2), stone(BLUE, 3)])
  const floor = await material(lib, '흙바닥', [floorTile])
  const wall: WallSettings = { view: 'top-down', shape: 'box', tileSize: T, actor: null, floor: floor.asset.meta.assetId,
    material: { source: 'asset', assetId: wallMaterial.asset.meta.assetId } }
  const settings: TileKindSettings = { kind: 'wall', wall }
  const { asset } = await createKindAsset({ root: lib.root, name: '세 빛 돌 벽', request: '세 빛 돌 벽', gameId: null, settings,
    assetInputs: [{ slot: BOX_WALL_MATERIAL_SLOT, assetId: wallMaterial.asset.meta.assetId, version: wallMaterial.ref }] })
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  const run = async (stageId: string, dir?: string) => {
    const prepared = await prepareStageRun({ target: target(stageId), worker: script, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    const result = await runPixelStage(prepared, dir ?? await tempDir())
    if (result.methodScript) throw new Error('픽셀 결과가 아닙니다')
    await acceptPixelStage(prepared, result, stageId)
    return result
  }
  const recheck = async (stageId: string) => {
    const seen = hash(await openStage(target(stageId)))
    const prepared = await prepareStageRun({ target: target(stageId), worker: script, task: { kind: 'check', question: '다시 검사' }, seenDraftHash: seen }, { pythonPath })
    await runPixelStage(prepared, await tempDir())
    return openStage(target(stageId))
  }
  const confirm = async (stageId: string) => confirmStage(target(stageId), hash(await openStage(target(stageId))))
  const picture = async (stageId: string) => {
    const store = new StageStore<PixelDocument>(asset, stageId)
    const document = await store.hasDraft() ? (await store.readDraft()).document : (await store.latestVersion())!.document
    return decodePng(await framePng(asset, document))
  }
  /** Paints one cell of the 04 작업본 in another colour of its palette; returns the cell and its new colour. */
  const paintTouch = async (x: number, y: number) => {
    const view = await openStage(target('04-touch'))
    const { document } = await new StageStore<PixelDocument>(asset, '04-touch').readDraft()
    const now = pixelAt(decodePng(await framePng(asset, document)), x, y)
    const color = document.palette.find((value) => value !== now)!
    await editTileWorkspace(target('04-touch'), hash(view), { kind: 'paint', cut: document.frames[0].id, cells: [{ x, y, color }] })
    return { x, y, color }
  }
  /** 01 with its seeded 시안 confirmed, then 02–04 run and confirmed; `touch` works on the 04 작업본 before it is confirmed. */
  const throughTouch = async (touch?: () => Promise<unknown>) => {
    await confirm('01-design')
    await run('02-pixel')
    await confirm('02-pixel')
    await run('03-clean')
    await confirm('03-clean')
    await openStage(target('04-touch'))
    await touch?.()
    await confirm('04-touch')
  }
  return { lib, asset, wall, settings, wallMaterial, floor, target, run, recheck, confirm, picture, paintTouch, throughTouch }
}

/** Mean colour of the face of the top-wall piece (column 0) of each variant row. The rim (3 rows at 16px), the foot
 *  line (2 rows) and the joined end columns (2 each) are left out: the lip and the foot are lines in one colour of the
 *  material for every variant (docs/contracts/w95-box-wall.md 2-4). */
function topPieceColours(atlas: Rgba): number[][] {
  const [rim, foot, ends] = [3, 2, 2]
  return Array.from({ length: atlas.height / T }, (_, variant) => {
    const sum = [0, 0, 0]
    for (let y = rim; y < T - foot; y++) for (let x = ends; x < T - ends; x++) {
      const at = ((variant * T + y) * atlas.width + x) * 4
      for (let c = 0; c < 3; c++) sum[c] += atlas.data[at + c]
    }
    return sum.map((value) => value / ((T - rim - foot) * (T - 2 * ends)))
  })
}

const strongest = (colour: number[]): number => colour.indexOf(Math.max(...colour))

/** The rules game-workbench `readBoxWallOutput` and `checkTileFiles` hold a box wall bundle to (w95-box-wall.md 1절). */
function expectBoxBundle(files: { path: string; bytes: Uint8Array }[], tileSize: number): void {
  const byPath = new Map(files.map(({ path, bytes }) => [path, bytes]))
  expect([...byPath.keys()].sort()).toEqual(['wall.json', 'walls.png'])
  const json = JSON.parse(Buffer.from(byPath.get('wall.json')!).toString('utf8'))
  const pieces = (roles: string[]) => roles.map((role, index) => ({ index, role, atlas: [index, 0] }))
  expect(json).toEqual({
    version: 3, view: 'top-down', shape: 'box', tileSize, file: 'walls.png', columns: 12,
    variants: { count: json.variants.count, pick: 'cell-sum' }, pieces: pieces(boxWallRules.roles)
  })
  expect(Object.keys(json)).not.toContain('frontHeight')
  expect(Number.isInteger(json.variants.count) && json.variants.count >= 1 && json.variants.count <= boxWallRules.variants.max).toBe(true)
  const walls = decodePng(byPath.get('walls.png')!)
  expect([walls.width, walls.height]).toEqual([12 * tileSize, json.variants.count * tileSize])
  expect(walls.data.every((value, i) => i % 4 !== 3 || value === 255)).toBe(true)
}

describe('W95 상자 벽 설정과 내보내기 값', () => {
  const box: WallSettings = { view: 'top-down', shape: 'box', tileSize: 24, actor: null, floor: null, material: { source: 'words', description: '푸른 돌벽' } }

  it('상자 안은 재질과 바닥을 받고, 앞면만과 쿼터뷰는 그대로다', () => {
    expect(tileKindSettingsProblem({ kind: 'wall', wall: box })).toBeNull()
    expect(tileKindSettingsProblem({ kind: 'wall', wall: { ...box, material: { source: 'words' as const, description: ' ' } } })).toBe('재질을 고르거나 말로 설명해 주세요.')
    expect(tileKindSettingsProblem({ kind: 'wall', wall: { view: 'top-down', tileSize: 16, frontHeight: 2, capHeight: 5, actor: null } })).toBeNull()
    expect(tileKindSettingsProblem({ kind: 'wall', wall: { view: 'top-down', shape: 'front', tileSize: 16, frontHeight: 1, actor: null } })).toBeNull()
    expect(tileKindSettingsProblem({ kind: 'wall', wall: { view: 'quarter', tileSize: 32, height: 2, layout: 6, actor: null } })).toBeNull()
    expect(isBoxWall(box)).toBe(true)
    expect(isBoxWall({ view: 'top-down', tileSize: 16, frontHeight: 1, actor: null })).toBe(false)
  })

  it('조각 틀은 12조각 네 줄이고, 한 조각은 한 칸이다', () => {
    const slots = wallSlots(box)
    expect([slots.width, slots.height, slots.boxes.length]).toEqual([12 * 24, 4 * 24, 48])
    expect(slots.boxes[13]).toEqual([24, 24])
    expect(wallPieceHeight(box)).toBe(24)
  })

  it('wall.json 판 3은 규칙 파일의 조각 순서를 적고, 앞면만은 판 2 그대로다', () => {
    const value = boxWallJson(box, 4)
    expect(value).toMatchObject({ version: 3, view: 'top-down', shape: 'box', tileSize: 24, file: 'walls.png', columns: 12, variants: { count: 4, pick: 'cell-sum' } })
    expect(value.pieces.map(({ role }) => role)).toEqual(boxWallRules.roles)
    expect(value).not.toHaveProperty('shade')
    expect(JSON.stringify(value)).not.toMatch(/flipX|frontHeight|fallback/)
    const front = wallJson({ view: 'top-down', tileSize: 16, frontHeight: 2, actor: null })
    expect(front).toMatchObject({ version: 2, frontHeight: 2, columns: 7, fallback: 0 })
    expect(front.pieces[3]).toEqual({ index: 3, role: 'right', atlas: [2, 0], flipX: true })
  })

  it('상자 안은 손질에서 모든 칸을 고칠 수 있고, 앞면만은 외곽선을 잠근 채다', () => {
    const settings: TileKindSettings = { kind: 'wall', wall: { ...box, tileSize: T } }
    const sheet = blankImage(12 * T, 4 * T)
    for (let y = 0; y < sheet.height; y++) for (let x = 0; x < sheet.width; x++) setPixel(sheet, x, y, '#808080')
    expect(tileEditableMask(settings, sheet).every((cell) => cell === 1)).toBe(true)
    const front: TileKindSettings = { kind: 'wall', wall: { view: 'top-down', tileSize: T, frontHeight: 1, actor: null } }
    const slots = wallSlots(front.wall)
    const frontSheet = blankImage(slots.width, slots.height)
    for (let y = 0; y < frontSheet.height; y++) for (let x = 0; x < frontSheet.width; x++) setPixel(frontSheet, x, y, '#808080')
    expect(tileEditableMask(front, frontSheet).some((cell) => cell === 0)).toBe(true)
  })
})

describe('W95 문틀 네 방향', () => {
  const frame: PropSettings = { footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'top-down', light: null,
    exitFrame: true, exitSide: 'side-right', exitState: 'closed', exitSet: 'stone_door', exitLayer: 'floor' }

  it('위에서 봄은 왼쪽과 오른쪽을 따로 고르고, 다른 시점에는 오른쪽이 없다', () => {
    expect(exitSidesOf('top-down')).toEqual([['up', '위'], ['down', '아래'], ['side', '왼쪽'], ['side-right', '오른쪽']])
    expect(exitSidesOf('quarter')).toEqual([['up', '위'], ['down', '아래'], ['side', '옆']])
    expect(exitSidesOf('side').map(([side]) => side)).not.toContain('side-right')
  })

  it('오른쪽과 바닥에 눕힘은 위에서 본 문틀에서만 되고 prop.json에 그대로 적힌다', () => {
    expect(propSettingsProblem(frame)).toBeNull()
    expect(propExitFields(frame)).toEqual({ exitFrame: true, exitSide: 'side-right', exitState: 'closed', exitSet: 'stone_door', exitLayer: 'floor' })
    expect(propExitFields({ ...frame, exitLayer: undefined })).toEqual({ exitFrame: true, exitSide: 'side-right', exitState: 'closed', exitSet: 'stone_door' })
    expect(propExitFields({ ...frame, exitSide: undefined, exitState: undefined, exitSet: undefined })).toEqual({ exitFrame: true, exitLayer: 'floor' })
    expect(propSettingsProblem({ ...frame, view: 'quarter', exitLayer: undefined })).toBe('오른쪽 문틀은 위에서 본 소품에서만 고릅니다.')
    expect(propSettingsProblem({ ...frame, view: 'side', exitSide: 'side' })).toBe('바닥에 눕힘은 위에서 본 방 출구 문틀에서만 고릅니다.')
    expect(propSettingsProblem({ ...frame, exitFrame: false, exitSide: undefined, exitState: undefined, exitSet: undefined })).toBe('바닥에 눕힘은 위에서 본 방 출구 문틀에서만 고릅니다.')
    expect(propSettingsProblem({ ...frame, heightAllowance: 1 })).toBe('바닥에 눕히는 문틀은 위쪽 여유 없이 1×1칸으로 맞춰 주세요.')
  })
})

describe.skipIf(!pythonPath)('W95 상자 벽 흐름', () => {
  it('재질 에셋의 모든 변형이 01 시안이 되고, 05까지 가서 계약에 맞는 묶음으로 나간다', async () => {
    const a = await boxWall()
    // 01: the material's three variants side by side are the first 시안, picked, so the stage can be confirmed at once.
    const design = await openStage(a.target('01-design'))
    expect(design.design?.candidates).toHaveLength(1)
    const [seeded] = design.design!.candidates
    expect(seeded).toMatchObject({ tool: 'asset', width: 3 * T, height: T, note: '재질 「세 빛 돌」 1판 · 변형 3장' })
    expect(design.design?.pickedId).toBe(seeded.id)
    await a.confirm('01-design')

    // 02: the atlas in the material's own colours, every variant in it, no palette check.
    const pixelDir = await tempDir()
    const pixel = await a.run('02-pixel', pixelDir)
    expect([pixel.document.width, pixel.document.height]).toEqual([12 * T, 4 * T])
    expect(pixel.document.paletteLater).toBe(true)
    expect(row(pixel.checks, 'palette')).toBeUndefined()
    for (const id of ['materialOpaque', 'materialRepeat', 'materialTexture']) expect(row(pixel.checks, id)).toMatchObject({ ok: true, level: 'block' })
    expect(row(pixel.checks, BOX_SEAMS_CHECK)).toMatchObject({ ok: true, level: 'notice' })
    const composed = await a.picture('02-pixel')
    expect(new Set(topPieceColours(composed).map(strongest))).toEqual(new Set([0, 1, 2]))
    const colours = new Set(Array.from({ length: composed.width * composed.height }, (_, i) => pixelAt(composed, i % composed.width, Math.floor(i / composed.width))))
    expect(colours.size).toBeGreaterThan(pixel.document.palette.length)
    expect((await openStage(a.target('02-pixel'))).confirmWhy).toBeNull()
    await a.confirm('02-pixel')

    // 03: the palette step; the document no longer waits for it.
    const cleanDir = await tempDir()
    const clean = await a.run('03-clean', cleanDir)
    expect(await readFile(join(cleanDir, 'box-material.png'))).toEqual(await readFile(join(pixelDir, 'input.png')))
    expect(clean.document.paletteLater).toBeUndefined()
    expect(row(clean.checks, 'palette')).toMatchObject({ ok: true, level: 'block' })
    const cleaned = await a.picture('03-clean')
    const palette = new Set(clean.document.palette)
    expect(Array.from({ length: cleaned.width * cleaned.height }, (_, i) => pixelAt(cleaned, i % cleaned.width, Math.floor(i / cleaned.width))).every((color) => color && palette.has(color))).toBe(true)
    await a.confirm('03-clean')
    await openStage(a.target('04-touch'))
    await a.confirm('04-touch')

    // 05: the pieces and one picture of the two sample rooms; the floor checks run on the chosen floor.
    const finish = await a.run('05-wall')
    const pieces = finish.document.finish?.kind === 'wall' ? finish.document.finish.pieces : null
    expect(pieces).toEqual({ high: { hash: expect.any(String), ext: 'png' } })
    for (const id of ['palette', 'boxLight', 'boxFaces', 'boxRim', 'boxDiagonal', BOX_SEAMS_CHECK, 'boxFloor', 'boxFoot']) expect(row(finish.checks, id), id).toMatchObject({ ok: true, level: 'block' })
    expect(finish.kind?.review.map(({ label }) => label)).toEqual(['견본 방 · 十자 방과 네 방향 문 방'])
    await a.confirm('05-wall')

    const stage = new StageStore<PixelDocument>(a.asset, '05-wall')
    const version = (await stage.latestVersion())!
    const { files } = await exportTileFiles(a.asset, version, a.settings, version.document.finish?.kind === 'wall' ? version.document.finish : null,
      { resourceRoot: process.cwd(), pythonPath, workRoot: await tempDir() })
    expectBoxBundle(files, T)
    // The bundle's pieces are the 손질 판 as it is.
    const sent = decodePng(files.find(({ path }) => path === 'walls.png')!.bytes)
    expect(Buffer.from(sent.data).equals(Buffer.from((await a.picture('04-touch')).data))).toBe(true)

    expect(await sendToGame(a.lib, a.asset.meta.assetId, 1, { resourceRoot: process.cwd(), pythonPath })).toMatchObject({ exportVersion: 1 })
    const bundle = join(a.lib.root, 'exports', a.asset.meta.assetId)
    const manifest = JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8'))
    expect(Object.keys(manifest.files).sort()).toEqual(['asset.json', 'wall.json', 'walls.png'])
    expectBoxBundle(await Promise.all(['wall.json', 'walls.png'].map(async (path) => ({ path, bytes: await readFile(join(bundle, path)) }))), T)

    // Older finish versions may refer to a shade blob that is no longer available.
    const confirmedFinish = version.document.finish
    if (confirmedFinish?.kind !== 'wall' || !confirmedFinish.pieces) throw new Error('확정한 벽 조각이 없습니다')
    const legacyDocument = {
      ...version.document,
      finish: { ...confirmedFinish, pieces: { ...confirmedFinish.pieces, shade: { hash: '0'.repeat(64), ext: 'png' } } }
    }
    const storedVersionPath = join(stage.dir, 'versions', `v${version.version}.json`)
    const legacyVersion = JSON.stringify({ ...version, document: legacyDocument, documentHash: documentHash(legacyDocument) })
    await writeFile(storedVersionPath, legacyVersion)

    // Simulate the previously published shade and verify the same finish can be sent again.
    const wall = JSON.parse(await readFile(join(bundle, 'wall.json'), 'utf8'))
    const legacyWall = JSON.stringify({ ...wall, shade: {
      file: 'shade.png', pieces: boxWallRules.shade.roles.map((role, column) => ({ index: column, role, atlas: [column, 0] }))
    } })
    const shade = encodePng(blankImage(4 * T, T))
    await writeFile(join(bundle, 'shade.png'), shade)
    await writeFile(join(bundle, 'wall.json'), legacyWall)
    await writeFile(join(bundle, 'export.json'), JSON.stringify({
      ...manifest, files: { ...manifest.files, 'wall.json': sha256(legacyWall), 'shade.png': sha256(shade) }
    }))

    expect(await bundleExportedAs(stage, version.version, true)).toBeNull()
    expect(await sendToGame(a.lib, a.asset.meta.assetId, version.version, { resourceRoot: process.cwd(), pythonPath }))
      .toMatchObject({ version: version.version, exportVersion: 2 })
    const updatedManifest = JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8'))
    expect(Object.keys(updatedManifest.files).sort()).toEqual(['asset.json', 'wall.json', 'walls.png'])
    await expect(readFile(join(bundle, 'shade.png'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(JSON.parse(await readFile(join(bundle, 'wall.json'), 'utf8'))).toEqual(wall)
    expect(await readFile(storedVersionPath, 'utf8')).toBe(legacyVersion)
    expect(await bundleExportedAs(stage, version.version, true)).toBe(2)
  }, 180_000)

  it('재질의 새 판: 그대로 쓰기는 01–02가 그대로, 새 판에서 다시는 시안과 합성이 새 재질의 색이 된다', async () => {
    const a = await boxWall()
    // 리뷰 8: 손질 before the change, in the middle of a piece (no join).
    let painted = { x: 0, y: 0, color: '' }
    await a.throughTouch(async () => { painted = await a.paintTouch(5, 6) })
    const before = await a.picture('02-pixel')
    await publishMaterial(a.wallMaterial.asset, [stone(GOLD, 5)])

    const changed = await openStage(a.target('01-design'))
    expect(changed.state).toBe('upstream-changed')
    const change = changed.upstream.find(({ asset }) => asset?.slot === BOX_WALL_MATERIAL_SLOT)
    expect(change?.asset?.text).toBe('재질 「세 빛 돌」 1판 → 2판')

    // 그대로 쓰기: nothing moves.
    const kept = await chooseUpstream(a.target('01-design'), change!.key!, 'keep')
    expect(kept.design?.candidates).toHaveLength(1)
    expect(kept.state).toBe('confirmed')
    expect((await openStage(a.target('02-pixel'))).state).toBe('confirmed')
    expect(Buffer.from((await a.picture('02-pixel')).data).equals(Buffer.from(before.data))).toBe(true)

    // 새 판에서 다시: the old 시안 stays in the row, the new one is picked; 02 composes it once 01 is confirmed.
    await publishMaterial(a.wallMaterial.asset, [stone(GOLD, 6), stone(GOLD, 7)])
    const again = await openStage(a.target('01-design'))
    const next = again.upstream.find(({ asset }) => asset?.slot === BOX_WALL_MATERIAL_SLOT)
    expect(next?.latest.version).toBe(3)
    const restarted = await chooseUpstream(a.target('01-design'), next!.key!, 'restart')
    expect(restarted.design?.candidates.map(({ note }) => note)).toEqual(['재질 「세 빛 돌」 1판 · 변형 3장', '재질 「세 빛 돌」 3판 · 변형 2장'])
    expect(restarted.design?.pickedId).toBe(restarted.design?.candidates[1].id)
    await a.confirm('01-design')

    const pixel = await openStage(a.target('02-pixel'))
    expect(pixel.state).toBe('upstream-changed')
    await chooseUpstream(a.target('02-pixel'), '01-design', 'restart')
    await a.run('02-pixel')
    const after = await a.picture('02-pixel')
    // Gold: red and green above blue in every variant row (the old rows were red, green and blue stone).
    for (const colour of topPieceColours(after)) expect(colour[2]).toBeLessThan(Math.min(colour[0], colour[1]))
    await a.confirm('02-pixel')
    expect((await openStage(a.target('03-clean'))).state).toBe('upstream-changed')

    // 03 and 04 from the new 판: the old 손질 stays in its own version and is not carried into the new 작업본.
    await chooseUpstream(a.target('03-clean'), '02-pixel', 'restart')
    await a.run('03-clean')
    await a.confirm('03-clean')
    expect((await openStage(a.target('04-touch'))).state).toBe('upstream-changed')
    await chooseUpstream(a.target('04-touch'), '03-clean', 'restart')
    const touch = new StageStore<PixelDocument>(a.asset, '04-touch')
    const old = await touch.readVersion(1)
    expect(pixelAt(decodePng(await framePng(a.asset, old.document)), painted.x, painted.y)).toBe(painted.color)
    const fresh = (await touch.readDraft()).document
    expect(fresh.layers.map(({ kind }) => kind)).toEqual(['pixel'])
    const clean = await a.picture('03-clean')
    expect(Buffer.from(decodePng(await framePng(a.asset, fresh)).data).equals(Buffer.from(clean.data))).toBe(true)
    expect(pixelAt(clean, painted.x, painted.y)).not.toBe(painted.color)
  }, 180_000)

  it('리뷰 1 · 검은 바닥: 바닥 검사가 실패해도 결과를 받고, 까닭을 적어야 확정된다', async () => {
    const black = blankImage(T, T)
    for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) setPixel(black, x, y, '#000000')
    const a = await boxWall(black)
    await a.throughTouch()
    const result = await a.run('05-wall')
    expect(row(result.checks, 'boxFoot')).toMatchObject({ ok: false, level: 'block' })
    const failed = result.checks.filter(({ ok, level }) => !ok && level === 'block').map(({ id }) => id)
    expect(failed.every((id) => id === 'boxFoot' || id === 'boxFloor')).toBe(true)
    const view = await openStage(a.target('05-wall'))
    expect(view.confirmReason).toEqual({ checks: failed, text: '견본 방의 바닥과 벽이 잘 구별되지 않습니다. 그대로 확정하려면 까닭을 적어 주세요.' })
    await expect(confirmStage(a.target('05-wall'), hash(view))).rejects.toThrow()
    const confirmed = await confirmStage(a.target('05-wall'), hash(view), { reason: '빛이 없는 굴 바닥', checks: failed })
    expect(confirmed.state).toBe('confirmed')
    expect((await new StageStore<PixelDocument>(a.asset, '05-wall').latestVersion())?.confirmNote).toEqual({ reason: '빛이 없는 굴 바닥', checks: failed })
  }, 180_000)

  it('리뷰 4 · 바닥의 새 판: 두 바닥 검사는 다시 검사를 기다리고, 다시 검사는 새 바닥을 본다', async () => {
    const a = await boxWall()
    await a.throughTouch()
    await a.run('05-wall')
    const first = await openStage(a.target('05-wall'))
    expect(row(first.checks?.checks, 'boxFoot')).toMatchObject({ ok: true })
    expect(first.confirmWhy ?? null).toBeNull()

    const black = blankImage(T, T)
    for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) setPixel(black, x, y, '#000000')
    await publishMaterial(a.floor.asset, [black])
    const stale = await openStage(a.target('05-wall'))
    for (const id of ['boxFloor', 'boxFoot']) expect(row(stale.checks?.checks, id)).toMatchObject({ ok: false, level: 'block', amount: '다시 검사 필요' })
    expect(row(stale.checks?.checks, BOX_SEAMS_CHECK)).toMatchObject({ ok: true })
    expect(stale.confirmReason).toBeUndefined()
    await expect(confirmStage(a.target('05-wall'), hash(stale))).rejects.toThrow()

    const rechecked = await a.recheck('05-wall')
    expect(row(rechecked.checks?.checks, 'boxFoot')).toMatchObject({ ok: false, level: 'block' })
    expect(row(rechecked.checks?.checks, 'boxFoot')?.amount).not.toBe('다시 검사 필요')
    expect(rechecked.confirmReason?.checks).toContain('boxFoot')
  }, 180_000)

  it('손질에서 조각 가장자리를 칠하면 05가 이음을 막고, 04에서 되돌리면 통과한다', async () => {
    const a = await boxWall()
    await a.throughTouch()
    const clean = await a.picture('03-clean')

    // Paint the right edge column of the first variant's top piece in another colour of the palette.
    const touch = await openStage(a.target('04-touch'))
    const touchStore = new StageStore<PixelDocument>(a.asset, '04-touch')
    const { document } = (await touchStore.latestVersion())!
    const other = (y: number) => document.palette.find((color) => color !== pixelAt(clean, T - 1, y))!
    const cells = Array.from({ length: T }, (_, y) => ({ x: T - 1, y, color: other(y) }))
    const edited = await editTileWorkspace(a.target('04-touch'), touch.draft?.documentHash ?? documentHash(document), { kind: 'paint', cut: document.frames[0].id, cells })
    expect(hash(edited)).not.toBe(documentHash(document))
    await a.confirm('04-touch')

    // 05: the join check blocks, names the pieces and variants, and marks the edge cells.
    await chooseUpstreamIfAsked(a.target('05-wall'))
    const prepared = await prepareStageRun({ target: a.target('05-wall'), worker: script, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    const broken = await runPixelStage(prepared, await tempDir())
    if (broken.methodScript) throw new Error('픽셀 결과가 아닙니다')
    const seams = row(broken.checks, BOX_SEAMS_CHECK)
    expect(seams).toMatchObject({ ok: false, level: 'block' })
    expect(seams?.text).toMatch(/top 1–\S+ 2/)
    const marks = seams?.areas?.length ? seams.areas : seams?.cells.map(({ x, y }) => ({ x, y, width: 1, height: 1 })) ?? []
    expect(marks.some(({ x, width }) => x <= T - 1 && T - 1 < x + width)).toBe(true)

    // 04: 다시 검사 shows the same marks, and every marked cell can be painted there.
    const checked = await a.recheck('04-touch')
    const told = row(checked.checks?.checks, BOX_SEAMS_CHECK)
    expect(told).toMatchObject({ ok: false, level: 'notice' })
    const restored = await editTileWorkspace(a.target('04-touch'), hash(checked), { kind: 'restore-seams', cut: document.frames[0].id })
    const mended = await a.picture('04-touch')
    for (let y = 0; y < T; y++) expect(pixelAt(mended, T - 1, y)).toBe(pixelAt(clean, T - 1, y))
    expect(Buffer.from(mended.data).equals(Buffer.from(clean.data))).toBe(true)
    await confirmStage(a.target('04-touch'), hash(restored))

    await chooseUpstreamIfAsked(a.target('05-wall'))
    const finish = await a.run('05-wall')
    expect(row(finish.checks, BOX_SEAMS_CHECK)).toMatchObject({ ok: true, level: 'block' })
    expect((await a.confirm('05-wall')).state).toBe('confirmed')
  }, 180_000)
})

/** 05 after a new 04 version: 「새 판에서 다시」 when the stage asks. */
async function chooseUpstreamIfAsked(target: StageTarget): Promise<void> {
  const view = await openStage(target)
  if (view.state === 'upstream-changed') await chooseUpstream(target, '04-touch', 'restart')
}
