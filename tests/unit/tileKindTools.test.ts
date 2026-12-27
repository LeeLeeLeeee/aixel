import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import * as state from '../../src/core/stages/state'
import { describe, expect, it, vi } from 'vitest'
import materialPattern from '../../resources/rules/materialPattern.json'
import wallRules from '../../resources/rules/wallRules.json'
import { sha256 } from '../../src/core/hash'
import { exportTileFiles, wallJson } from '../../src/core/kinds/tileExport'
import { tileEditableMask, tileMortarCells } from '../../src/core/kinds/tileProtection'
import { pieceWallGuide, tilesetReferencePng, wallReferencePngs } from '../../src/core/kinds/tileReferences'
import { materialFinishOf, prepareTileRun, runTileMode, tileStageSpec } from '../../src/core/kinds/tileRun'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore, type VersionFile } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { stageContext } from '../../src/core/stages/character'
import { createKindAsset } from '../../src/core/stages/kinds'
import { saveStageArtifacts, stageArtifactsOf } from '../../src/core/stages/state'
import { editTileWorkspace, readTileWorkspace } from '../../src/core/stages/tileWorkspace'
import { framePng } from '../../src/core/kinds/run'
import { pixelDocument } from '../../src/core/stages/pictures'
import { tilesetCanvas, wallSlots, type TileKindSettings, type TilesetSettings } from '../../src/shared/tileKinds'
import { tempDir, tempLibrary } from './helpers'
import { gwFile, requirePrereqs } from '../testPrereqs'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const resourceRoot = process.cwd()
/** A tileset-ref.png game-workbench wrote (AIXEL_GW_ROOT, see testPrereqs). */
const { gw } = requirePrereqs('gw', 'python')
const GW_TILESET_REF = gwFile(gw ?? '', 'examples/sprite-lab/art/make/draft_cave_tiles/tileset-ref.png')
const COLORS = ['#253040', '#49586a', '#9aa5b8', '#e8742c']
const material: Extract<TileKindSettings, { kind: 'material' }> = { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 3 } }

const tileset = (layout: 16 | 47, view: TilesetSettings['view']): TilesetSettings => ({
  tileSize: 16, view, layout, upper: { source: 'words', description: '돌' }, lower: { source: 'words', description: '용암' }
})

/** A repeating stone pattern: every edge meets its opposite edge like the inside does. */
function stone(): Buffer {
  const image = blankImage(16, 16)
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, COLORS[(x * 3 + y * 5 + (x * y) % 3) % 3])
  return encodePng(image)
}

describe('참조 그림', () => {
  it.skipIf(!gw)('16장 쿼터뷰 섬 참조가 game-workbench의 tileset-ref.png와 같은 칸입니다', async () => {
    const ours = decodePng(tilesetReferencePng(tileset(16, 'quarter')))
    const theirs = decodePng(await readFile(GW_TILESET_REF))
    expect([ours.width, ours.height]).toEqual([theirs.width, theirs.height])
    expect(Buffer.from(ours.data).equals(Buffer.from(theirs.data))).toBe(true)
  })

  it('47장 섬 참조는 옆 견본까지 그리고 벽 틀은 02 캔버스와 같은 비율입니다', () => {
    const settings = tileset(47, 'top-down')
    const { width, height } = tilesetCanvas(settings)
    const picture = decodePng(tilesetReferencePng(settings, 1))
    expect([picture.width, picture.height]).toEqual([width, height])
    // The patch starts a tile right of the island (14 × 16px): upper material blue.
    expect(Array.from(picture.data.subarray((8 * width + 248) * 4, (8 * width + 248) * 4 + 3))).toEqual([0x2a, 0x6f, 0xdb])
    const wall = { view: 'quarter', tileSize: 16, height: 2, layout: 6, actor: null } as const
    const slots = wallSlots(wall)
    const { frame, room } = wallReferencePngs(wall)
    const scale = Math.floor(1024 / Math.max(slots.width, slots.height))
    expect([decodePng(frame).width, decodePng(frame).height]).toEqual([slots.width * scale, slots.height * scale])
    expect(decodePng(room).width).toBe(16 * 8 * scale)
  })
})

