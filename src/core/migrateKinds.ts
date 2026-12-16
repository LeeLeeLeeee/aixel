/**
 * M7a: registered items, props, materials, tilesets and wall sets of a game copy, brought into the library with their
 * confirmed stage values (docs/contracts/m7a-migrate.md 4절; M6a 아이템·소품, M6b 재질·타일셋·벽 세트). Reading writes
 * nothing; building writes only the library; comparing reads the comparison bundle back against the registered files.
 */
import { wordJosa } from '../shared/korean'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drawingProfile } from './profile'
import {
  ITEM_FINISH_STAGE, ITEM_POSES_STAGE, ITEM_SIZES, PROP_FINISH_STAGE, WEAPON_POSES, propCanvas,
  type ItemSize, type KindFinish, type PropSettings, type WeaponPose
} from '../shared/kinds'
import type { MigrationCheck, MigrationCheckSite, MigrationPlannedCheck, MigrationReference } from '../shared/migration'
import type { CellPoint } from '../shared/stages'
import {
  MATERIAL_FINISH_STAGE, TILESET_FINISH_STAGE, WALL_FINISH_STAGE, tilesetTileSize, wallSlots,
  type RepeatDirection, type TileKindFinish, type TileKindSettings, type TilesetMaterialChoice, type TileView, type WallSettings
} from '../shared/tileKinds'
import { createAsset, openAsset, type AssetHandle, type ReservedAsset } from './asset'
import { BlobStore } from './blobs'
import type { ExportJson } from './exportBundle'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { sha256 } from './hash'
import { asRecord } from './json'
import { listAssetIds, type Library } from './library'
import { KIND_STAGES } from './kinds/registry'
import { TILE_KIND_STAGES } from './kinds/tileStages'
import { PIXEL_EXPORT_STAGE } from './methods/pixel'
import { parseAsepriteForComparison } from './methods/pixel/aseprite'
import { PIXEL_SCHEMA_VERSION, type Frame, type PixelDocument } from './methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from './methods/pixel/render'
import { confirmMigrationStage, countDifferentCells, crop, migrationProfile } from './migrateShared'
import { readHold } from './migrationHold'
import { blankImage, decodePng, encodePng, pixelAt, type Rgba } from './png'
import { writeAssetInputs } from './stages/assetInputs'
import { reference } from './stages/pictures'
import { versionRef } from './stages/state'
import { StageStore, type InputRef } from './stage'

export const MIGRATED_KINDS = ['item', 'prop', 'material', 'tileset', 'wall'] as const
export type MigratedKind = (typeof MIGRATED_KINDS)[number]
export const isMigratedKind = (kind: string): kind is MigratedKind => (MIGRATED_KINDS as readonly string[]).includes(kind)

/** One check result line, at a planned site. */
export interface KindFinding {
  check: MigrationCheck
  site: MigrationCheckSite
  message: string
  changedCells?: number
}

/** Library assets an entry links to: a tileset's materials, an item's holder (the character its poses are made for). */
export type KindLinks = Partial<Record<'upper' | 'lower' | 'holder', AssetHandle>>

interface ItemData {
  kind: 'item'
  size: ItemSize
  held: boolean
  icon: Rgba
  grip: CellPoint | null
  /** The four weapon poses the game drew for `holder` (its character name in the game), or null without a poseSet. */
  poses: { holder: string; sheet: string; cuts: Record<WeaponPose, { image: Rgba; grip: CellPoint; tip: CellPoint }> } | null
  itemJson: Record<string, unknown>
}

interface WallData {
  kind: 'wall'
  settings: WallSettings
  /** The 04 picture: the make folder's reference frame, its high pieces replaced by the registered ones when picked. */
  picture: Rgba
  high: Rgba
  low: Rgba
  wallJson: Record<string, unknown>
}

interface PropData {
  kind: 'prop'
  settings: PropSettings
  picture: Rgba
  finish: Extract<KindFinish, { kind: 'prop' }>
  propJson: Record<string, unknown>
}

interface MaterialData {
  kind: 'material'
  settings: Extract<TileKindSettings, { kind: 'material' }>
  touch: Rgba | null
  variants: Rgba[]
  swatch: Rgba | null
  materialJson: Record<string, unknown>
}

interface TilesetData {
  kind: 'tileset'
  /** The make folder's spec says a side's material by its make name; prepare turns it into a library asset. */
  linkPath: string
  sides: Record<'upper' | 'lower', TilesetMaterialChoice | { source: 'make'; name: string }>
  tileSize: number
  view: TileView
  layout: 16 | 47
  island: Rgba | null
  tiles: Rgba[]
  lower: Rgba | null
  variants: { upper: Rgba[]; lower: Rgba[] }
  weights: { upper: number[]; lower: number[] } | null
  harmonized: { changedPixels: number } | null
  tilesetJson: Record<string, unknown>
}

export interface KindRead {
  game: string
  name: string
  kind: MigratedKind
  /** Game-relative. */
  registeredDir: string
  makeDir: string | null
  /** Every file read, game-relative → SHA-256. */
  files: Record<string, string>
  notes: string[]
  /** The registered pictures against the make folder's last outputs and hand edits. Any one defers the entry. */
  differences: KindFinding[]
  /** The registered picture and the hand edits that disagree with it, for 「다시 조사」's pick. */
  candidates: string[]
  references: MigrationReference[]
  checks: MigrationPlannedCheck[]
  palette: string[]
  data: ItemData | PropData | MaterialData | TilesetData | WallData
}

class GameFiles {
  readonly files: Record<string, string> = {}
  constructor(readonly game: string) {}

  has(rel: string): Promise<boolean> {
    return exists(join(this.game, ...rel.split('/')))
  }

  async bytes(rel: string): Promise<Buffer> {
    const bytes = await readFile(join(this.game, ...rel.split('/')))
    this.files[rel] = sha256(bytes)
    return bytes
  }

  async json(rel: string): Promise<Record<string, unknown>> {
    return asRecord(JSON.parse((await this.bytes(rel)).toString('utf8')), rel)
  }

  async png(rel: string): Promise<Rgba> {
    return decodePng(await this.bytes(rel))
  }

  /** A hand-edited Aseprite file drawn the way the export would draw its first cut. */
  async aseprite(rel: string): Promise<Rgba[]> {
    const { document, images } = parseAsepriteForComparison(await this.bytes(rel))
    const scratch = await mkdtemp(join(tmpdir(), 'aixel-migrate-'))
    try {
      const blobs = new BlobStore(scratch)
      for (const image of images.values()) await blobs.put(image, 'png')
      return await Promise.all(document.frames.map((frame) => renderFrame(document, { blobs }, frame.id, PREVIEW_KINDS)))
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }
}

const point = ([x, y]: unknown[]): CellPoint => ({ x: Number(x), y: Number(y) })
const pair = (value: unknown, label: string): [number, number] => {
  if (!Array.isArray(value) || value.length !== 2 || !value.every((n) => Number.isInteger(n))) throw new Error(`${label}: [x, y] 정수 쌍이 아닙니다`)
  return [value[0], value[1]]
}

function usedColors(images: Rgba[]): string[] {
  const out = new Set<string>()
  for (const image of images) for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const color = pixelAt(image, x, y)
    if (color) out.add(color)
  }
  return [...out]
}

