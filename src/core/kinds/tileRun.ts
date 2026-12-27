/**
 * M6b-tools: the run folder of `python/kinds.py` for 재질, 타일셋, 벽 세트 (m6b-kinds.md 4절, tileFolder.ts). The core
 * decides when to run and what to keep; these functions take settings, documents and `TileKindFinish` values only, so
 * they do not depend on how the core stores them.
 */

import { execFile } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { StageCheck } from '../../shared/stages'
import { BOX_WALL_VARIANTS, isBoxWall, type TileKindFinish, type TileKindSettings, type TileMotion } from '../../shared/tileKinds'
import type { AssetHandle } from '../asset'
import type { BlobRef } from '../blobs'
import { readJson, writeJsonAtomic } from '../fsx'
import { sha256 } from '../hash'
import type { PixelDocument } from '../methods/pixel/document'
import { documentHash } from '../stage'
import type { SkippedCheck } from '../stages/state'
import { framePng, readKindChecks } from './run'
import { DIRECT_MATERIAL } from './tileFolder'
import type { TileEdgeSpec, TilePyMode, TilePyRequest, TilePyResult, TilePySpec, TileStageSpec } from './tileFolder'
import type { TileEdgeRun } from '../../shared/tileEdgeAsk'
import { acceptedEdge } from './tileEdgeAsk'
import { pythonToolsError } from '../pythonTools'
import { decodePng } from '../png'
import { materialPatternChecks } from './materialDensity'

const execute = promisify(execFile)

type Settings<K extends TileKindSettings['kind']> = Extract<TileKindSettings, { kind: K }>
type Finish<K extends TileKindFinish['kind']> = Extract<TileKindFinish, { kind: K }>
export type TileSide = 'upper' | 'lower'

export interface TileRunOptions {
  resourceRoot: string
  pythonPath?: string
  signal?: AbortSignal
  progress?: (text: string, done: number, total: number) => void
  skip?: string[]
}

/** What a run gave back. `pictures` holds every PNG the result names, keyed by its path under `out/`. */
export interface TileRunOutput {
  result: TilePyResult
  checks: StageCheck[]
  skipped: SkippedCheck[]
  pictures: Map<string, Buffer>
}

const INPUT_PNG = /^(?:(?:picture|island|swatch|actor|floor|wall|box-material|box-reference|motion-pattern|motion-mask)|tiles\/[1-9]\d*|sheet\/(?:\d+|lower)|variants\/(?:upper|lower)-[1-9]\d*|materials\/(?:upper|lower))\.png$/
const OUTPUT_PNG = /^(?:tiles\/[1-9]\d*|sheet\/(?:\d+|lower)|variants\/(?:upper|lower)-[1-9]\d*|walls|walls-low|motion-mask|motion-cuts(?:\/(?:\d|1[0-5]))?|review\/[-\w]+)\.png$/

/** M41 1-4: property order is part of the key. */
export function tileMotionKey({ side, pattern, direction, cuts, loopMs, mask }: TileMotion): string {
  return sha256(JSON.stringify({ side, pattern: pattern?.hash ?? null, direction, cuts, loopMs, mask: mask?.hash ?? null }))
}

// ── 설정 → Python 값 ───────────────────────────────────────

/** W83 E2: the shape as python reads it (`settings["edge"]`). */
export function tileEdgeSpec(edge: TileEdgeRun): TileEdgeSpec {
  return { ...edge.values, brush: edge.brush, band: edge.band }
}

/**
 * `input.json.kindSpec` for 02–04 (`python/stage.py`). The core writes it beside `fit`. `edge` (W83 E2): the 경계 모양 a
 * 16-piece tileset's pieces follow, so python's shape checks and the put-back follow it too.
 */
export function tileStageSpec(settings: TileKindSettings, edge?: TileEdgeRun | null): TileStageSpec {
  if (settings.kind === 'material') {
    const { tileSize, repeat, variants, view } = settings.material
    return { kind: 'material', material: { tileSize, repeat, variants, view } }
  }
  if (settings.kind === 'tileset') {
    const { tileSize, view, layout } = settings.tileset
    return { kind: 'tileset', tileset: { tileSize, view, layout, variantPatch: layout === 47, ...lowerSpec(settings), ...(edge && layout === 16 && { edge: tileEdgeSpec(edge) }) } }
  }
  if (settings.kind === 'door') {
    const { view, tileSize, states, leafWords } = settings.door
    return { kind: 'door', door: { view, tileSize, states, ...(leafWords && { directArt: true as const }) } }
  }
  if (isBoxWall(settings.wall)) {
    const { view, shape, tileSize, material } = settings.wall
    return { kind: 'wall', wall: { view, shape, tileSize, ...(material.source === 'words' && { directArt: true as const }), ...(view === 'quarter' && { variants: settings.wall.variants ?? BOX_WALL_VARIANTS }) } }
  }
  const { actor: _actor, ...wall } = settings.wall
  return { kind: 'wall', wall }
}