it.each([1, 2] as const)('위에서 본 %s칸 조각 틀의 윗면과 앞면을 1배로 칠합니다', (frontHeight) => {
  const wall = { view: 'top-down', tileSize: 32, frontHeight, actor: null } as const
  const { width, height, boxes } = wallSlots(wall)
  const picture = pieceWallGuide(wall)
  expect([picture.width, picture.height]).toEqual([width, height])
  const color = (piece: number, x: number, y: number) => pixelAt(picture, boxes[piece][0] + x, boxes[piece][1] + y)
  const rise = (frontHeight - 1) * 32
  const logical = blankImage(width, height)
  for (const i of [3, 4, 5, 6]) {
    const [px, py] = boxes[i]
    const raised = i === 3 || i === 5
    for (let y = 0; y < 32 + rise; y++) {
      const expected = raised && y >= 12 ? '#606060' : !raised && y < rise ? null : '#a0a0a0'
      expect(Array.from({ length: 32 }, (_, x) => color(i, x, y))).toEqual(Array(32).fill(expected))
      if (expected) for (let x = 0; x < 32; x++) setPixel(logical, px + x, py + y, expected)
    }
  }
  const editable = tileEditableMask({ kind: 'wall', wall }, logical, undefined, [])
  expect([3, 4, 5, 6].map((i) => {
    const [px, py] = boxes[i]
    const y = py + rise + (i % 2 ? 28 : 3)
    return [editable[y * width + px + 28], editable[y * width + px + 31]]
  })).toEqual([[1, 0], [1, 0], [1, 0], [1, 0]])
})

it.each([12, 6])('32px 위에서 본 벽의 %spx 윗면 경계를 보호합니다', (capHeight) => {
  const wall = { view: 'top-down', tileSize: 32, frontHeight: 1, capHeight, actor: null } as const
  const settings = { kind: 'wall', wall } as const
  const { width, height, boxes: [[px, py]] } = wallSlots(wall)
  const image = blankImage(width, height)
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) setPixel(image, px + x, py + y, '#808080')
  const editable = tileEditableMask(settings, image, undefined, [])
  expect([capHeight - 2, capHeight - 1, capHeight, capHeight + 1, 15, 16]
    .map((y) => editable[(py + y) * width + px + 8])).toEqual([1, 0, 0, 1, 1, 1])
  expect(tileStageSpec(settings)).toMatchObject({ wall: { capHeight } })
})

describe('벽 세트 wall.json', () => {
  it('game-workbench manifest와 같은 필드를 씁니다', () => {
    const value = wallJson({ tileSize: 16, height: 2, layout: 10 })
    expect(value).toMatchObject({ version: 1, view: 'quarter', tileWidth: 16, tileHeight: 8, columns: 10, high: { file: 'walls.png', height: 32 }, low: { file: 'walls-low.png', height: 8 }, fallback: wallRules.fallback })
    expect(value.pieces.map(({ role, mask, atlas }) => [role, mask, atlas])).toEqual(wallRules.pieces.slice(0, 10).map(([role, mask], i) => [role, mask, [i, 0]]))
    const original = wallJson({ tileSize: 32, height: 2, layout: 6 })
    expect(sha256(Buffer.from(JSON.stringify(original, null, 2) + '\n'))).toBe('3d3d297a70c225842a71b075d0bf9139c0a7f8b69380cb529de130149e294fdd')
  })
})

