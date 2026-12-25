import { legacyShape } from '../../shared/tileEdgeShape'
/**
 * M6b-tools: the bundle files of 재질, 타일셋, 벽 세트 (m6b-kinds.md 6절). Names are game-workbench's install names
 * (`TILE_KIND_BUNDLE_FILES`). Check values in material.json and tileset.json come from running material-check or
 * tileset-check on the confirmed version: the same picture gives the same numbers.
 */

import { isDeepStrictEqual } from 'node:util'
import boxWallRules from '../../../resources/rules/boxWallRules.json'
import wallRules from '../../../resources/rules/wallRules.json'
import {
  BOX_WALL_ROLES, BOX_WALL_VARIANTS, QUARTER_BOX_WALL, TILE_KIND_BUNDLE_FILES, TILE_MOTION_FILES, WALL_FINISH_STAGE, TOP_WALL_ORIGINALS, TOP_WALL_ROLES, isBoxWall, topWallOriginal, wallPieceHeight, tilesetQuarterSides, tilesetTileSize,
  type MaterialJson, type TileMotion, type TilesetMotionJson, type TileKind, type TileKindAssetJson, type TileKindFinish, type TileKindSettings,
  type BoxWallJson, type QuarterBoxWallJson, type BoxWallSettings, type FrontWallSettings, type TilesetExportFields, type TilesetJson, type TilesetSettings, type QuarterWallJson, type TopWallJson, type WallSettings
} from '../../shared/tileKinds'
import { QUARTER_SIDE_DEFAULTS, type QuarterSides } from '../../shared/quarterSides'
import { openAsset, type AssetHandle } from '../asset'
import { readProfile } from '../library'
import type { MethodExport } from '../method'
import type { PixelDocument } from '../methods/pixel/document'
import { BODY_KINDS, renderFrame } from '../methods/pixel/render'
import { blankImage, decodePng, encodePng, paste, type Rgba } from '../png'
import { findPython } from '../pythonSetup'
import type { VersionFile } from '../stage'
import { stageArtifactsOf } from '../stages/state'
import { copyTilePackBorder, inspectTilePackBorders, tilePackHasFixedBorder } from './tilePack'
import { buildTerrainDetail } from './terrainDetail'
import { runTileMode, type TileRunOptions } from './tileRun'
import { tileMotionDurations } from '../../shared/tileMotion'

type Files = MethodExport['files']
type TileExport = MethodExport & { exportFields: Partial<TilesetExportFields> }
type Finish<K extends TileKindFinish['kind']> = Extract<TileKindFinish, { kind: K }>

const json = (path: string, value: object) => ({ path, bytes: Buffer.from(`${JSON.stringify(value, null, 2)}\n`) })

function bundle(doc: PixelDocument, kind: TileKind, files: Files, exportFields: Partial<TilesetExportFields> = {}): TileExport {
  const assetJson: TileKindAssetJson = {
    version: 1, kind, ...(doc.palette.length >= 2 && { palette: { file: null, colors: doc.palette } })
  }
  return { files, assetJson: { ...assetJson }, motions: [], rig: { body: null, weaponPart: false, hasPartRig: false }, exportFields }
}

async function cut(asset: AssetHandle, doc: PixelDocument, frameId: string): Promise<Rgba> {
  if (!doc.frames.some(({ id }) => id === frameId)) throw new Error(`마무리 값이 가리키는 컷이 문서에 없습니다. ${frameId}`)
  return renderFrame(doc, { blobs: asset.blobs }, frameId, BODY_KINDS, true)
}

function row(images: Rgba[], width: number, height: number): Rgba {
  const strip = blankImage(width * images.length, height)
  for (const [i, image] of images.entries()) paste(strip, image, i * width, 0)
  return strip
}

