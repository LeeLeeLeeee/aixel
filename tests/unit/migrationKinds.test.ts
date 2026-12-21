import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { readJson, writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths, type Library } from '../../src/core/library'
import { parseAsepriteForComparison } from '../../src/core/methods/pixel/aseprite'
import { compare, prepare, survey } from '../../src/core/migration'
import { blankImage, encodePng, paste, setPixel, type Rgba } from '../../src/core/png'
import { openStage } from '../../src/core/stages'
import type { MigrationCommandResult, MigrationPrepareRequest, MigrationSurveyResult } from '../../src/shared/migration'
import { tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, rename: vi.fn(fs.rename) }
})

const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: process.cwd(), pythonPath }
const STONE = '#49586a'
const LAVA = '#e8742c'
const ID = { rock: '0bfd4e11-19b4-42f7-82b4-9737d2faa9a1', stone: '0bfd4e11-19b4-42f7-82b4-9737d2faa9a2', tiles: '0bfd4e11-19b4-42f7-82b4-9737d2faa9a3', hero: '0bfd4e11-19b4-42f7-82b4-9737d2faa9a4' }

const value = <T>(result: MigrationCommandResult<T>): T => {
  if (!result.ok) throw new Error(JSON.stringify(result))
  return result.value
}

function solid(width: number, height: number, color: string): Rgba {
  const image = blankImage(width, height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) setPixel(image, x, y, color)
  return image
}

const spec = (kind: string, fields: Record<string, unknown>) => ({ version: 1, kind, ...fields, criteria: { palette: { file: null, colors: [STONE, LAVA, '#14121a'] } } })

/** A game copy with a registered prop `rock`, material `stone` and 16-tile tileset `tiles` on `stone`, each with its make folder. */
async function kindsGame() {
  const game = await tempDir()
  await writeFile(join(game, 'project.godot'), '')
  const reg = (name: string) => join(game, 'assets', 'characters', name)
  const make = (name: string) => join(game, 'art', 'make', name)
  for (const name of ['rock', 'stone', 'tiles']) {
    await mkdir(reg(name), { recursive: true })
    await mkdir(join(make(name), '04-touch'), { recursive: true })
  }
  const rock = blankImage(8, 16)
  paste(rock, solid(6, 6, STONE), 1, 10)
  await writeFile(join(reg('rock'), 'rock.png'), encodePng(rock))
  await writeFile(join(make('rock'), '04-touch', 'base.png'), encodePng(rock))
  await writeJsonAtomic(join(reg('rock'), 'asset.json'), { version: 1, kind: 'prop', motions: { rock: { frameWidth: 8, frameHeight: 16, frameCount: 1 } } })
  await writeJsonAtomic(join(reg('rock'), 'prop.json'), { footprint: [1, 1], tileSize: 8, anchor: [4, 16], collision: { x: 1, y: 13, width: 6, height: 3 } })
  await writeJsonAtomic(join(make('rock'), 'spec.json'), spec('prop', { prop: { footprint: [1, 1], tileSize: 8, heightAllowance: 1, shadow: true, view: 'side' } }))

  const tile = solid(8, 8, STONE)
  await writeFile(join(reg('stone'), 'tiles.png'), encodePng(tile))
  await writeFile(join(make('stone'), '04-touch', 'base.png'), encodePng(tile))
  await writeJsonAtomic(join(reg('stone'), 'asset.json'), { version: 1, kind: 'material', motions: { tiles: { frameWidth: 8, frameHeight: 8, frameCount: 1 } } })
  const seam = (edge: string) => ({ edge, severity: 'pass' })
  await writeJsonAtomic(join(reg('stone'), 'material.json'), { version: 1, tileSize: 8, repeat: 'both', variants: 1, seams: [['left', 'right', 'top', 'bottom'].map(seam)] })
  await writeJsonAtomic(join(make('stone'), 'spec.json'), spec('material', { material: { tileSize: 8, repeat: 'both', variants: 1, view: 'side' } }))

  const sheet = solid(64, 16, STONE)
  await writeFile(join(reg('tiles'), 'tiles.png'), encodePng(sheet))
  await writeFile(join(reg('tiles'), 'lower.png'), encodePng(tile))
  await writeFile(join(make('tiles'), '04-touch', 'base.png'), encodePng(solid(104, 104, STONE)))
  await writeJsonAtomic(join(reg('tiles'), 'asset.json'), { version: 1, kind: 'tileset', motions: { tiles: { frameWidth: 64, frameHeight: 16, frameCount: 1 } } })
  await writeJsonAtomic(join(reg('tiles'), 'tileset.json'), {
    version: 1, layout: 16, tileSize: 8, view: 'side', tileWidth: 8, tileHeight: 8, columns: 8,
    tiles: Array.from({ length: 16 }, (_, i) => ({ index: i, bitmask: i, atlas: [i % 8, Math.floor(i / 8)], source: [0, 0] })),
    pairs: 128, mismatches: [], lower: null
  })
  await writeJsonAtomic(join(make('tiles'), 'spec.json'), spec('tileset', { tileset: { tileSize: 8, view: 'side', layout: 16, upper: { source: 'asset', name: 'stone' }, lower: { source: 'words', description: '식은 용암' } } }))
  return game
}