/** The explicit empty side or the text needed to recognize legacy side-view sky. */
function lowerSpec(settings: Settings<'tileset'>): { lower?: Exclude<Settings<'tileset'>['tileset']['lower'], { source: 'asset' }> } {
  const { lower } = settings.tileset
  return lower.source === 'asset' ? {} : { lower }
}

/** `in.json.spec` for the 05 modes. `palette` is the document's palette. */
export function tilePySpec(settings: TileKindSettings, palette: string[], edge?: TileEdgeRun | null): TilePySpec {
  const criteria = { palette: { colors: palette } }
  const stage = tileStageSpec(settings, edge)
  if (stage.kind === 'material') return { kind: 'material', char: 'tiles', material: stage.material, criteria }
  if (stage.kind === 'tileset') return { kind: 'tileset', char: 'tiles', tileset: stage.tileset, criteria }
  if (stage.kind === 'door') return { kind: 'door', char: 'doors', door: stage.door, criteria }
  return { kind: 'wall', char: 'walls', wall: stage.wall, criteria }
}

// ── 실행 폴더 ──────────────────────────────────────────────

/**
 * Writes the folder, runs `python/kinds.py`, checks the result belongs to this request and reads every PNG it names.
 * A result with `failure` is returned, not thrown: material-start's shortfall carries its check and `found`.
 */