it.each([6, 10] as const)('벽 %s종에서 계단형 줄눈을 보존하고 고립된 무늬를 열어 둡니다', (layout) => {
  const wall = { view: 'quarter', tileSize: 16, height: 2, layout, actor: null } as const
  const settings = { kind: 'wall', wall } as const
  const { width, height, boxes: [[px, py]] } = wallSlots(wall)
  const image = blankImage(width, height)
  for (let y = 9; y <= 26; y++) for (let x = 0; x < 16; x++) setPixel(image, px + x, py + y, '#7d7d7d')
  const ridge = Array.from({ length: 6 }, (_, i) => ({ x: px + 1 + i, y: py + 12 + Math.floor(i / 2) }))
  for (const { x, y } of ridge) setPixel(image, x, y, '#777777')
  setPixel(image, px + 4, py + 22, '#5a5a5a')
  const mortar = tileMortarCells(settings, image)
  const indices = ridge.map(({ x, y }) => y * width + x)
  expect(mortar).toEqual(indices)
  for (const { x, y } of ridge) setPixel(image, x, y, '#7d7d7d')
  const editable = tileEditableMask(settings, image, undefined, mortar)
  expect(indices.every((index) => editable[index] === 0)).toBe(true)
  expect(editable[(py + 22) * width + px + 4]).toBe(1)
})

describe('02 kindSpec', () => {
  it('타일셋은 47장이면 옆 견본을 켜고 말로 고른 아래 재질을 넘깁니다', () => {
    expect(tileStageSpec({ kind: 'tileset', tileset: tileset(47, 'side') })).toEqual({
      kind: 'tileset', tileset: { tileSize: 16, view: 'side', layout: 47, variantPatch: true, lower: { source: 'words', description: '용암' } }
    })
    expect(tileStageSpec({ kind: 'tileset', tileset: { ...tileset(16, 'top-down'), lower: { source: 'asset', assetId: 'a' } } }))
      .toEqual({ kind: 'tileset', tileset: { tileSize: 16, view: 'top-down', layout: 16, variantPatch: false } })
  })
})

describe.skipIf(!pythonPath)('재질 05 실행과 내보내기', () => {
  it('한 장 갈래 초안 셋을 만들고, 그 컷으로 검사하고, tiles.png와 material.json을 냅니다', async () => {
    const { root } = await tempLibrary()
    const { asset } = await createCharacter(root, { name: '돌바닥', request: '동굴 돌바닥', gameId: null })
    const work = await tempDir()
    const options = { resourceRoot, pythonPath }
    const touch = pixelDocument(16, 16, COLORS, await asset.blobs.put(stone(), 'png'))
    const start = await runTileMode(asset, { mode: 'material-start', settings: material, document: touch }, work, options)
    expect(start.result.ok).toBe(true)
    expect(start.result.tiles?.map(({ file, cut }) => [file, cut])).toEqual([['tiles/1.png', null], ['tiles/2.png', null], ['tiles/3.png', null]])
    const finish = materialFinishOf(start.result, ['f1', 'f2', 'f3'])
    expect(finish).toEqual({ kind: 'material', route: 'drafts', swatch: null })

    const cels: Record<string, { image: { hash: string; ext: string }; x: number; y: number; z: number }> = {}
    for (const [i, id] of ['f1', 'f2', 'f3'].entries()) {
      cels[id] = { image: await asset.blobs.put(start.pictures.get(`tiles/${i + 1}.png`)!, 'png'), x: 0, y: 0, z: 0 }
    }
    const draft: PixelDocument = { ...touch, frames: ['f1', 'f2', 'f3'].map((id) => ({ id, durationMs: 100 })), layers: [{ ...touch.layers[0], kind: 'pixel', cels } as PixelDocument['layers'][number]] }
    const { request, pictures } = await prepareTileRun(asset, { mode: 'material-check', settings: material, document: draft, finish })
    expect(Object.keys(pictures)).toEqual(['tiles/1.png', 'tiles/2.png', 'tiles/3.png'])
    expect(request.args.swatch).toBeNull()
    const check = await runTileMode(asset, { mode: 'material-check', settings: material, document: draft, finish }, work, options)
    expect(check.result.material).toEqual(start.result.material)
    const density = materialPattern.densityCheck.id
    const motif = materialPattern.motifCheck.id
    expect(check.checks.map(({ id }) => id)).toEqual(['fits', 'palette', 'alpha', 'variants', 'edges', 'seams', density, motif])
    expect(check.checks.find(({ id }) => id === density)).toMatchObject({ id: density, level: 'notice' })
    for (const id of [density, motif]) {
      expect(start.checks.find((item) => item.id === id)).toEqual(check.checks.find((item) => item.id === id))
    }

    const version = { document: draft } as VersionFile<PixelDocument>
    const out = await exportTileFiles(asset, version, material, finish, { ...options, workRoot: work })
    expect(out.files.map(({ path }) => path)).toEqual(['tiles.png', 'material.json'])
    const sheet = decodePng(out.files[0].bytes)
    expect([sheet.width, sheet.height]).toEqual([48, 16])
    expect(JSON.parse(Buffer.from(out.files[1].bytes).toString())).toEqual(start.result.material)
    expect(out.assetJson).toEqual({ version: 1, kind: 'material', palette: { file: null, colors: COLORS } })
  })

  it('견본이 모자라면 실패와 찾은 장수를 돌려주고 타일은 내지 않습니다', async () => {
    const { root } = await tempLibrary()
    const { asset } = await createCharacter(root, { name: '돌바닥', request: '동굴 돌바닥', gameId: null })
    const halves = blankImage(48, 48)
    for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) setPixel(halves, x, y, x < 24 ? COLORS[0] : COLORS[2])
    const touch = pixelDocument(16, 16, COLORS, await asset.blobs.put(stone(), 'png'))
    touch.layers.unshift({ id: 'swatch', name: 'swatch', visible: false, kind: 'reference', image: await asset.blobs.put(encodePng(halves), 'png'), x: 0, y: 0 })
    const output = await runTileMode(asset, { mode: 'material-start', settings: material, document: touch }, await tempDir(), { resourceRoot, pythonPath })
    expect(output.result.ok).toBe(false)
    expect(output.result.failure?.cause).toBe('design')
    expect(output.result.tiles).toEqual([])
    expect(output.checks.find(({ id }) => id === 'swatchVariants')).toMatchObject({ ok: false, level: 'block', amount: '1장 / 3장' })
  })
})