async function surveyed(lib: Library, game: string): Promise<MigrationSurveyResult> {
  return value(await survey({ source: { mode: 'game', root: game, gameId: 'g' }, library: { root: lib.root, libraryId: lib.info.libraryId }, reservedElsewhere: [] }))
}

function request(lib: Library, game: string, entries: MigrationSurveyResult, name: string, assetId: string): MigrationPrepareRequest {
  const entry = entries.entries.find((e) => e.source.name === name)
  if (!entry) throw new Error(`no ${name}`)
  return { library: { root: lib.root, libraryId: lib.info.libraryId }, sourceRoot: game, gameId: 'g', planId: 'plan-1', entryId: name, assetId, source: entry.source }
}

async function prepareAndCompare(req: MigrationPrepareRequest) {
  const prepared = value(await prepare(req, options))
  return { prepared, comparison: value(await compare({ ...req, prepared })) }
}

describe('M7a 소품, 재질, 타일셋 이전', () => {
  it('조사는 세 종류를 확인할 검사와 함께 대기로 두고, 타일셋은 재질을 참조로 적습니다', async () => {
    const lib = await tempLibrary('g')
    const game = await kindsGame()
    const byName = Object.fromEntries((await surveyed(lib, game)).entries.map((e) => [e.source.name, e]))
    expect(byName.rock).toMatchObject({ status: { state: 'pending' }, source: { kind: 'prop', destination: { mode: 'registered', makerDir: 'art/make/rock' } } })
    expect(byName.rock.source.basis.checks.map(({ check }) => check)).toEqual(expect.arrayContaining(['prop-anchor', 'collision', 'pixels']))
    expect(byName.stone.source.basis.checks.map(({ check }) => check)).toEqual(expect.arrayContaining(['material-repeat', 'variants', 'tile-seams']))
    expect(byName.tiles.source.references).toEqual([{ file: 'art/make/tiles/spec.json', kind: 'asset', value: 'stone' }])
    expect(byName.tiles.source.basis.checks.map(({ check }) => check)).toEqual(expect.arrayContaining(['tileset-layout', 'terrain-links', 'variants']))
  })

  it('소품은 04와 마무리(기준점, 충돌 영역)로 옮겨 묶음이 게임 파일과 같습니다', async () => {
    const lib = await tempLibrary('g')
    const game = await kindsGame()
    const { prepared, comparison } = await prepareAndCompare(request(lib, game, await surveyed(lib, game), 'rock', ID.rock))
    expect((await openAsset(lib, ID.rock)).meta.profile).toEqual({ gameId: 'g', version: 1 })
    expect(prepared.heads).toEqual([{ state: 'confirmed', stageId: '04-touch', version: 1 }, { state: 'confirmed', stageId: '05-prop', version: 1 }])
    expect(comparison.results.every(({ result }) => result === 'same')).toBe(true)
    expect(await readJson(join(lib.root, ...`assets/${ID.rock}/migration/bundle/prop.json`.split('/')))).toEqual({ footprint: [1, 1], tileSize: 8, anchor: [4, 16], collision: { x: 1, y: 13, width: 6, height: 3 } })
  })

  it.skipIf(!pythonPath)('제작 설정 없이 등록한 맵의 시점과 소품·재질·타일셋 자료로 확정판을 복원합니다', async () => {
    const lib = await tempLibrary('g')
    const game = await kindsGame()
    await Promise.all(['rock', 'stone', 'tiles'].map((name) => rm(join(game, 'art', 'make', name, 'spec.json'))))
    const reg = join(game, 'assets', 'characters')
    await writeJsonAtomic(join(reg, 'map', 'map.json'), { view: 'side' })
    const tiles = join(reg, 'tiles', 'tileset.json')
    await writeJsonAtomic(tiles, { ...await readJson(tiles) as Record<string, unknown>, materials: { upper: 'asset:stone', lower: 'words:식은 용암' } })

    const material = join(reg, 'stone', 'material.json')
    const selfSeams = ['left', 'right', 'top', 'bottom'].map((edge) => ({ edge, severity: 'pass' }))
    const mixedSeams = [[1, 2], [2, 1]].flatMap(([from, to]) => ['horizontal', 'vertical'].map((axis) => ({
      axis, from, to, difference: 0, inside: 0, threshold: 8, score: 0, ok: true, severity: 'pass',
      detail: '이음새 차이가 무늬 안의 차이와 비슷합니다'
    })))
    const variants = solid(16, 8, STONE)
    paste(variants, solid(2, 2, '#51586a'), 11, 3)
    await writeFile(join(reg, 'stone', 'tiles.png'), encodePng(variants))
    await writeJsonAtomic(join(reg, 'stone', 'asset.json'), { version: 1, kind: 'material', motions: { tiles: { frameWidth: 16, frameHeight: 8, frameCount: 1 } } })
    await writeJsonAtomic(material, { ...await readJson(material) as Record<string, unknown>, variants: 2, seams: [selfSeams, selfSeams], mixedSeams })

    const entries = await surveyed(lib, game)
    for (const name of ['rock', 'stone', 'tiles'] as const) {
      expect(entries.entries.find((entry) => entry.source.name === name)?.status.state).toBe('pending')
      const { comparison } = await prepareAndCompare(request(lib, game, entries, name, ID[name]))
      expect(comparison.results.filter(({ result }) => result !== 'same')).toEqual([])
    }
    expect(entries.entries.find((entry) => entry.source.name === 'tiles')?.source.references).toEqual([
      { file: 'assets/characters/tiles/tileset.json', kind: 'asset', value: 'stone' }
    ])
    const view = await openStage({ root: lib.root, assetId: ID.rock, stageId: '05-prop' })
    expect(view.checks?.subject).toEqual({ kind: 'version', version: 1 })
    expect(view.checks?.checks).toContainEqual(expect.objectContaining({ id: 'migration-finish', level: 'notice', ok: true }))
    expect(view.checks?.checks).not.toContainEqual(expect.objectContaining({ id: 'finish-run', ok: false }))
  })

  it.skipIf(!pythonPath)('재질과 타일셋은 05 확정값으로 옮기고, 타일셋은 먼저 옮긴 재질 에셋에 이어집니다', async () => {
    const lib = await tempLibrary('g')
    const game = await kindsGame()
    const entries = await surveyed(lib, game)
    const tiles = request(lib, game, entries, 'tiles', ID.tiles)
    expect(await prepare(tiles, options)).toMatchObject({ ok: false, deferred: { reason: 'missing-source' } })

    const stone = await prepareAndCompare(request(lib, game, entries, 'stone', ID.stone))
    expect(stone.prepared.heads.map(({ stageId }) => stageId)).toEqual(['04-touch', '05-material'])
    expect(stone.comparison.results.filter(({ result }) => result !== 'same')).toEqual([])

    const { prepared, comparison } = await prepareAndCompare(tiles)
    expect(comparison.results.filter(({ result }) => result !== 'same')).toEqual([])
    const exportJson = await readJson(join(lib.root, ...`assets/${ID.tiles}/migration/bundle/export.json`.split('/')))
    expect(exportJson).toMatchObject({ kind: 'tileset', materials: { upper: { source: 'asset', assetId: ID.stone, name: 'stone' }, lower: { source: 'words', description: '식은 용암' } } })
    expect(prepared.heads.map(({ stageId }) => stageId)).toEqual(['04-touch', '05-tileset'])
    expect(await readJson(join(lib.root, 'assets', ID.tiles, 'asset-inputs.json'))).toMatchObject({ choices: [{ slot: 'upper', assetId: ID.stone }] })
  })

  it.skipIf(!pythonPath)('aixel 검사가 다시 센 값이 게임 tileset.json과 다르면 그 검사를 different로 둡니다', async () => {
    const lib = await tempLibrary('g')
    const game = await kindsGame()
    const path = join(game, 'assets', 'characters', 'tiles', 'tileset.json')
    await writeJsonAtomic(path, { ...await readJson(path) as Record<string, unknown>, pairs: 127 })
    const entries = await surveyed(lib, game)
    await prepareAndCompare(request(lib, game, entries, 'stone', ID.stone))
    const { comparison } = await prepareAndCompare(request(lib, game, entries, 'tiles', ID.tiles))
    expect(comparison.results.filter(({ result }) => result !== 'same')).toEqual([
      expect.objectContaining({ check: 'tile-seams', result: 'different', message: 'pairs: 게임 127, 묶음 128' })
    ])
  })

  it('등록 그림과 다른 손질본은 보류하고, 등록 그림을 고르면 그 손질본을 빼고 옮깁니다', async () => {
    const lib = await tempLibrary('g')
    const game = await kindsGame()
    const stale = blankImage(8, 16)
    paste(stale, solid(4, 4, LAVA), 2, 12)
    await writeFile(join(game, 'art', 'make', 'rock', '04-touch', 'base.png'), encodePng(stale))
    const entries = await surveyed(lib, game)
    const rock = entries.entries.find((e) => e.source.name === 'rock')
    expect(rock?.status).toMatchObject({ state: 'deferred', reason: 'comparison-differs', candidates: ['assets/characters/rock/rock.png', 'art/make/rock/04-touch/base.png'] })

    const req = request(lib, game, entries, 'rock', ID.rock)
    expect(await prepare({ ...req, recheck: { entryId: 'rock', lastEdit: 'art/make/rock/04-touch/base.png' } }, options)).toMatchObject({ ok: false, deferred: { reason: 'unsupported-data' } })
    expect(await prepare({ ...req, recheck: { entryId: 'rock', lastEdit: 'nope.png' } }, options)).toMatchObject({ ok: false, deferred: { reason: 'ambiguous-source' } })
    const prepared = value(await prepare({ ...req, recheck: { entryId: 'rock', lastEdit: 'assets/characters/rock/rock.png' } }, options))
    expect(prepared.lastEdit).toBe('assets/characters/rock/rock.png')
    expect(prepared.basis?.checks.some(({ site }) => site.originalPath === 'art/make/rock/04-touch/base.png')).toBe(false)
    const comparison = value(await compare({ ...req, prepared }))
    expect(comparison.results.every(({ result }) => result === 'same')).toBe(true)
    expect(comparison.results.some(({ originalPath }) => originalPath === 'art/make/rock/04-touch/base.png')).toBe(false)
  })

  it('캐릭터는 등록 PNG와 다른 손수정 Aseprite를 골라 그 컷으로 옮기거나, PNG를 골라 그대로 옮깁니다', async () => {
    const fixture = join(process.cwd(), 'tests', 'fixtures', 'm1-pixel.aseprite')
    const { document } = parseAsepriteForComparison(await readFile(fixture))
    for (const pick of ['assets/characters/hero/idle.aseprite', 'assets/characters/hero/idle.png']) {
      const lib = await tempLibrary('g')
      const game = await tempDir()
      await writeFile(join(game, 'project.godot'), '')
      const hero = join(game, 'assets', 'characters', 'hero')
      await mkdir(hero, { recursive: true })
      const { width, height } = document
      const count = document.frames.length
      const sheet = blankImage(width * count, height)
      setPixel(sheet, 0, 0, STONE)
      await writeFile(join(hero, 'idle.png'), encodePng(sheet))
      await copyFile(fixture, join(hero, 'idle.aseprite'))
      await writeJsonAtomic(join(hero, 'asset.json'), { version: 1, motions: { idle: { frameWidth: width, frameHeight: height, frameCount: count } } })
      const entries = await surveyed(lib, game)
      expect(entries.entries[0].status).toMatchObject({ reason: 'comparison-differs', candidates: ['assets/characters/hero/idle.png', 'assets/characters/hero/idle.aseprite'] })
      const req = request(lib, game, entries, 'hero', ID.hero)
      const prepared = value(await prepare({ ...req, recheck: { entryId: 'hero', lastEdit: pick } }, options))
      expect(prepared.lastEdit).toBe(pick)
      const comparison = value(await compare({ ...req, prepared }))
      expect(comparison.results.filter(({ result }) => result !== 'same')).toEqual([])
      expect(comparison.results.find(({ check }) => check === 'pixels')?.originalPath).toBe(pick)
    }
  })
})