function readPalette(spec: Record<string, unknown> | null, layout: Record<string, unknown>): string[] {
  const criteria = spec?.criteria as { palette?: { colors?: unknown } } | undefined
  const registered = layout.palette as { colors?: unknown } | undefined
  const colors = spec ? criteria?.palette?.colors : registered?.colors
  return Array.isArray(colors) ? colors.filter((c): c is string => typeof c === 'string').map((c) => c.toLowerCase()) : []
}

function paletteOf(colors: string[], images: Rgba[], notes: string[]): string[] {
  const extra = usedColors(images).filter((c) => !colors.includes(c))
  if (extra.length) notes.push(`제작 팔레트에 없는 색 ${extra.length}개를 팔레트에 더했습니다: ${extra.slice(0, 8).join(', ')}`)
  return [...colors, ...extra]
}

/** Each existing hand edit of `target` (whole picture or the given crop) against it. */
async function handEdits(
  files: GameFiles, target: { path: string; image: Rgba }, candidates: { path: string; crop?: [number, number, number, number] }[],
  lastEdit: string | undefined, read: Pick<KindRead, 'differences' | 'candidates' | 'checks' | 'notes'>
): Promise<void> {
  for (const candidate of candidates) {
    if (!(await files.has(candidate.path))) continue
    const frames = candidate.path.endsWith('.aseprite') ? await files.aseprite(candidate.path) : [await files.png(candidate.path)]
    if (lastEdit === target.path) {
      read.notes.push(`${target.path}을 마지막 손질본으로 골라 ${candidate.path}와 견주지 않았습니다`)
      continue
    }
    const site = { originalPath: candidate.path }
    read.checks.push({ check: 'pixels', site })
    const expected = candidate.crop ? crop(target.image, ...candidate.crop) : target.image
    const cells = frames.length === 1 ? countDifferentCells(expected, frames[0]) : -2
    if (cells === 0) continue
    read.differences.push({
      check: 'pixels', site, message: cells === -2 ? `컷이 ${frames.length}개입니다(등록 그림은 한 장)` : cells < 0 ? `크기가 ${target.path}와 다릅니다` : `${cells}칸이 ${target.path}와 다릅니다`,
      ...(cells > 0 ? { changedCells: cells } : {})
    })
    read.candidates.push(target.path, candidate.path)
  }
}

const camera = (view: unknown): TileView | null => view === 'side' || view === 'top-down' || view === 'quarter' ? view : null

/** A game without saved production settings can still declare its camera in registered maps. */
async function gameCamera(files: GameFiles, registration: string): Promise<TileView> {
  const profilePath = 'art/make/_game.json'
  if (await files.has(profilePath)) {
    const view = camera((await files.json(profilePath)).view)
    if (view) return view
    throw new Error(`${profilePath}에서 게임 시점을 읽을 수 없습니다`)
  }
  const root = registration.slice(0, registration.lastIndexOf('/'))
  const views = new Set<TileView>()
  const dirs = await readdir(join(files.game, root), { withFileTypes: true })
  for (const dir of dirs.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = `${root}/${dir.name}/map.json`
    if (!dir.isDirectory() || !(await files.has(path))) continue
    const view = camera((await files.json(path)).view)
    if (view) views.add(view)
  }
  if (views.size === 1) return [...views][0]
  throw new Error('제작 설정이 없고 등록한 맵에서 게임 시점 하나를 확인할 수 없습니다')
}

function blankRead(game: string, name: string, kind: MigratedKind, registeredDir: string, makeDir: string | null, palette: string[]): Omit<KindRead, 'files' | 'data'> {
  return { game, name, kind, registeredDir, makeDir, palette, notes: [], differences: [], candidates: [], references: [], checks: [] }
}

async function readProp(files: GameFiles, base: ReturnType<typeof blankRead>, layout: Record<string, unknown>, spec: Record<string, unknown> | null, lastEdit?: string): Promise<KindRead> {
  const { registeredDir: reg, makeDir: make } = base
  const motion = Object.keys(asRecord(layout.motions, `${reg}/asset.json motions`))[0]
  if (!motion) throw new Error(`${reg}/asset.json에 소품 그림 동작이 없습니다`)
  const path = `${reg}/${motion}.png`
  const picture = await files.png(path)
  const propJson = await files.json(`${reg}/prop.json`)
  const raw = spec && asRecord(spec.prop, 'spec.json prop')
  const [cols, rows] = pair(propJson.footprint, 'prop.json footprint')
  const view = raw ? camera(raw.view) ?? 'side' : await gameCamera(files, reg)
  const light = propJson.light === undefined ? null : asRecord(propJson.light, 'prop.json light')
  const settings: PropSettings = {
    footprint: { cols, rows }, tileSize: Number(propJson.tileSize), heightAllowance: Number(raw?.heightAllowance ?? 0),
    shadow: raw?.shadow === true, view,
    // The finish keeps the game's exact colour and radius; the setting only picks how a later 05 run would redo it.
    light: light && { color: String(light.color).toLowerCase() === '#ffffff' ? 'white' : 'warm', range: 'medium' },
    exitFrame: propJson.exitFrame === true
  }
  if (!raw) {
    const base = propCanvas(settings)
    settings.heightAllowance = Math.floor((picture.height - base.height) / settings.tileSize)
    const canvas = propCanvas(settings)
    if (!Number.isInteger(settings.heightAllowance) || settings.heightAllowance < 0 || canvas.width !== picture.width || canvas.height !== picture.height) {
      throw new Error(`${path}의 크기가 ${view} 시점과 등록한 바닥 크기에 맞지 않습니다`)
    }
  }
  const collision = asRecord(propJson.collision, 'prop.json collision')
  const finish: PropData['finish'] = {
    kind: 'prop', anchor: point(pair(propJson.anchor, 'prop.json anchor')),
    collision: { x: Number(collision.x), y: Number(collision.y), width: Number(collision.width), height: Number(collision.height) },
    light: light && { color: String(light.color), radius: Number(light.radius), at: point(pair(light.at, 'prop.json light.at')) }
  }
  const read = { ...base }
  for (const check of ['canvas', 'pixels'] as const) read.checks.push({ check, site: { originalPath: path } })
  read.checks.push({ check: 'prop-anchor', site: { originalPath: `${reg}/prop.json` } }, { check: 'collision', site: { originalPath: `${reg}/prop.json` } })
  const edits = [`${reg}/${motion}.aseprite`, ...(make ? [`${make}/04-touch/base.png`, `${make}/04-touch/base.aseprite`] : [])]
  await handEdits(files, { path, image: picture }, edits.map((p) => ({ path: p })), lastEdit, read)
  return { ...read, files: files.files, palette: paletteOf(base.palette, [picture], read.notes), data: { kind: 'prop', settings, picture, finish, propJson } }
}