it.each([
  ['벽돌', (x, y) => y === 4 || y === 10 || x === (y > 4 && y < 10 ? 9 : 5), true],
  ['돌바닥', (x, y) => x >= 2 && x <= 12 && y >= 4 && y <= 10 && (y === 4 || y === 10 || x === 2 || x === 7 || x === 12), true],
  ['나무판', (x, y) => x === 3 || x === 11, true],
  ['흙', (x, y) => y === 6 && x >= 6 && x <= 8, false],
  ['물', (x, y) => x >= 4 && x <= 10 && y === 5 + Math.floor(x / 2), false],
  ['밤하늘', (x, y) => [105, 120, 121, 135, 136].includes(y * 16 + x), false]
] as [string, (x: number, y: number) => boolean, boolean][])('%s 재질에서 이음이나 연속된 닫힌 무늬만 보호합니다', (_, line, protect) => {
  const image = blankImage(16, 16)
  const pins: number[] = []
  for (let i = 0; i < 256; i++) {
    const x = i % 16
    const y = Math.floor(i / 16)
    // T자와 모서리 꼭짓점은 양쪽이 밝은 줄이 아니어서 처음부터 후보에서 빠진다.
    const joint = (line(x - 1, y) || line(x + 1, y)) && (line(x, y - 1) || line(x, y + 1))
    if (line(x, y) && !(protect && joint)) pins.push(i)
    setPixel(image, x, y, line(x, y) ? '#39476a' : '#414f73')
  }
  expect(tileMortarCells(material, image)).toEqual(protect ? pins : [])
  const saved = tileEditableMask(material, image, undefined, pins)
  for (const i of pins) expect(saved[i]).toBe(protect ? 0 : 1)
})