const ITEM_ID = { hero: '0bfd4e11-19b4-42f7-82b4-9737d2faa9b1', sword: '0bfd4e11-19b4-42f7-82b4-9737d2faa9b2', potion: '0bfd4e11-19b4-42f7-82b4-9737d2faa9b3', wall: '0bfd4e11-19b4-42f7-82b4-9737d2faa9b4' }
const WALL_PIECES = [['straight-x', 68], ['straight-y', 17], ['back-corner', 20], ['front-corner', 65], ['end-x', 64], ['end-y', 1]] as const

/**
 * A game copy with a registered character `hero`, a held item `sword` whose four poses are made for hero, an item
 * `potion` nobody holds and a 6-piece wall set `stonewall` (tile 8, height 1), each item and the wall with its make folder.
 */
async function itemsWallsGame() {
  const game = await tempDir()
  await writeFile(join(game, 'project.godot'), '')
  const reg = (name: string) => join(game, 'assets', 'characters', name)
  const make = (name: string) => join(game, 'art', 'make', name)
  for (const name of ['hero', 'sword', 'potion', 'stonewall']) await mkdir(reg(name), { recursive: true })
  for (const name of ['sword', 'potion', 'stonewall']) await mkdir(join(make(name), '04-touch'), { recursive: true })

  const hero = blankImage(16, 16)
  paste(hero, solid(6, 12, STONE), 5, 4)
  await writeFile(join(reg('hero'), 'idle.png'), encodePng(hero))
  await writeJsonAtomic(join(reg('hero'), 'asset.json'), { version: 1, motions: { idle: { frameWidth: 16, frameHeight: 16, frameCount: 1 } } })

  const blade = blankImage(16, 16)
  paste(blade, solid(8, 8, LAVA), 4, 4)
  await writeFile(join(reg('sword'), 'sword.png'), encodePng(blade))
  await writeFile(join(make('sword'), '04-touch', 'base.png'), encodePng(blade))
  const sheet = blankImage(64, 16)
  for (let i = 0; i < 4; i++) paste(sheet, solid(8, 8, i % 2 ? STONE : LAVA), i * 16 + 4, 4)
  await writeFile(join(reg('sword'), 'sword.poses.png'), encodePng(sheet))
  const angles = { held: -30, raised: 110, swing_a: 20, swing_b: -70 }
  const poses = Object.fromEntries(Object.entries(angles).map(([pose, angle], cell) => [pose, { cell, grip: [5, 10], tip: [10, 5], angle }]))
  await writeJsonAtomic(join(reg('sword'), 'item.json'), { size: 16, grip: [5, 10], poseSet: { version: 1, sheet: 'sword.poses.png', poses, madeFor: 'hero' }, combat: { damage: { add: 2, multiply: 1 }, skills: [] } })
  await writeJsonAtomic(join(reg('sword'), 'asset.json'), { version: 1, kind: 'item', motions: { sword: { frameWidth: 16, frameHeight: 16, frameCount: 1 } } })
  await writeJsonAtomic(join(make('sword'), 'spec.json'), spec('item', { char: 'sword', item: { size: 16, held: true, madeFor: 'hero' } }))

  const potion = blankImage(16, 16)
  paste(potion, solid(4, 6, LAVA), 6, 6)
  await writeFile(join(reg('potion'), 'potion.png'), encodePng(potion))
  await writeFile(join(make('potion'), '04-touch', 'base.png'), encodePng(potion))
  await writeJsonAtomic(join(reg('potion'), 'item.json'), { size: 16, grip: null })
  await writeJsonAtomic(join(reg('potion'), 'asset.json'), { version: 1, kind: 'item', motions: { potion: { frameWidth: 16, frameHeight: 16, frameCount: 1 } } })
  await writeJsonAtomic(join(make('potion'), 'spec.json'), spec('item', { char: 'potion', item: { size: 16, held: false } }))

  // wallSlots(tile 8, height 1, 6 pieces): a 64×48 frame, pieces 8×12 at x 8, 28, 48 and y 7, 29.
  const frame = blankImage(64, 48)
  for (const [i, x] of [8, 28, 48].entries()) for (const y of [7, 29]) paste(frame, solid(8, 12, i ? STONE : LAVA), x, y)
  await writeFile(join(make('stonewall'), '04-touch', 'base.png'), encodePng(frame))
  const high = blankImage(48, 12)
  for (let i = 0; i < 6; i++) paste(high, solid(8, 12, i % 3 ? STONE : LAVA), i * 8, 0)
  await writeFile(join(reg('stonewall'), 'walls.png'), encodePng(high))
  await writeFile(join(reg('stonewall'), 'walls-low.png'), encodePng(solid(48, 8, STONE)))
  await writeJsonAtomic(join(reg('stonewall'), 'wall.json'), {
    version: 1, tileSize: 8, view: 'quarter', tileWidth: 8, tileHeight: 4, columns: 6, high: { file: 'walls.png', height: 8 }, low: { file: 'walls-low.png', height: 4 },
    pieces: WALL_PIECES.map(([role, mask], index) => ({ index, role, mask, atlas: [index, 0] })), fallback: 3
  })
  await writeJsonAtomic(join(reg('stonewall'), 'asset.json'), { version: 1, kind: 'wall', motions: { walls: { frameWidth: 48, frameHeight: 12, frameCount: 1 }, 'walls-low': { frameWidth: 48, frameHeight: 8, frameCount: 1 } } })
  await writeJsonAtomic(join(make('stonewall'), 'spec.json'), spec('wall', { char: 'stonewall', wall: { view: 'quarter', tileSize: 8, height: 1, layout: 6 } }))
  return game
}