async function readMaterial(files: GameFiles, base: ReturnType<typeof blankRead>, spec: Record<string, unknown> | null, lastEdit?: string): Promise<KindRead> {
  const { registeredDir: reg, makeDir: make } = base
  const materialJson = await files.json(`${reg}/material.json`)
  const path = `${reg}/tiles.png`
  const sheet = await files.png(path)
  const tileSize = Number(materialJson.tileSize)
  const count = Number(materialJson.variants)
  if (sheet.height !== tileSize || sheet.width !== tileSize * count) throw new Error(`${path}의 크기 ${sheet.width}×${sheet.height}가 한 칸 ${tileSize}px × 변형 ${count}장과 다릅니다`)
  const variants = Array.from({ length: count }, (_, i) => crop(sheet, i * tileSize, 0, tileSize, tileSize))
  const raw = spec && asRecord(spec.material, 'spec.json material')
  const repeat = materialJson.repeat as RepeatDirection
  const view = raw ? camera(raw.view) ?? 'side' : await gameCamera(files, reg)
  const settings: MaterialData['settings'] = { kind: 'material', material: { tileSize, view, repeat, variants: count } }
  const touchPath = make && `${make}/04-touch/base.png`
  const touch = touchPath && await files.has(touchPath) ? await files.png(touchPath) : null
  const read = { ...base }
  read.checks.push({ check: 'canvas', site: { originalPath: path } }, { check: 'pixels', site: { originalPath: path } })
  read.checks.push({ check: 'variants', site: { originalPath: path } }, { check: 'material-repeat', site: { originalPath: `${reg}/material.json` } })
  read.checks.push({ check: 'tile-seams', site: { originalPath: `${reg}/material.json` } })
  if (make) {
    await handEdits(files, { path, image: sheet }, [{ path: `${make}/05-material/tiles.png` }], lastEdit, read)
    // The 04 picture is variant 1 as it was before 05 made the others.
    await handEdits(files, { path, image: sheet }, [`${make}/04-touch/base.aseprite`].map((p) => ({ path: p, crop: [0, 0, tileSize, tileSize] as [number, number, number, number] })), lastEdit, read)
  }
  if (touch && countDifferentCells(touch, variants[0]) !== 0) read.notes.push('손질 그림이 변형 1과 달라 손질 판에는 손질 그림을, 마무리 판에는 등록 그림을 넣었습니다')
  // The registered sheet is the source for the restored cuts and their mixed seam checks.
  const swatch = count > 1 && Array.isArray(materialJson.mixedSeams) ? sheet : null
  return { ...read, files: files.files, palette: paletteOf(base.palette, [...variants, ...(touch ? [touch] : [])], read.notes), data: { kind: 'material', settings, touch, variants, swatch, materialJson } }
}

function sideOf(value: unknown, label: string): TilesetData['sides']['upper'] {
  const raw = asRecord(value, label)
  if (raw.source === 'words' && typeof raw.description === 'string') return { source: 'words', description: raw.description }
  if (raw.source === 'asset' && typeof raw.name === 'string') return { source: 'make', name: raw.name }
  throw new Error(`${label}: 재질 연결을 읽을 수 없습니다`)
}

function registeredSide(value: unknown, label: string): TilesetData['sides']['upper'] {
  if (typeof value === 'string') {
    const [kind, ...rest] = value.split(':')
    const detail = rest.join(':')
    if (kind === 'words' && detail.trim()) return { source: 'words', description: detail }
    if (kind === 'asset' && detail.trim()) return { source: 'make', name: detail }
  }
  throw new Error(`${label}: 재질 연결을 읽을 수 없습니다`)
}

async function readTileset(files: GameFiles, base: ReturnType<typeof blankRead>, spec: Record<string, unknown> | null, lastEdit?: string): Promise<KindRead> {
  const { registeredDir: reg, makeDir: make } = base
  const tilesetJson = await files.json(`${reg}/tileset.json`)
  const layout = tilesetJson.layout === 47 ? 47 : tilesetJson.layout === 16 ? 16 : null
  if (!layout) throw new Error(`${reg}/tileset.json layout: 16이나 47이 아닙니다`)
  const view = tilesetJson.view === 'quarter' || tilesetJson.view === 'top-down' ? tilesetJson.view : 'side'
  const tileSize = Number(tilesetJson.tileSize)
  const { width: w, height: h } = tilesetTileSize({ tileSize, view, layout, upper: { source: 'words', description: '-' }, lower: { source: 'words', description: '-' } })
  const path = `${reg}/tiles.png`
  const sheet = await files.png(path)
  const rows = Array.isArray(tilesetJson.tiles) ? tilesetJson.tiles.map((t, i) => asRecord(t, `tileset.json tiles[${i}]`)) : []
  if (rows.length !== layout) throw new Error(`${reg}/tileset.json의 타일이 ${rows.length}장입니다(${layout}장이어야 함)`)
  const tiles = rows.map((row, i) => {
    if (row.index !== i) throw new Error(`${reg}/tileset.json tiles[${i}]의 번호가 ${String(row.index)}입니다`)
    const [col, line] = pair(row.atlas, `tileset.json tiles[${i}].atlas`)
    if ((col + 1) * w > sheet.width || (line + 1) * h > sheet.height) throw new Error(`${path}에 ${i}번 타일 자리가 없습니다`)
    return crop(sheet, col * w, line * h, w, h)
  })
  const lowerPath = `${reg}/lower.png`
  const lowerImage = await files.png(lowerPath)
  const read = { ...base }
  // A 16-tile set has no lower cut: the game's lower.png is tile 0, and aixel's bundle writes it so.
  if (layout === 16 && countDifferentCells(lowerImage, tiles[0]) !== 0) {
    read.differences.push({ check: 'pixels', site: { originalPath: lowerPath }, message: '16장 타일셋의 lower.png가 0번 타일과 다릅니다. aixel은 16장의 아래 바탕을 0번 타일로 냅니다' })
  }
  const variants: TilesetData['variants'] = { upper: [], lower: [] }
  let weights: TilesetData['weights'] = null
  if (tilesetJson.variants !== undefined) {
    const raw = asRecord(tilesetJson.variants, 'tileset.json variants')
    const strip = await files.png(`${reg}/${String(raw.file)}`)
    const upper = Number(raw.upper), lower = Number(raw.lower)
    const cuts = Array.from({ length: upper + lower }, (_, i) => crop(strip, i * w, 0, w, h))
    variants.upper = cuts.slice(0, upper)
    variants.lower = cuts.slice(upper)
    const rawWeights = asRecord(raw.weights, 'tileset.json variants.weights')
    weights = { upper: (rawWeights.upper as number[]).map(Number), lower: (rawWeights.lower as number[]).map(Number) }
  }
  const harmonized = tilesetJson.harmonized === undefined ? null : { changedPixels: Number(asRecord(tilesetJson.harmonized, 'tileset.json harmonized').changedPixels) }
  const linkPath = spec ? `${make}/spec.json` : `${reg}/tileset.json`
  const raw = spec ? asRecord(spec.tileset, 'spec.json tileset') : asRecord(tilesetJson.materials, 'tileset.json materials')
  const sideAt = (slot: 'upper' | 'lower') => spec ? sideOf(raw[slot], `spec.json tileset.${slot}`) : registeredSide(raw[slot], `tileset.json materials.${slot}`)
  const sides = { upper: sideAt('upper'), lower: sideAt('lower') }
  for (const side of Object.values(sides)) {
    if (side.source === 'make') read.references.push({ file: linkPath, kind: 'asset', value: side.name })
  }
  const islandPath = make && `${make}/04-touch/base.png`
  const island = islandPath && await files.has(islandPath) ? await files.png(islandPath) : null
  for (const check of ['canvas', 'pixels'] as const) read.checks.push({ check, site: { originalPath: path } })
  read.checks.push({ check: 'pixels', site: { originalPath: lowerPath } })
  read.checks.push({ check: 'tileset-layout', site: { originalPath: `${reg}/tileset.json` } }, { check: 'variants', site: { originalPath: `${reg}/tileset.json` } })
  read.checks.push({ check: 'tile-seams', site: { originalPath: `${reg}/tileset.json` } }, { check: 'terrain-links', site: { originalPath: linkPath } })
  await handEdits(files, { path, image: sheet }, [{ path: `${reg}/tiles.aseprite` }, ...(make ? [{ path: `${make}/05-tileset/tiles.png` }] : [])], lastEdit, read)
  if (make) await handEdits(files, { path: lowerPath, image: lowerImage }, [{ path: `${make}/05-tileset/lower.png` }], lastEdit, read)
  return {
    ...read, files: files.files, palette: paletteOf(base.palette, [sheet, lowerImage], read.notes),
    data: { kind: 'tileset', sides, linkPath, tileSize, view, layout, island, tiles, lower: layout === 47 ? lowerImage : null, variants, weights, harmonized, tilesetJson }
  }
}