/** game-workbench `kinds/wall.py` `manifest`, from the settings and wallRules.json. */
export function wallJson(wall: FrontWallSettings): TopWallJson
export function wallJson(wall: Pick<Extract<WallSettings, { view: 'quarter' }>, 'tileSize' | 'height' | 'layout'>): QuarterWallJson
export function wallJson(
  wall: FrontWallSettings | (Pick<Extract<WallSettings, { view: 'quarter' }>, 'tileSize' | 'height' | 'layout'> & { view?: 'quarter' })
): QuarterWallJson | TopWallJson {
  if (wall.view === 'top-down') {
    return {
      version: 2, view: wall.view, tileSize: wall.tileSize, frontHeight: wall.frontHeight,
      file: TILE_KIND_BUNDLE_FILES.wall.high, columns: TOP_WALL_ORIGINALS.length,
      pieces: TOP_WALL_ROLES.map((role, index) => {
        const original = topWallOriginal(role)
        return { index, role, atlas: [TOP_WALL_ORIGINALS.indexOf(original), 0], flipX: original !== role }
      }),
      fallback: TOP_WALL_ROLES.indexOf('top')
    }
  }
  const { tileSize: size, height, layout } = wall
  return {
    version: 1, view: 'quarter', tileSize: size, tileWidth: size, tileHeight: size / 2, columns: layout,
    high: { file: TILE_KIND_BUNDLE_FILES.wall.high, height: height * size },
    low: { file: TILE_KIND_BUNDLE_FILES.wall.low, height: size / 2 },
    pieces: wallRules.pieces.slice(0, layout).map(([role, mask], index) => ({ index, role: String(role), mask: Number(mask), atlas: [index, 0] })),
    fallback: wallRules.fallback
  }
}

/**
 * W95 `wall.json` 판 3 (w95-box-wall.md 1절): the pieces in boxWallRules.json order, `variants` rows of
 * pieces. game-workbench `readBoxWallOutput` reads it; nothing here is flipped or left to a fallback.
 */
export function boxWallJson(wall: Pick<BoxWallSettings, 'tileSize'>, variants: number): BoxWallJson {
  const names = TILE_KIND_BUNDLE_FILES.wall
  return {
    ...boxWallRules.format as Pick<BoxWallJson, 'version' | 'view' | 'shape'>, tileSize: wall.tileSize, file: names.high, columns: BOX_WALL_ROLES.length,
    variants: { count: variants, pick: boxWallRules.variants.pick },
    pieces: BOX_WALL_ROLES.map((role, index) => ({ index, role, atlas: [index, 0] }))
  }
}

function validQuarterBoxLayout(tileSize: number, variants: number) {
  return Number.isInteger(tileSize) && tileSize >= 8 && tileSize <= 64 && tileSize % 2 === 0 &&
    Number.isInteger(variants) && variants >= 1 && variants <= BOX_WALL_VARIANTS
}

export function quarterBoxWallJson({ tileSize }: { tileSize: number }, variants: number): QuarterBoxWallJson {
  if (!validQuarterBoxLayout(tileSize, variants)) throw new Error('쿼터뷰 상자 벽의 칸 크기와 변형 수를 확인하세요.')
  const highHeight = tileSize * QUARTER_BOX_WALL.highHeight
  return {
    ...boxWallJson({ tileSize }, variants),
    ...QUARTER_BOX_WALL.format as Pick<QuarterBoxWallJson, 'version' | 'view' | 'shape'>,
    tileWidth: tileSize, tileHeight: tileSize / 2, highHeight, lowHeight: Math.round(tileSize * QUARTER_BOX_WALL.lowHeight),
    anchor: [tileSize / 2, highHeight + Math.round(tileSize / 4)]
  }
}

/** Compare the output with the canonical metadata for the requested tile size and variant count. */
export function validQuarterBoxWallOutput(value: unknown, tileSize: number, variants: number,
  walls: { width: number; height: number }): boolean {
  if (!validQuarterBoxLayout(tileSize, variants)) return false
  const expected = quarterBoxWallJson({ tileSize }, variants)
  return isDeepStrictEqual(value, expected) && walls.width === tileSize * expected.columns &&
    walls.height === (expected.highHeight + expected.tileHeight) * QUARTER_BOX_WALL.banks.length * variants
}

async function exportMaterial(asset: AssetHandle, version: VersionFile<PixelDocument>, settings: Extract<TileKindSettings, { kind: 'material' }>, value: TileKindFinish | null, options: RunOptions): Promise<TileExport> {
  const doc = version.document
  const finish: Finish<'material'> = value?.kind === 'material' ? value : { kind: 'material', route: 'drafts', swatch: null }
  const size = settings.material.tileSize
  if (doc.width !== size || doc.height !== size) throw new Error('마무리의 타일 크기가 설정과 다릅니다.')
  const output = await runTileMode(asset, { mode: 'material-check', settings, document: doc, finish }, options.workRoot, options)
  const failed = output.checks.find((check) => check.level === 'block' && !check.ok && check.id !== 'seams')
  if (failed || !output.result.material) throw new Error(`마무리 검사를 통과하지 못했습니다. ${failed?.text ?? ''}`.trim())
  const tiles = await Promise.all(doc.frames.map(({ id }) => cut(asset, doc, id)))
  const names = TILE_KIND_BUNDLE_FILES.material
  const material: MaterialJson = output.result.material
  return bundle(doc, 'material', [{ path: names.tiles, bytes: encodePng(row(tiles, size, size)) }, json(names.json, material)])
}