it('기존 재질의 줄눈을 첫 획에 고정하고 되돌리기와 다시 하기에 포함합니다', async () => {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: '줄눈 재질', request: '줄눈 재질', gameId: null, settings: material })
  const [light, dark] = ['#a0a0a0', '#606060']
  const image = blankImage(16, 16)
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, y === 8 && x <= 7 ? dark : light)
  const doc = pixelDocument(16, 16, [light, dark], await asset.blobs.put(encodePng(image), 'png'))
  const cut = doc.frames[0].id
  const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '04-touch' }
  const store = new StageStore<PixelDocument>(asset, target.stageId)
  await store.createDraft(doc, 'human')
  const edit = async (change: Parameters<typeof editTileWorkspace>[2]) =>
    editTileWorkspace(target, documentHash((await store.readDraft()).document), change)
  const paint = (x: number, y: number, color = dark) => edit({ kind: 'paint', cut, cells: [{ x, y, color }] })
  const pinned = { [cut]: Array.from({ length: 8 }, (_, x) => 8 * 16 + x) }
  const original = state.viewStage
  const view = vi.spyOn(state, 'viewStage').mockImplementationOnce(async (...args) => {
    expect(existsSync(resolve(asset.dir, '.stage-graph-lock'))).toBe(false)
    return original(...args)
  })
  try {
    const result = await paint(2, 4)
    expect(result.savedHash).toBe(documentHash((await store.readDraft()).document))
  } finally {
    view.mockRestore()
  }
  expect((await store.readDraft()).document.tileMortar).toEqual(pinned)
  await edit({ kind: 'undo' })
  expect((await store.readDraft()).document.tileMortar).toBeUndefined()
  await edit({ kind: 'redo' })
  expect((await store.readDraft()).document.tileMortar).toEqual(pinned)
  for (let y = 4; y <= 7; y++) for (let x = 2; x <= (y === 7 ? 5 : 10); x++) {
    if (x !== 2 || y !== 4) await paint(x, y)
  }
  const before = (await store.readDraft()).document
  await expect(paint(6, 8, light)).rejects.toThrow('보호 칸')
  const after = (await store.readDraft()).document
  expect(documentHash(after)).toBe(documentHash(before))
  expect(after.tileMortar).toEqual(pinned)
  expect(pixelAt(decodePng(await framePng(asset, after, cut)), 6, 8)).toBe(dark)
  const repair = Buffer.from((await readTileWorkspace(target))?.cuts[0].protectedRepair ?? '', 'base64')
  expect([...repair.keys()].filter((i) => repair[i])).toEqual(pinned[cut].slice(1))
  const fix = (x: number) => edit({ kind: 'paint', cut, repairProtected: true, cells: [{ x, y: 8, color: light }] })
  await expect(fix(0)).rejects.toThrow('줄눈')
  await expect(fix(9)).rejects.toThrow('줄눈')
  await fix(6)
  expect(pixelAt(decodePng(await framePng(asset, (await store.readDraft()).document, cut)), 6, 8)).toBe(light)
  await expect(paint(6, 8)).rejects.toThrow('보호 칸')
  await edit({ kind: 'undo' })
  expect(documentHash((await store.readDraft()).document)).toBe(documentHash(before))
})

it('W82 Tkind: 재질 마무리에 고른 변형의 복사본을 줄눈과 함께 끝에 더하고, 다섯 장에서 멈추고, 되돌립니다', async () => {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: '변형 재질', request: '변형 재질', gameId: null, settings: material })
  const doc = pixelDocument(16, 16, COLORS.slice(0, 3), await asset.blobs.put(stone(), 'png'))
  const first = doc.frames[0].id
  doc.finish = { kind: 'material', route: 'drafts', swatch: null }
  doc.tileMortar = { [first]: [3, 4] }
  const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '05-material' }
  const store = new StageStore<PixelDocument>(asset, target.stageId)
  await store.createDraft(doc, 'human')
  const edit = async (change: Parameters<typeof editTileWorkspace>[2]) =>
    editTileWorkspace(target, documentHash((await store.readDraft()).document), change)
  await edit({ kind: 'add-variant', cut: first })
  const added = (await store.readDraft()).document
  expect(added.frames).toHaveLength(2)
  const copy = added.frames[1].id
  expect(await framePng(asset, added, copy)).toEqual(await framePng(asset, added, first))
  expect(added.tileMortar).toEqual({ [first]: [3, 4], [copy]: [3, 4] })
  await edit({ kind: 'add-variant', cut: copy })
  await edit({ kind: 'add-variant', cut: first })
  await edit({ kind: 'add-variant', cut: first })
  await expect(edit({ kind: 'add-variant', cut: first })).rejects.toThrow('5장까지')
  expect((await store.readDraft()).document.frames).toHaveLength(5)
  await edit({ kind: 'undo' })
  await edit({ kind: 'undo' })
  await edit({ kind: 'undo' })
  await edit({ kind: 'undo' })
  expect(documentHash((await store.readDraft()).document)).toBe(documentHash(doc))
  // Only a material's 마무리 gets variants.
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(doc, 'human')
  await expect(editTileWorkspace({ ...target, stageId: '04-touch' }, documentHash(doc), { kind: 'add-variant', cut: first })).rejects.toThrow('재질 마무리')
})