const cell = (value: unknown, label: string, size: number): CellPoint => {
  const [x, y] = pair(value, label)
  if (x < 0 || y < 0 || x >= size || y >= size) throw new Error(`${label}: (${x}, ${y})가 ${size}×${size} 그림 밖입니다`)
  return { x, y }
}

async function readItem(files: GameFiles, base: ReturnType<typeof blankRead>, layout: Record<string, unknown>, spec: Record<string, unknown> | null, lastEdit?: string): Promise<KindRead> {
  const { registeredDir: reg, makeDir: make } = base
  const motion = Object.keys(asRecord(layout.motions, `${reg}/asset.json motions`))[0]
  if (!motion) throw new Error(`${reg}/asset.json에 아이템 그림 동작이 없습니다`)
  const path = `${reg}/${motion}.png`
  const icon = await files.png(path)
  const itemJson = await files.json(`${reg}/item.json`)
  const raw = spec && asRecord(spec.item, 'spec.json item')
  const size = ITEM_SIZES.find((n) => n === itemJson.size)
  if (size === undefined) throw new Error(`${reg}/item.json size ${String(itemJson.size)}는 아이템 크기(${ITEM_SIZES.join(', ')})가 아닙니다`)
  if (icon.width !== size || icon.height !== size) throw new Error(`${path}의 크기 ${icon.width}×${icon.height}가 item.json의 ${size}와 다릅니다`)
  const grip = itemJson.grip === null || itemJson.grip === undefined ? null : cell(itemJson.grip, 'item.json grip', size)
  const held = raw ? raw.held === true : grip !== null
  if (held !== (grip !== null)) throw new Error(held ? 'spec.json은 손에 드는 물건인데 item.json에 잡는 점이 없습니다' : 'spec.json은 손에 들지 않는 물건인데 item.json에 잡는 점이 있습니다')
  const read = { ...base }
  for (const check of ['canvas', 'pixels'] as const) read.checks.push({ check, site: { originalPath: path } })
  read.checks.push({ check: 'item-points', site: { originalPath: `${reg}/item.json` } })
  const images = [icon]
  let poses: ItemData['poses'] = null
  if (itemJson.poseSet !== undefined) {
    const set = asRecord(itemJson.poseSet, 'item.json poseSet')
    if (typeof set.madeFor !== 'string' || !set.madeFor) throw new Error('item.json poseSet에 들 캐릭터(madeFor)가 없습니다')
    const holder = set.madeFor
    if (typeof raw?.madeFor === 'string' && raw.madeFor !== holder) read.notes.push(`spec.json의 들 캐릭터 ${raw.madeFor}와 item.json의 ${holder}가 달라 item.json을 따랐습니다`)
    const sheetName = String(set.sheet)
    const sheetPath = `${reg}/${sheetName}`
    const sheet = await files.png(sheetPath)
    if (sheet.width !== size * WEAPON_POSES.length || sheet.height !== size) throw new Error(`${sheetPath}의 크기 ${sheet.width}×${sheet.height}가 ${size}px 네 자세와 다릅니다`)
    const rows = asRecord(set.poses, 'item.json poseSet.poses')
    const cuts = {} as Record<WeaponPose, { image: Rgba; grip: CellPoint; tip: CellPoint }>
    for (const pose of WEAPON_POSES) {
      const row = asRecord(rows[pose], `item.json poseSet.poses.${pose}`)
      const at = WEAPON_POSES.findIndex((_, i) => i === row.cell)
      if (at < 0) throw new Error(`item.json poseSet.poses.${pose}.cell ${String(row.cell)}을 읽을 수 없습니다`)
      const image = crop(sheet, at * size, 0, size, size)
      cuts[pose] = { image, grip: cell(row.grip, `poseSet.poses.${pose}.grip`, size), tip: cell(row.tip, `poseSet.poses.${pose}.tip`, size) }
      images.push(image)
    }
    poses = { holder, sheet: sheetName, cuts }
    read.references.push({ file: `${reg}/item.json`, kind: 'asset', value: holder })
    read.checks.push({ check: 'item-poses', site: { originalPath: sheetPath } })
    if (make) await handEdits(files, { path: sheetPath, image: sheet }, [{ path: `${make}/06-poses/${String(spec?.char ?? motion)}.poses.png` }], lastEdit, read)
  } else if (typeof raw?.madeFor === 'string') {
    read.notes.push(`spec.json에 들 캐릭터 ${raw.madeFor}가 있지만 등록한 item.json에 네 자세가 없어 자세 없이 옮깁니다`)
  }
  if (itemJson.combat !== undefined) read.notes.push('item.json의 combat은 게임이 지키는 값이라 옮기지 않고 비교에서도 뺐습니다')
  const edits = [`${reg}/${motion}.aseprite`, ...(make ? [`${make}/04-touch/base.png`, `${make}/04-touch/base.aseprite`] : [])]
  await handEdits(files, { path, image: icon }, edits.map((p) => ({ path: p })), lastEdit, read)
  return { ...read, files: files.files, palette: paletteOf(base.palette, images, read.notes), data: { kind: 'item', size, held, icon, grip, poses, itemJson } }
}