function materialChoice(asset: AssetHandle, choice: TilesetSettings['upper']): Promise<TilesetExportFields['materials']['upper']>
function materialChoice(asset: AssetHandle, choice: TilesetSettings['lower']): Promise<TilesetExportFields['materials']['lower']>
async function materialChoice(asset: AssetHandle, choice: TilesetSettings['lower']): Promise<TilesetExportFields['materials']['lower']> {
  if (choice.source === 'empty') return { source: 'empty' }
  if (choice.source === 'words') return { source: 'words', description: choice.description }
  const material = await openAsset(asset.lib, choice.assetId)
  return { source: 'asset', assetId: material.meta.assetId, name: material.meta.name }
}

/**
 * W85: the sides a quarter tileset sends. Left unchanged, the edge-shape preview shows the default sides at the
 * game's floor thickness, so a game with a thickness gets those defaults too; a game without one gets no sides.
 */
export async function exportedQuarterSides(asset: AssetHandle, tileset: TilesetSettings, receiver?: string | null): Promise<QuarterSides | undefined> {
  if (tileset.view !== 'quarter') return
  const chosen = tilesetQuarterSides(tileset)
  if (chosen) return chosen
  const gameId = receiver ?? asset.meta.profile?.gameId
  if (!gameId) return
  const profile = await readProfile(asset.lib, gameId).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  })
  return profile?.floorThickness ? { ...QUARTER_SIDE_DEFAULTS } : undefined
}

/** Package the AI tiles as the existing 16-corner atlas, without changing the confirmed drawing. */
async function packTilesetVersion(asset: AssetHandle, version: VersionFile<PixelDocument>, pack: NonNullable<Finish<'material'>['terrainPack']>) {
  const doc = structuredClone(version.document)
  const borders = await inspectTilePackBorders(asset, doc)
  const base = borders.base.image
  const variantImages = new Map<string, Rgba>()
  for (const entry of [borders.base, ...borders.variants]) {
    if (entry.problem) throw new Error(`마무리 검사를 통과하지 못했습니다. ${entry.problem}`)
  }
  for (const { id, image, cells } of borders.variants) {
    copyTilePackBorder(base, image, cells)
    variantImages.set(id, image)
  }
  const variants = doc.frames.slice(1).map(({ id }) => id)
  const layer = doc.layers.find((entry) => entry.kind === 'pixel' && entry.visible)
  if (layer?.kind !== 'pixel') throw new Error('타일 그림을 넣을 픽셀 레이어가 없습니다.')
  const tiles: string[] = []
  for (let mask = 0; mask < 15; mask++) {
    const id = `mask-${mask}`
    const { width, height } = base
    const image = blankImage(width, height)
    const shape = legacyShape(mask, { width, height, quarter: false })
    for (let i = 0; i < shape.length; i++) {
      if (shape[i]) image.data.set(base.data.subarray(i * 4, i * 4 + 4), i * 4)
    }
    layer.cels[id] = { image: await asset.blobs.put(encodePng(image), 'png'), x: 0, y: 0, z: 0 }
    doc.frames.push({ id, durationMs: 100 })
    tiles.push(id)
  }
  tiles.push(doc.frames[0].id)
  const finish: Finish<'tileset'> = {
    kind: 'tileset', tiles, lower: null, variants: { upper: variants, lower: [] },
    weights: { upper: pack.weights, lower: [1] }, harmonized: null, terrainDetail: { upper: pack }
  }
  return { version: { ...version, document: { ...doc, finish } }, finish, variantImages }
}