describe('M7a 아이템, 벽 세트 이전', () => {
  it('조사는 아이템과 벽 세트를 검사와 함께 대기로 두고, 네 자세가 있는 아이템은 들 캐릭터를 참조로 적습니다', async () => {
    const lib = await tempLibrary('g')
    const game = await itemsWallsGame()
    const byName = Object.fromEntries((await surveyed(lib, game)).entries.map((e) => [e.source.name, e]))
    expect(byName.sword).toMatchObject({ status: { state: 'pending' }, source: { kind: 'item', references: [{ file: 'assets/characters/sword/item.json', kind: 'asset', value: 'hero' }] } })
    expect(byName.sword.source.basis.checks.map(({ check }) => check)).toEqual(expect.arrayContaining(['item-points', 'item-poses', 'pixels']))
    expect(byName.potion.source.basis.checks.map(({ check }) => check)).not.toContain('item-poses')
    expect(byName.stonewall).toMatchObject({ status: { state: 'pending' }, source: { kind: 'wall' } })
    expect(byName.stonewall.source.basis.checks.map(({ check }) => check)).toEqual(expect.arrayContaining(['wall-height', 'wall-sheets', 'pixels']))
  })

  it('들 캐릭터가 옮겨지기 전의 아이템은 보류하고, 옮긴 뒤에는 05와 자세로 옮겨 묶음이 게임 파일과 같습니다', async () => {
    const lib = await tempLibrary('g')
    const game = await itemsWallsGame()
    const entries = await surveyed(lib, game)
    const sword = request(lib, game, entries, 'sword', ITEM_ID.sword)
    expect(await prepare(sword, options)).toMatchObject({ ok: false, deferred: { reason: 'missing-source', message: expect.stringContaining('「hero」') } })

    await prepareAndCompare(request(lib, game, entries, 'hero', ITEM_ID.hero))
    const { prepared, comparison } = await prepareAndCompare(sword)
    expect(prepared.heads.map(({ stageId }) => stageId)).toEqual(['04-touch', '05-item', '06-poses'])
    expect(comparison.results.filter(({ result }) => result !== 'same')).toEqual([])
    const bundle = (name: string) => readJson(join(lib.root, ...`assets/${ITEM_ID.sword}/migration/bundle/${name}`.split('/')))
    expect(await bundle('export.json')).toMatchObject({ kind: 'item', madeFor: { assetId: ITEM_ID.hero, name: 'hero' } })
    expect(await bundle('item.json')).toMatchObject({ size: 16, grip: [5, 10], poseSet: { sheet: 'item.poses.png' } })
  })

  it('손에 들지 않는 아이템은 04와 05로 옮깁니다', async () => {
    const lib = await tempLibrary('g')
    const game = await itemsWallsGame()
    const { prepared, comparison } = await prepareAndCompare(request(lib, game, await surveyed(lib, game), 'potion', ITEM_ID.potion))
    expect(prepared.heads.map(({ stageId }) => stageId)).toEqual(['04-touch', '05-item'])
    expect(comparison.results.filter(({ result }) => result !== 'same')).toEqual([])
  })

  it('벽 세트는 04 기준 틀과 05 조각으로 옮기고, 04에서 자른 조각이 등록과 다르면 등록 그림을 골라야 옮깁니다', async () => {
    const lib = await tempLibrary('g')
    const game = await itemsWallsGame()
    await rm(join(game, 'art', 'make', 'stonewall', 'spec.json'))
    const { prepared, comparison } = await prepareAndCompare(request(lib, game, await surveyed(lib, game), 'stonewall', ITEM_ID.wall))
    expect(prepared.heads.map(({ stageId }) => stageId)).toEqual(['04-touch', '05-wall'])
    expect(comparison.results.filter(({ result }) => result !== 'same')).toEqual([])

    const other = await tempLibrary('g')
    const high = solid(48, 12, LAVA)
    await writeFile(join(game, 'assets', 'characters', 'stonewall', 'walls.png'), encodePng(high))
    const entries = await surveyed(other, game)
    const wall = entries.entries.find((e) => e.source.name === 'stonewall')
    expect(wall?.status).toMatchObject({ reason: 'comparison-differs', candidates: ['assets/characters/stonewall/walls.png', 'art/make/stonewall/04-touch/base.png'] })
    const req = request(other, game, entries, 'stonewall', ITEM_ID.wall)
    const picked = value(await prepare({ ...req, recheck: { entryId: 'stonewall', lastEdit: 'assets/characters/stonewall/walls.png' } }, options))
    expect(value(await compare({ ...req, prepared: picked })).results.filter(({ result }) => result !== 'same')).toEqual([])
  })
})