/** `frame` with each slot's piece replaced by the strip's, transparent cells included. */
function withPieces(frame: Rgba, strip: Rgba, boxes: [number, number][], width: number, height: number): Rgba {
  const out: Rgba = { width: frame.width, height: frame.height, data: Uint8Array.from(frame.data) }
  for (const [i, [x0, y0]] of boxes.entries()) {
    for (let y = 0; y < height; y++) {
      const from = (y * strip.width + i * width) * 4
      out.data.set(strip.data.subarray(from, from + width * 4), ((y0 + y) * out.width + x0) * 4)
    }
  }
  return out
}

async function readWall(files: GameFiles, base: ReturnType<typeof blankRead>, spec: Record<string, unknown> | null, lastEdit?: string): Promise<KindRead> {
  const { registeredDir: reg, makeDir: make } = base
  const wallJson = await files.json(`${reg}/wall.json`)
  const raw = spec && asRecord(spec.wall, 'spec.json wall')
  const layout = raw ? raw.layout : wallJson.columns
  if (layout !== 6 && layout !== 10) throw new Error(`${raw ? 'spec.json wall.layout' : 'wall.json columns'}: 6이나 10이 아닙니다`)
  const tileSize = Number(raw ? raw.tileSize : wallJson.tileSize)
  const height = Number(raw ? raw.height : asRecord(wallJson.high, 'wall.json high').height) / (raw ? 1 : tileSize)
  if (!raw && (wallJson.view !== 'quarter' || !Number.isInteger(height) || height < 1)) throw new Error('wall.json의 쿼터뷰 벽 높이를 읽을 수 없습니다')
  const settings: WallSettings = { view: 'quarter', tileSize, height, layout, actor: null }
  const size = settings.tileSize
  const pieceHeight = settings.height * size + size / 2
  const highPath = `${reg}/walls.png`
  const lowPath = `${reg}/walls-low.png`
  const high = await files.png(highPath)
  const low = await files.png(lowPath)
  if (high.width !== layout * size || high.height !== pieceHeight) throw new Error(`${highPath}의 크기 ${high.width}×${high.height}가 조각 ${layout}장 × ${size}×${pieceHeight}와 다릅니다`)
  if (low.width !== layout * size || low.height !== size) throw new Error(`${lowPath}의 크기 ${low.width}×${low.height}가 조각 ${layout}장 × ${size}×${size}와 다릅니다`)
  const read = { ...base }
  for (const check of ['canvas', 'pixels'] as const) read.checks.push({ check, site: { originalPath: highPath } })
  read.checks.push({ check: 'pixels', site: { originalPath: lowPath } })
  read.checks.push({ check: 'wall-height', site: { originalPath: `${reg}/wall.json` } }, { check: 'wall-sheets', site: { originalPath: `${reg}/wall.json` } })
  const slots = wallSlots(settings)
  const framePath = make && `${make}/04-touch/base.png`
  const frame = framePath && await files.has(framePath) ? await files.png(framePath) : null
  let picture: Rgba
  if (!frame || !framePath) {
    picture = withPieces(blankImage(slots.width, slots.height), high, slots.boxes, size, pieceHeight)
    read.notes.push('손질 그림이 없어 등록한 높은 벽 조각을 기준 틀의 자리에 놓아 손질 그림을 만들었습니다')
  } else {
    if (frame.width !== slots.width || frame.height !== slots.height) throw new Error(`${framePath}의 크기 ${frame.width}×${frame.height}가 벽 기준 틀 ${slots.width}×${slots.height}와 다릅니다`)
    const cut = blankImage(layout * size, pieceHeight)
    for (const [i, [x, y]] of slots.boxes.entries()) {
      const piece = crop(frame, x, y, size, pieceHeight)
      for (let row = 0; row < pieceHeight; row++) cut.data.set(piece.data.subarray(row * size * 4, (row + 1) * size * 4), (row * cut.width + i * size) * 4)
    }
    const cells = countDifferentCells(cut, high)
    picture = frame
    if (cells !== 0 && lastEdit === highPath) {
      picture = withPieces(frame, high, slots.boxes, size, pieceHeight)
      read.notes.push(`${highPath}을 마지막 손질본으로 골라 손질 그림의 조각 자리에 등록한 높은 벽 조각을 놓았습니다`)
    } else if (cells !== 0) {
      read.checks.push({ check: 'pixels', site: { originalPath: framePath } })
      read.differences.push({ check: 'pixels', site: { originalPath: framePath }, message: `손질 그림에서 자른 높은 벽 조각이 ${highPath}와 ${cells}칸 다릅니다`, changedCells: cells })
      read.candidates.push(highPath, framePath)
    } else {
      read.checks.push({ check: 'pixels', site: { originalPath: framePath } })
    }
  }
  if (make) {
    await handEdits(files, { path: highPath, image: high }, [{ path: `${make}/walls.png` }, { path: `${make}/walls.aseprite` }], lastEdit, read)
    await handEdits(files, { path: lowPath, image: low }, [{ path: `${make}/walls-low.png` }], lastEdit, read)
  }
  return { ...read, files: files.files, palette: paletteOf(base.palette, [picture, high, low], read.notes), data: { kind: 'wall', settings, picture, high, low, wallJson } }
}

/**
 * Reads a registered asset and any surviving make files. `lastEdit`: the person picked the registered picture
 * over a hand edit that disagrees with it.
 */
export async function readGameKind(game: string, registeredDir: string, makeDir: string | null, options: { lastEdit?: string } = {}): Promise<KindRead> {
  const files = new GameFiles(game)
  const layout = await files.json(`${registeredDir}/asset.json`)
  const kind = String(layout.kind)
  if (!isMigratedKind(kind)) throw new Error(`${kind} 종류는 옮기지 않습니다`)
  const specPath = makeDir && `${makeDir}/spec.json`
  const spec = specPath && await files.has(specPath) ? await files.json(specPath) : null
  if (spec && spec.kind !== kind) throw new Error(`${makeDir}/spec.json의 종류(${String(spec.kind)})가 등록 종류(${kind})와 다릅니다`)
  const name = registeredDir.split('/').at(-1) ?? registeredDir
  const base = blankRead(game, name, kind, registeredDir, makeDir, readPalette(spec, layout))
  if (!spec) base.notes.push('제작 설정이 없어 등록 파일을 기준으로 값을 복원했습니다')
  for (const evidence of ['status.json', 'decisions.json']) if (makeDir && await files.has(`${makeDir}/${evidence}`)) await files.bytes(`${makeDir}/${evidence}`)
  const read = kind === 'item' ? await readItem(files, base, layout, spec, options.lastEdit)
    : kind === 'prop' ? await readProp(files, base, layout, spec, options.lastEdit)
    : kind === 'material' ? await readMaterial(files, base, spec, options.lastEdit)
    : kind === 'wall' ? await readWall(files, base, spec, options.lastEdit)
    : await readTileset(files, base, spec, options.lastEdit)
  read.candidates = [...new Set(read.candidates)]
  return read
}