async function exportTileset(asset: AssetHandle, version: VersionFile<PixelDocument>, settings: Extract<TileKindSettings, { kind: 'tileset' }>, finish: TileKindFinish | null, options: RunOptions, variantImages?: ReadonlyMap<string, Rgba>): Promise<TileExport> {
  const doc = version.document
  if (finish?.kind !== 'tileset') throw new Error('마무리의 타일 묶음이 없습니다. 마무리를 다시 실행해 주세요.')
  const { layout } = settings.tileset
  const { width: w, height: h } = tilesetTileSize(settings.tileset)
  if (doc.width !== w || doc.height !== h) throw new Error('마무리의 타일 크기가 설정과 다릅니다.')
  const tiles = await Promise.all(finish.tiles.map((id) => cut(asset, doc, id)))
  const lower = finish.lower ? await cut(asset, doc, finish.lower) : tiles[0]
  // Only the numbers are needed here: the mask check (confirmed at 05) is not repeated without the island and materials.
  const variantPngs = variantImages && new Map(Array.from(variantImages, ([id, image]) => [id, encodePng(image)]))
  const output = await runTileMode(asset, { mode: 'tileset-check', settings, document: doc, finish, island: null, materials: {}, variantPngs }, options.workRoot, options)
  const failed = output.checks.find((check) => check.level === 'block' && !check.ok && !['neighbours', 'masks'].includes(check.id))
  if (failed || !output.result.tileset) throw new Error(`마무리 검사를 통과하지 못했습니다. ${failed?.text ?? ''}`.trim())
  const base = output.result.tileset as unknown as TilesetJson // checked by tileset-check
  const quarterSides = await exportedQuarterSides(asset, settings.tileset, options.exportGameId)
  if (quarterSides) base.quarterSides = quarterSides
  if (finish.motion) return exportMovingTileset(asset, doc, settings, finish, finish.motion, base, options)
  const names = TILE_KIND_BUNDLE_FILES.tileset
  const sheet = blankImage(8 * w, Math.ceil(layout / 8) * h)
  for (const [i, tile] of tiles.entries()) paste(sheet, tile, (i % 8) * w, Math.floor(i / 8) * h)
  const value: TilesetJson = { ...base, lower: layout === 47 ? names.lower : null }
  if (finish.harmonized) value.harmonized = finish.harmonized
  const files: Files = [{ path: names.tiles, bytes: encodePng(sheet) }, { path: names.lower, bytes: encodePng(lower) }]
  const extra = [...finish.variants.upper, ...finish.variants.lower]
  if (extra.length && value.variants) {
    const images = await Promise.all(extra.map((id) => variantImages?.get(id) ?? cut(asset, doc, id)))
    files.push({ path: names.variants, bytes: encodePng(row(images, w, h)) })
    value.variants = { ...value.variants, file: names.variants }
  } else {
    delete value.variants
  }
  const detail = await buildTerrainDetail(asset, finish.terrainDetail, w, h, doc.palette, {
    upper: finish.variants.upper.length, lower: finish.variants.lower.length
  })
  if (detail) {
    value.terrainDetail = detail.detail
    if (detail.atlas) files.push({ path: names.detail, bytes: detail.atlas })
  }
  files.push(json(names.json, value))
  const materials = { upper: await materialChoice(asset, settings.tileset.upper), lower: await materialChoice(asset, settings.tileset.lower) }
  return bundle(doc, 'tileset', files, { materials })
}

function crop(image: Rgba, x: number, y: number, width: number, height: number): Rgba {
  const out = blankImage(width, height)
  for (let row = 0; row < height; row++) {
    const from = ((y + row) * image.width + x) * 4
    out.data.set(image.data.subarray(from, from + width * 4), row * width * 4)
  }
  return out
}

/** Cut k as the k-th band from the top (m41-tile-motion.md 5-1). */
function stack(images: Rgba[]): Rgba {
  const out = blankImage(images[0].width, images[0].height * images.length)
  for (const [k, image] of images.entries()) out.data.set(image.data, k * image.data.length)
  return out
}

/**
 * M41 (m41-tile-motion.md 3-7, 5): a confirmed 06 goes out as cut 0 in the usual four files plus `motion/`. The numbers
 * come from running tileset-motion on the version again: the still-edge check replaces the neighbour numbers, and the
 * variants a full pattern made equal to the plain tile are left out, their weight going to the plain tile.
 */