it('손질본 선택은 예약 ID가 보이는 순간부터 남아 같은 요청으로 다시 준비할 수 있습니다', async () => {
  const lib = await tempLibrary('g')
  const game = await kindsGame()
  const stale = blankImage(8, 16)
  paste(stale, solid(4, 4, LAVA), 2, 12)
  await writeFile(join(game, 'art', 'make', 'rock', '04-touch', 'base.png'), encodePng(stale))
  const req = request(lib, game, await surveyed(lib, game), 'rock', ID.rock)
  const lastEdit = 'assets/characters/rock/rock.png'
  const picked = { ...req, recheck: { entryId: req.entryId, lastEdit } }
  const assetDir = libraryPaths.asset(lib.root, ID.rock)
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(rename).mockImplementation(async (from, to) => {
    await actual.rename(from, to)
    if (to === assetDir) throw Object.assign(new Error('에셋 공개 직후 중단'), { code: 'EIO' })
  })
  try {
    await expect(prepare(picked, options)).rejects.toThrow('에셋 공개 직후 중단')
  } finally {
    vi.mocked(rename).mockReset()
  }
  expect(await readJson(join(assetDir, 'migration', 'choice.json'))).toMatchObject({ lastEdit })
  expect(value(await prepare(picked, options)).lastEdit).toBe(lastEdit)
})