// ── 만들기 ──────────────────────────────────────────────

function pictureDocument(images: Rgba[], palette: string[], ids: string[]): { document: PixelDocument; images: Buffer[] } {
  const frames: Frame[] = []
  const cels: Record<string, { image: { hash: string; ext: string }; x: number; y: number; z: number }> = {}
  const out: Buffer[] = []
  for (const [i, image] of images.entries()) {
    frames.push({ id: ids[i], durationMs: 100 })
    if (!image.data.some((v, k) => k % 4 === 3 && v !== 0)) continue
    const bytes = encodePng(image)
    out.push(bytes)
    cels[ids[i]] = { image: { hash: sha256(bytes), ext: 'png' }, x: 0, y: 0, z: 0 }
  }
  const document: PixelDocument = {
    schemaVersion: PIXEL_SCHEMA_VERSION, width: images[0].width, height: images[0].height, palette, frames, tags: [],
    layers: [{ id: 'body', name: '몸', visible: true, kind: 'pixel', cels }]
  }
  return { document, images: out }
}

async function confirmPictures(asset: AssetHandle, stageId: string, images: Rgba[], palette: string[], ids: string[], extra: (doc: PixelDocument) => Promise<void> | void, inputs: InputRef[]) {
  const { document, images: blobs } = pictureDocument(images, palette, ids)
  for (const bytes of blobs) await asset.blobs.put(bytes, 'png')
  await extra(document)
  return confirmMigrationStage(asset, stageId, document, inputs)
}

/**
 * The library asset a game name became (a tileset side's material, an item's holder), found by owner marker or by the
 * hold of the same plan.
 */
export async function findLinked(lib: Library, game: string, name: string, planId: string, kind: 'material' | 'character'): Promise<AssetHandle | null> {
  for (const marker of [`art/make/${name}/aixel-managed.json`, `art/make/${name}/aixel-draft.json`, `assets/characters/${name}/.workbench-registration`]) {
    const path = join(game, ...marker.split('/'))
    if (!(await exists(path))) continue
    const raw = asRecord(await readJson(path), marker)
    const owner = marker.endsWith('.workbench-registration') ? raw.source : raw
    if (!owner || typeof owner !== 'object') continue
    const { libraryId, assetId } = owner as Record<string, unknown>
    if (libraryId === lib.info.libraryId && typeof assetId === 'string') {
      const asset = await openAsset(lib, assetId).catch(() => null)
      if (asset?.meta.kind === kind) return asset
    }
  }
  for (const id of await listAssetIds(lib)) {
    const asset = await openAsset(lib, id).catch(() => null)
    if (asset?.meta.kind !== kind) continue
    const hold = await readHold(asset.dir)
    if (hold?.planId !== planId || hold.sourceRoot !== game) continue
    if (kind === 'character' && hold.registeredDir !== undefined) {
      if (hold.registeredDir === `assets/characters/${name}`) return asset
    } else if (asset.meta.name === name) return asset
  }
  return null
}

/** Makes the library asset: 04 손질 (when the make folder has it), the kind's 05 마무리 and an item's 06 자세, all confirmed. */
export async function buildGameKind(
  lib: Library, read: KindRead, links: KindLinks,
  options: { gameId?: string; reserved?: ReservedAsset }
): Promise<AssetHandle> {
  const profile = await migrationProfile(lib, options.gameId)
  const { data, palette } = read
  if (data.kind === 'item' && data.poses && !links.holder) throw new Error(`들 캐릭터 「${data.poses.holder}」${wordJosa(data.poses.holder, '을', '를')} 찾지 못했습니다`)
  const settings = data.kind === 'item' ? { kind: 'item' as const, item: { size: data.size, held: data.held, madeFor: data.poses && links.holder ? links.holder.meta.assetId : null } }
    : data.kind === 'prop' ? { kind: 'prop' as const, prop: data.settings } : data.kind === 'material' ? data.settings
    : data.kind === 'wall' ? { kind: 'wall' as const, wall: data.settings } : {
      kind: 'tileset' as const,
      tileset: {
        tileSize: data.tileSize, view: data.view, layout: data.layout,
        upper: side(data.sides.upper, links.upper), lower: side(data.sides.lower, links.lower)
      }
    }
  const { fit, ...defaults } = settings.kind === 'prop' || settings.kind === 'item' ? KIND_STAGES[settings.kind].defaults(settings, profile) : TILE_KIND_STAGES[settings.kind].defaults(settings, profile)
  const created = await createAsset(lib, { kind: data.kind, method: 'pixel', name: read.name, profile: profile && { gameId: profile.gameId, version: profile.version } }, async (staged) => {
    await writeJsonAtomic(join(staged.dir, 'kind-request.json'), { schemaVersion: 1, request: `게임 사본에서 옮긴 ${read.name}`, settings, defaults, fit, profile: drawingProfile(profile), references: [] })
    const choices = []
    for (const slot of ['upper', 'lower'] as const) {
      const material = links[slot]
      if (!material) continue
      const version = await new StageStore<PixelDocument>(material, MATERIAL_FINISH_STAGE).latestVersion()
      if (!version) throw new Error(`재질 「${material.meta.name}」에 확정한 마무리 판이 없습니다`)
      choices.push({ slot, assetId: material.meta.assetId, version: { assetId: material.meta.assetId, stageId: MATERIAL_FINISH_STAGE, version: version.version, hash: version.documentHash } })
    }
    if (choices.length) await writeAssetInputs(staged, choices)
    if (data.kind === 'item') {
      const touch = await confirmPictures(staged, PIXEL_EXPORT_STAGE, [data.icon], palette, ['f1'], () => undefined, [])
      const icon = await confirmPictures(staged, ITEM_FINISH_STAGE, [data.icon], palette, ['f1'], (doc) => { doc.finish = { kind: 'item', grip: data.grip } }, [versionRef(staged, touch)])
      const { poses } = data
      if (!poses) return
      await confirmPictures(staged, ITEM_POSES_STAGE, WEAPON_POSES.map((pose) => poses.cuts[pose].image), palette, [...WEAPON_POSES], (doc) => {
        doc.finish = { kind: 'poses', poses: Object.fromEntries(WEAPON_POSES.map((pose) => [pose, { frameId: pose, grip: poses.cuts[pose].grip, tip: poses.cuts[pose].tip }])) as Record<WeaponPose, { frameId: string; grip: CellPoint; tip: CellPoint }> }
      }, [versionRef(staged, icon)])
      return
    }
    if (data.kind === 'wall') {
      const touch = await confirmPictures(staged, PIXEL_EXPORT_STAGE, [data.picture], palette, ['f1'], () => undefined, [])
      const strip = async (image: Rgba) => ({ hash: (await staged.blobs.put(encodePng(image), 'png')).hash, ext: 'png' as const })
      const pieces = { high: await strip(data.high), low: await strip(data.low) }
      await confirmPictures(staged, WALL_FINISH_STAGE, [data.picture], palette, ['f1'], (doc) => { doc.finish = { kind: 'wall', pieces } }, [versionRef(staged, touch)])
      return
    }
    if (data.kind === 'prop') {
      const touch = await confirmPictures(staged, PIXEL_EXPORT_STAGE, [data.picture], palette, ['f1'], () => undefined, [])
      await confirmPictures(staged, PROP_FINISH_STAGE, [data.picture], palette, ['f1'], (doc) => { doc.finish = data.finish }, [versionRef(staged, touch)])
      return
    }
    if (data.kind === 'material') {
      const touch = await confirmPictures(staged, PIXEL_EXPORT_STAGE, [data.touch ?? data.variants[0]], palette, ['f1'], () => undefined, [])
      const cuts = data.variants.map((_, i) => `v${i + 1}`)
      const swatch = data.swatch && await staged.blobs.put(encodePng(data.swatch), 'png')
      const finish: TileKindFinish = swatch
        ? { kind: 'material', route: 'swatch', swatch: cuts.map((cut, i) => ({ cut, x: i * data.settings.material.tileSize, y: 0 })) }
        : { kind: 'material', route: 'drafts', swatch: null }
      await confirmPictures(staged, MATERIAL_FINISH_STAGE, data.variants, palette, cuts, (doc) => {
        doc.finish = finish
        if (swatch) doc.layers.push(reference('swatch', '등록 변형 시트', swatch, false))
      }, [versionRef(staged, touch)])
      return
    }
    const touch = data.island && await confirmPictures(staged, PIXEL_EXPORT_STAGE, [data.island], palette, ['f1'], () => undefined, [])
    const ids = {
      tiles: data.tiles.map((_, i) => `t${i}`), lower: data.lower ? 'lower' : null,
      variants: { upper: data.variants.upper.map((_, i) => `vu${i + 1}`), lower: data.variants.lower.map((_, i) => `vl${i + 1}`) }
    }
    const images = [...data.tiles, ...(data.lower ? [data.lower] : []), ...data.variants.upper, ...data.variants.lower]
    const finish: TileKindFinish = { kind: 'tileset', ...ids, weights: data.weights, harmonized: data.harmonized }
    const island = data.island && await staged.blobs.put(encodePng(data.island), 'png')
    await confirmPictures(staged, TILESET_FINISH_STAGE, images, palette, [...ids.tiles, ...(ids.lower ? [ids.lower] : []), ...ids.variants.upper, ...ids.variants.lower], (doc) => {
      doc.finish = finish
      if (island) doc.layers.push(reference('island', '섬 그림', island, false))
    }, touch ? [versionRef(staged, touch)] : [])
  }, options.reserved)
  return openAsset(lib, created.meta.assetId)
}