async function exportMovingTileset(
  asset: AssetHandle, doc: PixelDocument, settings: Extract<TileKindSettings, { kind: 'tileset' }>, finish: Finish<'tileset'>,
  motion: TileMotion, base: TilesetJson, options: RunOptions
): Promise<TileExport> {
  if (!motion.pattern || !motion.mask) throw new Error('움직임의 무늬나 모양이 없습니다. 움직임을 다시 확정해 주세요.')
  const output = await runTileMode(asset, { mode: 'tileset-motion', settings, document: doc, finish, motion }, options.workRoot, options)
  const failed = output.checks.find((check) => check.level === 'block' && !check.ok && !['maskNeighbours', 'stillNeighbours'].includes(check.id))
  const run = output.result.motion
  if (failed || !run) throw new Error(`움직임 검사를 통과하지 못했습니다. ${failed?.text ?? ''}`.trim())
  const { layout } = settings.tileset
  const { width: w, height: h } = tilesetTileSize(settings.tileset)
  const rows = Math.ceil(layout / 8)
  const cuts = await Promise.all(run.cuts.map(async (ref) => decodePng(await asset.blobs.get(ref))))
  const extra = (cut: Rgba, i: number) => crop(cut, (i % 8) * w, (rows + Math.floor(i / 8)) * h, w, h)
  const first = layout === 47 ? 1 : 0
  const kept = (['upper', 'lower'] as const).flatMap((side) => finish.variants[side].flatMap((_, i) =>
    run.dropVariants[side].includes(i) ? [] : [first + (side === 'lower' ? finish.variants.upper.length : 0) + i]))
  const bands = cuts.map((cut) => crop(cut, 0, 0, 8 * w, rows * h))
  const lowers = cuts.map((cut) => layout === 47 ? extra(cut, 0) : crop(cut, 0, 0, w, h))
  const variantRows = kept.length ? cuts.map((cut) => row(kept.map((i) => extra(cut, i)), w, h)) : []
  const names = TILE_KIND_BUNDLE_FILES.tileset
  const value: TilesetJson = { ...base, lower: layout === 47 ? names.lower : null, mismatches: run.stillMismatches, pairs: run.stillPairs }
  if (finish.harmonized) value.harmonized = finish.harmonized
  const counts = { upper: finish.variants.upper.length - run.dropVariants.upper.length, lower: finish.variants.lower.length - run.dropVariants.lower.length }
  const weights = (side: 'upper' | 'lower') => {
    const all = finish.weights?.[side] ?? [1]
    const dropped = run.dropVariants[side].reduce((sum, i) => sum + (all[i + 1] ?? 0), 0)
    return [all[0] + dropped, ...all.slice(1).filter((_, i) => !run.dropVariants[side].includes(i))]
  }
  if (counts.upper + counts.lower) value.variants = { file: names.variants, ...counts, weights: { upper: weights('upper'), lower: weights('lower') } }
  else delete value.variants
  const moving: TilesetMotionJson = {
    version: 1, side: motion.side, cuts: motion.cuts, durations: tileMotionDurations(motion.cuts, motion.loopMs),
    files: { tiles: TILE_MOTION_FILES.tiles, lower: TILE_MOTION_FILES.lower, ...(kept.length && { variants: TILE_MOTION_FILES.variants }) }
  }
  const files: Files = [{ path: names.tiles, bytes: encodePng(bands[0]) }, { path: names.lower, bytes: encodePng(lowers[0]) }]
  if (kept.length) files.push({ path: names.variants, bytes: encodePng(variantRows[0]) })
  const detail = await buildTerrainDetail(asset, finish.terrainDetail, w, h, doc.palette, {
    upper: finish.variants.upper.length, lower: finish.variants.lower.length
  }, run.dropVariants)
  if (detail) {
    value.terrainDetail = detail.detail
    if (detail.atlas) files.push({ path: names.detail, bytes: detail.atlas })
  }
  files.push(json(names.json, { ...value, motion: moving }))
  files.push({ path: TILE_MOTION_FILES.tiles, bytes: encodePng(stack(bands)) }, { path: TILE_MOTION_FILES.lower, bytes: encodePng(stack(lowers)) })
  if (kept.length) files.push({ path: TILE_MOTION_FILES.variants, bytes: encodePng(stack(variantRows)) })
  const materials = { upper: await materialChoice(asset, settings.tileset.upper), lower: await materialChoice(asset, settings.tileset.lower) }
  return bundle(doc, 'tileset', files, { materials })
}