export async function runTilePython(root: string, request: TilePyRequest, pictures: Record<string, Uint8Array>, options: TileRunOptions): Promise<TileRunOutput> {
  await mkdir(root, { recursive: true })
  const dir = await mkdtemp(join(resolve(root), 'tile-'))
  try {
    for (const [name, image] of Object.entries(pictures)) {
      if (!INPUT_PNG.test(name)) throw new Error(`마무리 도구의 입력 PNG 이름이 올바르지 않습니다. ${name}`)
      await mkdir(join(dir, name, '..'), { recursive: true })
      await writeFile(join(dir, name), image)
    }
    await writeJsonAtomic(join(dir, 'in.json'), request)
    options.progress?.('마무리 도구를 실행합니다', 0, 1)
    await execute(options.pythonPath ?? 'python3', ['-B', resolve(options.resourceRoot, 'python/kinds.py'), dir], { cwd: dir, signal: options.signal })
      .catch((error: unknown) => { throw pythonToolsError(error) ?? error })
    const out = join(dir, 'out')
    const result = await readJson(join(out, 'result.json')) as TilePyResult
    if (result.mode !== request.mode || result.sourceHash !== request.sourceHash || !Array.isArray(result.review)) {
      throw new Error('마무리 결과의 실행 종류나 입력 해시가 요청과 다릅니다.')
    }
    const report = await readKindChecks(join(out, 'checks.json'))
    const outputs = new Map<string, Buffer>()
    for (const name of resultPngs(result)) {
      if (!OUTPUT_PNG.test(name)) throw new Error(`마무리 도구의 결과 PNG 이름이 올바르지 않습니다. ${name}`)
      const path = join(out, name)
      if (!(await lstat(path)).isFile()) throw new Error(`마무리 도구의 결과 PNG가 파일이 아닙니다. ${name}`)
      outputs.set(name, await readFile(path))
    }
    if (request.mode === 'tileset-motion' && !result.failure) {
      const { motion } = result
      const used = request.args.motion
      if (!motion || !used || motion.cuts.length !== used.cuts || motion.motionKey !== tileMotionKey({ ...used, mask: motion.mask })
        || (used.mask && used.mask.hash !== motion.mask.hash)) {
        throw new Error('움직임 결과의 컷 수나 입력 해시가 요청과 다릅니다.')
      }
      for (const [file, ref] of motionBlobFiles(motion)) {
        if (ref.ext !== 'png' || sha256(outputs.get(file)!) !== ref.hash) {
          throw new Error(`움직임 결과 PNG의 해시가 결과와 다릅니다. ${file}`)
        }
      }
    }
    options.progress?.('마무리 결과를 읽었습니다', 1, 1)
    return { result, ...report, pictures: outputs }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function motionBlobFiles(motion: NonNullable<TilePyResult['motion']>): [string, BlobRef][] {
  return [['motion-mask.png', motion.mask], ...motion.cuts.map((ref, k): [string, BlobRef] => [`motion-cuts/${k}.png`, ref])]
}

function resultPngs(result: TilePyResult): string[] {
  const names = result.review.map(({ file }) => file)
  for (const { file } of result.tiles ?? []) names.push(file)
  if (result.sheet) names.push(...result.sheet.tiles, ...(result.sheet.lower ? [result.sheet.lower] : []), ...result.sheet.variants.upper, ...result.sheet.variants.lower)
  if (result.wall) names.push(result.wall.high, ...(result.wall.low ? [result.wall.low] : []))
  if (result.motion) names.push('motion-cuts.png', ...motionBlobFiles(result.motion).map(([file]) => file))
  return names
}

// ── 문서 → 실행 폴더 ───────────────────────────────────────

/** Everything a mode reads besides the document. PNGs other assets own are passed in by the core (already pinned). */
export type TileRunInput =
  | { mode: 'material-start'; settings: Settings<'material'>; document: PixelDocument; variants?: number }
  | { mode: 'material-check'; settings: Settings<'material'>; document: PixelDocument; finish: Finish<'material'> }
  | { mode: 'tileset-start'; settings: Settings<'tileset'>; document: PixelDocument; materials: Partial<Record<TileSide, Uint8Array>>; materialVariants?: Partial<Record<TileSide, Uint8Array[]>> }
  | { mode: 'tileset-motion'; settings: Settings<'tileset'>; document: PixelDocument; finish: Finish<'tileset'>; motion: TileMotion
      island?: Uint8Array | null; materials?: Partial<Record<TileSide, Uint8Array>> }
  | {
      mode: 'tileset-check'; settings: Settings<'tileset'>; document: PixelDocument; finish: Finish<'tileset'>
      /**
       * The confirmed 04 island (body layers, 1×), for the mask colours; null leaves the colours to the tiles themselves
       * (export only needs the neighbour numbers).
       */
      island: Uint8Array | null
      materials: Partial<Record<TileSide, Uint8Array>>
      variantPngs?: ReadonlyMap<string, Uint8Array>
      transforms?: NonNullable<TilePyRequest['args']['transforms']>
    }
  /** W96 door set: the wall set's pinned atlas, and the wall set's floor for the sample rooms. */
  | { mode: 'door'; settings: Settings<'door'>; document: PixelDocument; wall: Uint8Array; floor?: Uint8Array; actor?: Uint8Array | null; roomOnly?: boolean; guidesOnly?: boolean }
  | { mode: 'wall'; settings: Settings<'wall'>; document: PixelDocument; actor: Uint8Array | null; roomOnly?: boolean; guidesOnly?: boolean
      /** W95 box wall: the chosen floor's picture for the sample rooms and the floor checks. */
      floor?: Uint8Array | null }

/**
 * The reference layer `swatch` (`CARRIED_REFERENCE_LAYERS`), matched by layer id or name; null when there is none.
 * material-start compares its blob with the 02 version's before calling (m6b-kinds.md 2-1절): that is the core's check.
 */
export function swatchLayerBlob(document: PixelDocument, id = 'swatch'): BlobRef | null {
  const layer = document.layers.find((item) => item.kind === 'reference' && (item.id === id || item.name === id))
  return layer?.kind === 'reference' ? layer.image : null
}

function cutIndex(document: PixelDocument, cut: string): number {
  const index = document.frames.findIndex(({ id }) => id === cut)
  if (index < 0) throw new Error(`마무리 값이 가리키는 컷이 문서에 없습니다. ${cut}`)
  return index
}

export async function prepareTileRun(asset: AssetHandle, input: TileRunInput): Promise<{ request: TilePyRequest; pictures: Record<string, Uint8Array> }> {
  const { document } = input
  const pictures: Record<string, Uint8Array> = {}
  const args: TilePyRequest['args'] = {}
  const cut = (frameId: string) => framePng(asset, document, frameId)
  switch (input.mode) {
    case 'material-start': {
      pictures['picture.png'] = await cut(document.frames[0].id)
      const direct = swatchLayerBlob(document, DIRECT_MATERIAL)
      // Historical confirmed versions keep the original swatch for byte-identical finishing.
      const swatch = direct ?? swatchLayerBlob(document)
      if (direct) args.directMaterial = true
      if (swatch) pictures['swatch.png'] = await asset.blobs.get(swatch)
      args.variants = input.variants ?? input.settings.material.variants
      break
    }
    case 'material-check': {
      if (swatchLayerBlob(document, DIRECT_MATERIAL)) args.directMaterial = true
      for (const [i, frame] of document.frames.entries()) pictures[`tiles/${i + 1}.png`] = await cut(frame.id)
      args.swatch = input.finish.route === 'swatch' && input.finish.swatch
        ? input.finish.swatch.map(({ cut: id, x, y }) => ({ cut: cutIndex(document, id) + 1, x, y }))
        : null
      break
    }
    case 'tileset-start':
    case 'tileset-motion':
    case 'tileset-check': {
      for (const side of ['upper', 'lower'] as const) {
        const material = input.materials?.[side]
        if (material) pictures[`materials/${side}.png`] = material
      }
      if (input.mode === 'tileset-start') {
        if (document.tileContactsPrepared) args.keepContacts = true
        for (const side of ['upper', 'lower'] as const) {
          for (const [n, picture] of (input.materialVariants?.[side] ?? []).entries()) {
            pictures[`variants/${side}-${n + 1}.png`] = picture
          }
        }
        pictures['picture.png'] = await cut(document.frames[0].id)
        break
      }
      const { finish } = input
      if (finish.tiles.length !== input.settings.tileset.layout) throw new Error('타일 수가 설정과 다릅니다.')
      for (const [i, id] of finish.tiles.entries()) pictures[`sheet/${i}.png`] = await cut(document.frames[cutIndex(document, id)].id)
      if (input.settings.tileset.layout === 47) {
        if (!finish.lower) throw new Error('47장 타일셋의 아래 바탕 컷이 없습니다.')
        pictures['sheet/lower.png'] = await cut(finish.lower)
      }
      for (const side of ['upper', 'lower'] as const) {
        for (const [n, id] of finish.variants[side].entries()) {
          pictures[`variants/${side}-${n + 1}.png`] = (input.mode === 'tileset-check' ? input.variantPngs?.get(id) : undefined) ?? await cut(id)
        }
      }
      if (input.island) pictures['island.png'] = input.island
      args.weights = finish.weights
      const bedding: NonNullable<typeof args.beddingVariants> = {}, calm: typeof bedding = {}
      for (const side of ['upper', 'lower'] as const) {
        const detail = finish.terrainDetail?.[side]
        if (detail?.pictures.some(({ rule }) => 'depth' in rule && rule.depth === 'deep')) {
          bedding[side] = detail.weights.length - 1
        } else if (detail?.pictures.some(({ id, rule }) => id === 'deep' && rule.place === 'deep')) {
          calm[side] = detail.weights.length - 1
        }
      }
      if (Object.keys(bedding).length) args.beddingVariants = bedding
      if (Object.keys(calm).length) args.calmVariants = calm
      if (finish.contactsPrepared) args.keepContacts = true
      if (input.mode === 'tileset-motion') {
        const { motion } = input
        args.motion = motion
        if (asset.meta.nativeTiles && input.settings.tileset.view === 'quarter' && input.settings.tileset.lower.source !== 'empty') {
          args.nativeQuarterMask = true
        }
        if (motion.pattern) pictures['motion-pattern.png'] = await asset.blobs.get(motion.pattern)
        if (motion.mask) pictures['motion-mask.png'] = await asset.blobs.get(motion.mask)
      } else if (input.transforms?.length) args.transforms = input.transforms
      break
    }
    case 'door': {
      pictures['picture.png'] = await cut(document.frames[0].id)
      pictures['wall.png'] = input.wall
      if (input.actor) pictures['actor.png'] = input.actor
      if (input.floor) pictures['floor.png'] = input.floor
      if (input.roomOnly) args.roomOnly = true
      if (input.guidesOnly) args.guidesOnly = true
      break
    }
    case 'wall': {
      pictures['picture.png'] = await cut(document.frames[0].id)
      if (input.actor) pictures['actor.png'] = input.actor
      if (input.floor) pictures['floor.png'] = input.floor
      const texture = document.boxWallTexture
      if (input.settings.wall.view === 'quarter' && texture && !input.roomOnly && !input.guidesOnly) {
        args.boxMaterialScale = texture.scale
        pictures['box-material.png'] = await asset.blobs.get(texture.material)
        if (texture.reference) pictures['box-reference.png'] = await asset.blobs.get(texture.reference)
      }
      if (input.roomOnly) args.roomOnly = true
      if (input.guidesOnly) args.guidesOnly = true
      break
    }
  }
  const edge = input.settings.kind === 'tileset' ? await acceptedEdge(asset) : null
  const request: TilePyRequest = { mode: input.mode, sourceHash: documentHash(document), spec: tilePySpec(input.settings, document.palette, edge), args }
  return { request, pictures }
}

/** Prepare and run a tile mode. Motion's mask and cut sheets are stored in the asset's blob store. */
export async function runTileMode(asset: AssetHandle, input: TileRunInput, workRoot: string, options: TileRunOptions): Promise<TileRunOutput> {
  const { request, pictures } = await prepareTileRun(asset, input)
  const output = await runTilePython(workRoot, { ...request, skip: options.skip }, pictures, options)
  if (input.mode === 'material-start' && output.result.tiles?.length) {
    output.checks.push(...materialPatternChecks(output.result.tiles.map(({ file }) => decodePng(output.pictures.get(file)!)), input.settings.material.tileSize))
  } else if (input.mode === 'material-check' && input.document.frames.length) {
    output.checks.push(...materialPatternChecks(input.document.frames.map((_, i) => decodePng(pictures[`tiles/${i + 1}.png`])), input.settings.material.tileSize))
  }
  if (output.result.motion) {
    for (const [file] of motionBlobFiles(output.result.motion)) await asset.blobs.put(output.pictures.get(file)!, 'png')
  }
  return output
}

// ── 결과 → 마무리 값 ───────────────────────────────────────

/**
 * material-start's route and cut places. `cuts` are the ids the core gave the cuts it made from `result.tiles`, in
 * order (cut 1 = the 04 picture). The swatch route is the one whose tiles were cut from the swatch.
 */
export function materialFinishOf(result: TilePyResult, cuts: string[]): Finish<'material'> {
  const tiles = result.tiles ?? []
  if (tiles.length !== cuts.length) throw new Error('변형 수와 컷 수가 다릅니다.')
  const fromSwatch = tiles.some(({ cut }) => cut !== null)
  return {
    kind: 'material', route: fromSwatch ? 'swatch' : 'drafts',
    swatch: fromSwatch ? tiles.flatMap(({ cut }, i) => cut ? [{ cut: cuts[i], ...cut }] : []) : null
  }
}

/** tileset-start's sheet as finish values, with the cut ids the core gave each file of `result.sheet`. */
export function tilesetFinishOf(result: TilePyResult, ids: { tiles: string[]; lower: string | null; variants: Record<TileSide, string[]> },
  contactsPrepared?: true): Finish<'tileset'> {
  const sheet = result.sheet
  if (!sheet || sheet.tiles.length !== ids.tiles.length || (sheet.lower === null) !== (ids.lower === null) ||
    sheet.variants.upper.length !== ids.variants.upper.length || sheet.variants.lower.length !== ids.variants.lower.length) {
    throw new Error('타일셋 첫 실행의 결과와 컷 수가 다릅니다.')
  }
  const counts = { upper: ids.variants.upper.length, lower: ids.variants.lower.length }
  return {
    kind: 'tileset', tiles: ids.tiles, lower: ids.lower, variants: ids.variants, harmonized: sheet.harmonized,
    ...(contactsPrepared && { contactsPrepared }),
    weights: counts.upper + counts.lower ? { upper: defaultVariantWeights(counts.upper), lower: defaultVariantWeights(counts.lower) } : null
  }
}

/** game-workbench `default_variant_weights`: the plain tile gets three fifths; odd counts double the units. */
export function defaultVariantWeights(count: number): number[] {
  const unit = count % 2 === 0 ? 1 : 2
  return [Math.max(1, Math.floor(3 * count * unit / 2)), ...Array.from({ length: count }, () => unit)]
}

/** Store the wall atlas strips. */
export async function wallFinishOf(asset: AssetHandle, output: TileRunOutput): Promise<Finish<'wall'>> {
  const wall = output.result.wall
  const high = wall && output.pictures.get(wall.high)
  const low = wall?.low && output.pictures.get(wall.low)
  if (!high || (wall?.low && !low)) return { kind: 'wall', pieces: null }
  const png = async (bytes: Buffer) => ({ hash: (await asset.blobs.put(bytes, 'png')).hash, ext: 'png' as const })
  return { kind: 'wall', pieces: { high: await png(high), ...(low && { low: await png(low) }) } }
}

export type { TilePyMode }