function side(choice: TilesetData['sides']['upper'], material: AssetHandle | undefined): TilesetMaterialChoice {
  if (choice.source !== 'make') return choice
  if (!material) throw new Error(`재질 「${choice.name}」${wordJosa(choice.name, '을', '를')} 찾지 못했습니다`)
  return { source: 'asset', assetId: material.meta.assetId }
}

// ── 비교 ──────────────────────────────────────────────

const text = (value: unknown): string => JSON.stringify(value) ?? '없음'

function same(findings: KindFinding[], check: MigrationCheck, originalPath: string, label: string, game: unknown, bundle: unknown): void {
  if (text(game) !== text(bundle)) findings.push({ check, site: { originalPath }, message: `${label}: 게임 ${text(game)}, 묶음 ${text(bundle)}` })
}

function pixels(findings: KindFinding[], check: MigrationCheck, originalPath: string, expected: Rgba[], bundle: Rgba[], label: string): void {
  if (expected.length !== bundle.length) {
    findings.push({ check, site: { originalPath }, message: `${label}이 ${bundle.length}장입니다(게임 ${expected.length}장)` })
    return
  }
  for (const [i, image] of expected.entries()) {
    const cells = countDifferentCells(image, bundle[i])
    if (cells !== 0) findings.push({ check, site: { originalPath, cut: i + 1 }, message: cells < 0 ? `${label} ${i + 1}번째의 크기가 다릅니다` : `${label} ${i + 1}번째가 ${cells}칸 다릅니다`, ...(cells > 0 ? { changedCells: cells } : {}) })
  }
}