async function exportWall(asset: AssetHandle, version: VersionFile<PixelDocument>, settings: Extract<TileKindSettings, { kind: 'wall' }>, finish: TileKindFinish | null): Promise<TileExport> {
  const doc = version.document
  const checked = await stageArtifactsOf(asset, WALL_FINISH_STAGE, doc)
  const pieces = finish?.kind === 'wall' ? checked?.kind?.wallPieces ?? finish.pieces : null
  if (!pieces) throw new Error('마무리의 벽 조각이 없습니다. 마무리를 다시 실행해 주세요.')
  const names = TILE_KIND_BUNDLE_FILES.wall
  const high = await asset.blobs.get(pieces.high)
  if (isBoxWall(settings.wall)) {
    const size = settings.wall.tileSize
    const image = decodePng(high)
    if (settings.wall.view === 'quarter') {
      const count = settings.wall.variants ?? BOX_WALL_VARIANTS
      const value = quarterBoxWallJson(settings.wall, count)
      if (!validQuarterBoxWallOutput(value, size, count, image)) throw new Error('마무리의 벽 조각 그림 크기가 설정과 다릅니다.')
      return bundle(doc, 'wall', [{ path: names.high, bytes: high }, json(names.json, value)])
    }
    const variants = image.height / size
    if (image.width !== BOX_WALL_ROLES.length * size || !Number.isInteger(variants) || variants < 1 || variants > BOX_WALL_VARIANTS) {
      throw new Error('마무리의 벽 조각 그림 크기가 설정과 다릅니다.')
    }
    return bundle(doc, 'wall', [{ path: names.high, bytes: high }, json(names.json, boxWallJson(settings.wall, variants))])
  }
  if (settings.wall.view === 'top-down') {
    const value = wallJson(settings.wall)
    const image = decodePng(high)
    if (image.width !== value.columns * value.tileSize || image.height !== wallPieceHeight(settings.wall)) {
      throw new Error('마무리의 벽 조각 그림 크기가 설정과 다릅니다.')
    }
    return bundle(doc, 'wall', [{ path: names.high, bytes: high }, json(names.json, value)])
  }
  if (!pieces.low) throw new Error('마무리의 낮은 벽 조각이 없습니다. 마무리를 다시 실행해 주세요.')
  const value = wallJson(settings.wall)
  const width = value.columns * value.tileSize
  const strips = { high, low: await asset.blobs.get(pieces.low) }
  for (const [key, bytes] of Object.entries(strips) as ['high' | 'low', Buffer][]) {
    const image = decodePng(bytes)
    if (image.width !== width || image.height !== value.tileHeight + value[key].height) throw new Error('마무리의 벽 조각 그림 크기가 설정과 다릅니다.')
  }
  return bundle(doc, 'wall', [{ path: names.high, bytes: strips.high }, { path: names.low, bytes: strips.low }, json(names.json, value)])
}

type RunOptions = TileRunOptions & { workRoot: string; exportGameId?: string | null }

/**
 * `TileKindEntry.exportFiles` without the request lookup: the core passes the asset's tile settings, the version's
 * `finish` (until `PixelDocument.finish` takes `TileKindFinish`, m6b-kinds.md 1-2절) and the Python settings. Refuses a
 * version whose blocking checks fail, except the reason-confirmable ones (seams, neighbours).
 */
export async function exportTileFiles(
  asset: AssetHandle, version: VersionFile<PixelDocument>, settings: TileKindSettings, finish: TileKindFinish | null, options: RunOptions
): Promise<TileExport> {
  if (settings.kind === 'wall') return exportWall(asset, version, settings, finish)
  if (settings.kind === 'door') throw new Error('문틀 벌은 칸마다 소품 묶음으로 보냅니다.')
  const pythonPath = options.pythonPath ?? (await findPython(undefined, options.resourceRoot)).path
  if (settings.kind === 'material') return exportMaterial(asset, version, settings, finish, { ...options, pythonPath })
  if (asset.meta.nativeTiles && tilePackHasFixedBorder(settings.tileset) && finish?.kind === 'material' && finish.terrainPack) {
    const packed = await packTilesetVersion(asset, version, finish.terrainPack)
    return exportTileset(asset, packed.version, settings, packed.finish, { ...options, pythonPath }, packed.variantImages)
  }
  return exportTileset(asset, version, settings, finish, { ...options, pythonPath })
}