it('잘린 벽 레이어 밖의 보호 칸을 연달아 고쳐도 다른 칸의 알파를 보존합니다', async () => {
  const { root } = await tempLibrary()
  const wall = { view: 'quarter', tileSize: 16, height: 1, layout: 6, actor: null } as const
  const { asset } = await createKindAsset({ root, name: '잘린 벽', request: '잘린 벽', gameId: null, settings: { kind: 'wall', wall } })
  const { width, height, boxes: [[px, py]] } = wallSlots(wall)
  const x = px + 7, y = py + 12
  const small = blankImage(1, 1)
  setPixel(small, 0, 0, COLORS[0])
  small.data[3] = 128
  const doc = pixelDocument(width, height, COLORS)
  doc.layers = [{ id: 'body', name: '몸', kind: 'pixel', visible: true,
    cels: { f1: { x, y, z: 0, image: await asset.blobs.put(encodePng(small), 'png') } } }]
  const target = { root, assetId: asset.meta.assetId, stageId: '05-wall' }
  const stage = new StageStore<PixelDocument>(asset, target.stageId)
  await stage.createDraft(doc, 'human')
  await saveStageArtifacts(await stageContext(target), doc, {
    checks: [{ id: 'alpha', label: '윤곽과 투명도', ok: false, level: 'block', text: '구멍이 있습니다.',
      frameId: 'f1', amount: '2칸 이상', cells: [{ x, y: y - 1 }, { x, y: y + 1 }], cellCount: 2, candidateId: null, proposalId: null }],
    proposals: []
  })
  const read = async () => (await stage.readDraft()).document
  const mask = async () => Buffer.from((await readTileWorkspace(target))?.cuts[0].protectedRepair ?? '', 'base64')
  const repair = async (yy: number) => editTileWorkspace(target, documentHash(await read()), {
    kind: 'paint', cut: 'f1', repairProtected: true, cells: [{ x, y: yy, color: COLORS[0] }]
  })
  expect((await mask())[(y - 1) * width + x]).toBe(1)
  await repair(y - 1)
  expect(await stageArtifactsOf(asset, target.stageId, await read())).toBeNull()
  expect(pixelAt(decodePng(await framePng(asset, await read())), x, y)).toBe(`${COLORS[0]}80`)
  const afterFirst = await mask()
  expect([afterFirst[(y - 1) * width + x], afterFirst[(y + 1) * width + x]]).toEqual([0, 1])
  await repair(y + 1)
  const final = await read()
  const result = decodePng(await framePng(asset, final))
  expect([pixelAt(result, x, y - 1), pixelAt(result, x, y), pixelAt(result, x, y + 1)])
    .toEqual([COLORS[0], `${COLORS[0]}80`, COLORS[0]])
  expect((await mask())[y * width + x]).toBe(1)
  await stage.saveEdit({ baseHash: documentHash(final), author: 'human', reason: '컷 길이 조절',
    changes: [{ type: 'value', path: ['frames'], before: [{ id: 'f1', durationMs: 100 }], after: [{ id: 'f1', durationMs: 200 }] }] })
  expect((await mask()).length).toBe(0)
})