/** The comparison bundle read back against the registered files. */
export async function compareKindBundle(read: KindRead, bundleDir: string, exportJson: ExportJson, links: KindLinks): Promise<KindFinding[]> {
  const out: KindFinding[] = []
  const reg = read.registeredDir
  const png = async (name: string): Promise<Rgba> => decodePng(await readFile(join(bundleDir, name)))
  const json = async (name: string): Promise<Record<string, unknown>> => asRecord(await readJson(join(bundleDir, name)), `묶음 ${name}`)
  const { data } = read
  if (exportJson.kind !== data.kind) out.push({ check: 'canvas', site: { originalPath: reg }, message: `묶음 종류가 ${exportJson.kind}입니다` })
  if (data.kind === 'item') {
    const sitePath = read.checks.find((c) => c.check === 'pixels')?.site.originalPath ?? reg
    pixels(out, 'pixels', sitePath, [data.icon], [await png('item.png')], '그림')
    const value = await json('item.json')
    const jsonPath = `${reg}/item.json`
    for (const key of ['size', 'grip']) same(out, 'item-points', jsonPath, key, data.itemJson[key] ?? null, value[key] ?? null)
    // The game installs the sheet under its own name and fills `madeFor` from export.json (shared/kinds.ts ItemJson).
    const points = (set: unknown) => set && typeof set === 'object' ? { version: (set as Record<string, unknown>).version, poses: (set as Record<string, unknown>).poses } : null
    same(out, 'item-points', jsonPath, 'poseSet', points(data.itemJson.poseSet), points(value.poseSet))
    if (!data.poses) return out
    const sheetPath = `${reg}/${data.poses.sheet}`
    const sheet = exportJson.files['item.poses.png'] ? await png('item.poses.png') : null
    if (!sheet) out.push({ check: 'item-poses', site: { originalPath: sheetPath }, message: '묶음에 item.poses.png가 없습니다' })
    else pixels(out, 'item-poses', sheetPath, [decodePng(await readFile(join(read.game, ...sheetPath.split('/'))))], [sheet], '네 자세 시트')
    same(out, 'item-points', jsonPath, '들 캐릭터', links.holder ? { assetId: links.holder.meta.assetId, name: links.holder.meta.name } : null, exportJson.madeFor ?? null)
    return out
  }
  if (data.kind === 'wall') {
    const high = await png('walls.png')
    const low = await png('walls-low.png')
    for (const [path, game, bundle, label] of [[`${reg}/walls.png`, data.high, high, '높은 벽'], [`${reg}/walls-low.png`, data.low, low, '낮은 벽']] as const) {
      if (bundle.width !== game.width || bundle.height !== game.height) out.push({ check: 'canvas', site: { originalPath: path }, message: `묶음 ${label} 시트가 ${bundle.width}×${bundle.height}입니다(게임 ${game.width}×${game.height})` })
      else pixels(out, 'pixels', path, [game], [bundle], `${label} 시트`)
    }
    const value = await json('wall.json')
    const jsonPath = `${reg}/wall.json`
    for (const key of ['high', 'low']) same(out, 'wall-height', jsonPath, key, data.wallJson[key], value[key])
    for (const key of ['version', 'view', 'tileSize', 'tileWidth', 'tileHeight', 'columns', 'pieces', 'fallback']) same(out, 'wall-sheets', jsonPath, key, data.wallJson[key], value[key])
    return out
  }
  if (data.kind === 'prop') {
    const motion = `${reg}/${read.name}.png`
    const sitePath = read.checks.find((c) => c.check === 'pixels')?.site.originalPath ?? motion
    const picture = await png('prop.png')
    if (picture.width !== data.picture.width || picture.height !== data.picture.height) out.push({ check: 'canvas', site: { originalPath: sitePath }, message: `묶음 prop.png가 ${picture.width}×${picture.height}입니다` })
    else pixels(out, 'pixels', sitePath, [data.picture], [picture], '그림')
    const value = await json('prop.json')
    const path = `${reg}/prop.json`
    for (const key of ['anchor', 'light']) same(out, 'prop-anchor', path, key, data.propJson[key], value[key])
    for (const key of ['collision', 'exitFrame']) same(out, 'collision', path, key, data.propJson[key], value[key])
    for (const key of ['footprint', 'tileSize']) same(out, 'canvas', sitePath, key, data.propJson[key], value[key])
    return out
  }
  if (data.kind === 'material') {
    const path = `${reg}/tiles.png`
    const sheet = await png('tiles.png')
    const size = data.settings.material.tileSize
    if (sheet.height !== size || sheet.width % size) {
      out.push({ check: 'canvas', site: { originalPath: path }, message: `묶음 tiles.png가 ${sheet.width}×${sheet.height}입니다` })
      return out
    }
    const cuts = Array.from({ length: sheet.width / size }, (_, i) => crop(sheet, i * size, 0, size, size))
    pixels(out, data.variants.length === cuts.length ? 'pixels' : 'variants', path, data.variants, cuts, '변형')
    const value = await json('material.json')
    const jsonPath = `${reg}/material.json`
    same(out, 'material-repeat', jsonPath, 'repeat', data.materialJson.repeat, value.repeat)
    same(out, 'variants', path, 'variants', data.materialJson.variants, value.variants)
    same(out, 'canvas', path, 'tileSize', data.materialJson.tileSize, value.tileSize)
    const verdicts = (rows: unknown) => Array.isArray(rows) ? rows.map((row) => Array.isArray(row) ? row.map((edge) => `${String(asRecord(edge, 'seam').edge)}:${String(asRecord(edge, 'seam').severity)}`) : row) : rows
    same(out, 'tile-seams', jsonPath, 'seams', verdicts(data.materialJson.seams), verdicts(value.seams))
    same(out, 'tile-seams', jsonPath, 'mixedSeams', data.materialJson.mixedSeams ?? null, value.mixedSeams ?? null)
    return out
  }
  const reference = data.tilesetJson
  const value = await json('tileset.json')
  const jsonPath = `${reg}/tileset.json`
  const { width: w, height: h } = tilesetTileSize({ tileSize: data.tileSize, view: data.view, layout: data.layout, upper: { source: 'words', description: '-' }, lower: { source: 'words', description: '-' } })
  const sheet = await png('tiles.png')
  const original = decodePng(await readFile(join(read.game, ...`${reg}/tiles.png`.split('/'))))
  if (sheet.width !== original.width || sheet.height !== original.height) out.push({ check: 'canvas', site: { originalPath: `${reg}/tiles.png` }, message: `묶음 tiles.png가 ${sheet.width}×${sheet.height}입니다(게임 ${original.width}×${original.height})` })
  else pixels(out, 'pixels', `${reg}/tiles.png`, [original], [sheet], '타일 시트')
  const lower = await png('lower.png')
  pixels(out, 'pixels', `${reg}/lower.png`, [data.lower ?? data.tiles[0]], [lower], '아래 바탕')
  for (const key of ['layout', 'tileSize', 'view', 'tileWidth', 'tileHeight', 'columns', 'lower']) same(out, 'tileset-layout', jsonPath, key, reference[key] ?? null, value[key] ?? null)
  const cells = (rows: unknown) => Array.isArray(rows) ? rows.map((row) => { const r = asRecord(row, 'tile'); return [r.index, r.bitmask, r.atlas] }) : rows
  same(out, 'tileset-layout', jsonPath, 'tiles', cells(reference.tiles), cells(value.tiles))
  same(out, 'tile-seams', jsonPath, 'pairs', reference.pairs, value.pairs)
  same(out, 'tile-seams', jsonPath, 'mismatches', reference.mismatches, value.mismatches)
  const variants = (raw: unknown) => raw && typeof raw === 'object' ? { upper: (raw as Record<string, unknown>).upper, lower: (raw as Record<string, unknown>).lower, weights: (raw as Record<string, unknown>).weights } : null
  same(out, 'variants', jsonPath, 'variants', variants(reference.variants), variants(value.variants))
  if (reference.variants !== undefined) {
    if (!exportJson.files['variants.png'] || !(await exists(join(bundleDir, 'variants.png')))) {
      out.push({ check: 'variants', site: { originalPath: jsonPath }, message: '비교용 묶음에 변형 그림(variants.png)이 없습니다' })
    } else {
      const strip = await png('variants.png')
      const cuts = Array.from({ length: Math.floor(strip.width / w) }, (_, i) => crop(strip, i * w, 0, w, h))
      pixels(out, 'variants', jsonPath, [...data.variants.upper, ...data.variants.lower], cuts, '변형')
    }
  }
  const linkPath = data.linkPath
  for (const slot of ['upper', 'lower'] as const) {
    const wanted = data.sides[slot]
    const got = exportJson.materials?.[slot]
    const material = links[slot]
    const expected = wanted.source === 'make'
      ? (material ? { source: 'asset', assetId: material.meta.assetId, name: wanted.name } : null)
      : wanted
    same(out, 'terrain-links', linkPath, `${slot === 'upper' ? '위' : '아래'} 재질`, expected, got ?? null)
  }
  return out
}