it('등록 PNG가 사라지면 조사, 준비, 비교에서 그 항목과 경로를 알려 줍니다', async () => {
  const lib = await tempLibrary('g')
  const game = await itemsWallsGame()
  const where = 'assets/characters/potion/potion.png'
  const path = join(game, where)
  const ready = await surveyed(lib, game)
  const req = request(lib, game, ready, 'potion', ITEM_ID.potion)
  const prepared = value(await prepare(req, options))
  const bytes = await readFile(path)
  await rm(path)
  const survey = await surveyed(lib, game)
  expect(survey.entries.find(({ source }) => source.name === 'potion')?.status).toMatchObject({
    state: 'deferred', reason: 'missing-source', candidates: [where]
  })
  expect(survey.entries.find(({ source }) => source.name === 'stonewall')?.status).toEqual({ state: 'pending' })
  expect(await prepare(req, options)).toMatchObject({ ok: false, deferred: { reason: 'source-changed', candidates: [where] } })
  expect(await compare({ ...req, prepared })).toMatchObject({ ok: false, deferred: { reason: 'source-changed', candidates: [where] } })
  await writeFile(path, bytes)
  expect((await compare({ ...req, prepared })).ok).toBe(true)
})

it('제작 폴더 이름이 다른 캐릭터를 등록 ID로 찾아 아이템 자세를 연결합니다', async () => {
  const lib = await tempLibrary('g')
  const game = await itemsWallsGame()
  await writeJsonAtomic(join(game, 'art', 'make', 'hero-maker', 'registered-v2.json'), { dir: 'assets/characters/hero' })
  const entries = await surveyed(lib, game)
  await prepareAndCompare(request(lib, game, entries, 'hero-maker', ITEM_ID.hero))
  expect((await openAsset(lib, ITEM_ID.hero)).meta.name).toBe('hero-maker')
  const { comparison } = await prepareAndCompare(request(lib, game, entries, 'sword', ITEM_ID.sword))
  expect(comparison.results).toContainEqual(expect.objectContaining({ check: 'item-poses', result: 'same' }))
  expect(await readJson(join(libraryPaths.asset(lib.root, ITEM_ID.sword), 'migration', 'bundle', 'export.json'))).toMatchObject({
    madeFor: { assetId: ITEM_ID.hero, name: 'hero-maker' }
  })
})
