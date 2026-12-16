import type { ErrorPoint } from '../shared/errors'
import type { SendLocation } from './sendCheckError'
import { effectColors } from '../shared/effectTemplates'
import type { EffectFile, EffectLayer } from '../shared/effects/types'
import { effectPaletteProblems, resolveEffectColor } from '../shared/effects/validate'
import { hexRgb, isHex, nearestIndex, nearestPaletteColor, rgbHex } from '../shared/layered/color'
import { snapLayeredColors } from '../shared/layered/templates'
import {
  baseLoopMs, bakeCuts, blankRgba, composeAt, composePlaced, drawLayerAt, drawLayerLocal, isEmptyLayer, lastsLife, scaleValueLayer, sentAsValues, type Placed, type Rgba,
  type SampleSources
} from '../shared/layered/sample'
import type {
  EffectLasts, EffectSheetLayerJson, EffectValueLayerJson, LayerBlob, LayeredDoc, LayeredEffectJson, LayerSheetJson, LayeredSendPreview,
  LayersJson, LoopLayer
} from '../shared/layered/types'
import { layeredProblems } from '../shared/layered/validate'
import type { AssetHandle } from './asset'
import { layerBlobs } from './kinds/layeredStages'
import type { PixelDocument } from './methods/pixel/document'
import { effectCheckProfile } from './methods/effectValues/export'
import { decodePng, encodePng } from './png'
import { pngUrl } from './stages/pictures'

const SHEET_LIMIT = 1024
const rgbKey = (r: number, g: number, b: number) => (r << 16) | (g << 8) | b
const toPng = ({ width, height, data }: Rgba) => encodePng({ width, height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) })
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

function boxOf(layer: LoopLayer, frames: (Placed | null)[]) {
  const { body } = layer
  if (body.kind !== 'values') return { x: layer.x, y: layer.y, width: body.width, height: body.height }
  const drawn = frames.filter((frame): frame is Placed => frame !== null)
  if (!drawn.length) return null
  const x = Math.min(...drawn.map((frame) => frame.x))
  const y = Math.min(...drawn.map((frame) => frame.y))
  return {
    x, y,
    width: Math.max(...drawn.map((frame) => frame.x + frame.image.width)) - x,
    height: Math.max(...drawn.map((frame) => frame.y + frame.image.height)) - y
  }
}

function sheetColumns(count: number, width: number, height: number): number {
  const min = Math.ceil(count / Math.floor(SHEET_LIMIT / height))
  const max = Math.min(count, Math.floor(SHEET_LIMIT / width))
  return min > max ? 0 : Math.min(max, Math.max(min, Math.ceil(Math.sqrt(count))))
}

function pasteFrame(sheet: Rgba, frame: Placed, x: number, y: number) {
  const rowBytes = frame.image.width * 4
  for (let row = 0; row < frame.image.height; row++) {
    sheet.data.set(frame.image.data.subarray(row * rowBytes, (row + 1) * rowBytes), ((y + row) * sheet.width + x) * 4)
  }
}

type RasterFailure = (layer: LoopLayer, image: Rgba | null, points: ErrorPoint[], total: number, cut?: number) => void

function rasterLocation(layer: LoopLayer, image: Rgba | null, cells: ErrorPoint[], cellCount: number,
  cut: number | undefined, taus: number[], columns: number): SendLocation {
  const tau = cut !== undefined && layer.body.kind === 'frames'
    ? layer.body.cuts.slice(0, cut).reduce((sum, frame) => sum + frame.durationMs, 0) : 0
  const sheetIndex = cut === undefined ? -1 : taus.indexOf(tau)
  const width = image?.width
  const height = image?.height
  const sheetBounds = width && height && sheetIndex >= 0 && columns > 0
    ? { x: sheetIndex % columns * width, y: Math.floor(sheetIndex / columns) * height, w: width, h: height } : undefined
  return {
    target: { layerLabel: layer.name, ...(cut !== undefined && { cutLabel: `${cut + 1}번째 컷` }) },
    location: {
      spot: { layerId: layer.id, cells },
      ...(width && height && { picture: { bounds: { x: 0, y: 0, w: width, h: height }, cells, cellCount, sheetBounds } })
    },
    picturePng: image ? toPng(image) : undefined
  }
}

/**
 * Verify the pixels the artist supplied, including scroll areas hidden by a mask or not seen at time zero. With no
 * `allowed` palette (4-12) only that each picture reads at its size.
 */
function rasterProblems(layer: LoopLayer, sources: SampleSources, allowed: Set<number> | null, report?: RasterFailure): string[] {
  const { body } = layer
  if (body.kind === 'values') return []
  const problems: string[] = []
  function check(label: string, blob: LayerBlob, width: number, height: number, part?: 'pattern' | 'mask', cut?: number) {
    const image = sources.picture(blob)
    if (!image || image.width !== width || image.height !== height) {
      report?.(layer, image, [], 0, cut)
      problems.push(`${label} 그림을 읽을 수 없거나 크기가 ${width}×${height}px와 다릅니다.`)
      return
    }
    if (!allowed) return
    const outside = new Map<number, number>()
    let badAlpha = 0
    let total = 0
    const cells: ErrorPoint[] = []
    for (let i = 0; i < image.data.length; i += 4) {
      const alpha = image.data[i + 3]
      const wrongAlpha = alpha !== 255 && (alpha !== 0 || part === 'pattern')
      const rgb = rgbKey(image.data[i], image.data[i + 1], image.data[i + 2])
      const wrongColor = !!alpha && part !== 'mask' && !allowed.has(rgb)
      if (wrongAlpha) badAlpha++
      if (wrongColor) outside.set(rgb, (outside.get(rgb) ?? 0) + 1)
      if (report && (wrongAlpha || wrongColor)) {
        total++
        if (cells.length < 256) cells.push({ x: (i / 4) % width, y: Math.floor(i / 4 / width) })
      }
    }
    if (total) report?.(layer, image, cells, total, cut)
    if (badAlpha) problems.push(`${label} 그림에 허용되지 않는 진하기가 ${badAlpha}칸 있습니다.`)
    for (const [rgb, count] of outside) {
      problems.push(`${label}에 팔레트 밖 색 ${rgbHex(rgb >>> 16, (rgb >>> 8) & 255, rgb & 255)}가 ${count}칸 있습니다.`)
    }
  }

  const { width, height } = body
  if (body.kind === 'still') {
    if (body.image) check(layer.name, body.image, width, height, undefined, 0)
    else if (layer.base) problems.push(`${layer.name} 그림이 없습니다. 마무리를 다시 실행하고 확정해 주세요.`)
  } else if (body.kind === 'frames') {
    body.cuts.forEach(({ image }, i) => check(`${layer.name} ${i + 1}번째 컷`, image, width, height, undefined, i))
  } else {
    if (body.pattern) check(`${layer.name} 무늬`, body.pattern, body.patternWidth, body.patternHeight, 'pattern')
    if (body.mask) check(`${layer.name} 마스크`, body.mask, width, height, 'mask')
  }
  return problems
}

function edgeDifferences(layer: LoopLayer, sources: SampleSources): number | undefined {
  const { body } = layer
  if (body.kind !== 'scroll' || !body.pattern) return undefined
  const image = sources.picture(body.pattern)
  if (!image) return undefined
  const vertical = body.direction === 'up' || body.direction === 'down'
  const count = vertical ? image.width : image.height
  let different = 0
  for (let i = 0; i < count; i++) {
    const a = (vertical ? i : i * image.width) * 4
    const b = a + (vertical ? (image.height - 1) * image.width : image.width - 1) * 4
    if ([0, 1, 2].some((channel) => image.data[a + channel] !== image.data[b + channel])) different++
  }
  return different
}

/**
 * Snaps colours a re-fired value layer blended while baking to the nearest palette colour (m37-layers.md 6절), counting
 * the cells per layer; with `preview` the changed cells are marked magenta on a copy for 「바뀐 칸 보기」.
 */
function paletteSnapper(colors: string[], preview: boolean) {
  const palette = colors.map(hexRgb)
  const allowed = new Set(palette.map(([r, g, b]) => rgbKey(r, g, b)))
  const adjusted: LayeredSendPreview['adjusted'] = []
  const nearest = new Map<number, number>()
  function quantize(image: Rgba, name: string) {
    if (!palette.length) return
    const changed: number[] = []
    let count = 0
    for (let i = 0; i < image.data.length; i += 4) {
      if (!image.data[i + 3]) continue
      const [r, g, b] = [image.data[i], image.data[i + 1], image.data[i + 2]]
      const key = rgbKey(r, g, b)
      if (allowed.has(key)) continue
      let index = nearest.get(key)
      if (index === undefined) {
        index = nearestIndex(r, g, b, palette)
        nearest.set(key, index)
      }
      image.data.set(palette[index], i)
      count++
      if (preview) changed.push(i)
    }
    if (!count) return
    const marked = preview ? { ...image, data: image.data.slice() } : null
    if (marked) for (const i of changed) marked.data.set([255, 0, 255, 255], i)
    adjusted.push({ name, count, ...(marked && { picture: pngUrl(toPng(marked)) }) })
  }
  return { allowed, adjusted, quantize }
}

/** Input colours of the M33 layers a value layer fires (hidden ones left out), checked against the palette. */
function valueColorProblems(layer: LoopLayer, values: EffectLayer[], sources: SampleSources, colors: string[]): string[] {
  const allowedHex = new Set(colors.map((color) => color.toLowerCase()))
  const effect: EffectFile = { version: 2, id: layer.id, name: layer.name, description: '', layers: values }
  const palettes = sources.palettes ?? {}
  const direct = effectColors(effect)
  const stops = effect.layers.flatMap((value) => (value.colorRamp ?? []).flatMap(({ color }) => resolveEffectColor(color, palettes) ?? []))
  const problems: string[] = []
  for (const color of new Set([...direct, ...stops])) {
    if (!allowedHex.has(color.toLowerCase())) problems.push(`${layer.name}에 팔레트 밖 입력 색 ${color}가 있습니다.`)
  }
  for (const problem of effectPaletteProblems(effect, palettes)) problems.push(`${layer.name} · ${problem}`)
  return problems
}

export function bakeLayers(doc: LayeredDoc, sources: SampleSources, colors: string[], preview = false, locate = false) {
  let failure: SendLocation | undefined
  const { allowed, adjusted, quantize } = paletteSnapper(colors, preview)
  const issues = layeredProblems(doc)
  if (colors.length < 2 || colors.length > 256) issues.push('레이어 소품을 보내려면 팔레트에 2–256색이 있어야 합니다.')
  const manifest: LayersJson = { version: 1, canvas: doc.canvas, layers: [] }
  const files: { path: string; bytes: Buffer }[] = []
  const rows: LayeredSendPreview['rows'] = []
  const emptyLayers: LayeredSendPreview['emptyLayers'] = []
  const first: { layer: LoopLayer; placed: Placed }[] = []

  for (const layer of [...doc.layers].reverse()) {
    const { body } = layer
    if (isEmptyLayer(layer)) {
      emptyLayers.push({ name: layer.name, kind: body.kind })
      continue
    }
    const problems = rasterProblems(layer, sources, allowed, locate ? (owner, image, cells, total, cut) => {
      const { taus } = bakeCuts(owner)
      failure ??= rasterLocation(owner, image, cells, total, cut, taus, image ? sheetColumns(taus.length, image.width, image.height) : 0)
    } : undefined)
    if (body.kind === 'values') problems.push(...valueColorProblems(layer, body.layers.filter((value) => !value.hidden), sources, colors))
    if (problems.length) {
      issues.push(...problems)
      continue
    }

    try {
      const { taus, durations } = bakeCuts(layer)
      if (durations.some((duration) => duration < 20 || duration > 60000)) throw new Error('굽고 난 컷 시간은 20–60000ms여야 합니다. 레이어 속도를 조절해 주세요.')
      const valueFrames = body.kind === 'values' ? taus.map((tau) => drawLayerLocal(layer, tau, sources)) : null
      const box = boxOf(layer, valueFrames ?? [])
      if (!box) {
        emptyLayers.push({ name: layer.name, kind: body.kind })
        continue
      }
      const { x, y, width: cellWidth, height: cellHeight } = box
      const frameCount = taus.length
      const columns = sheetColumns(frameCount, cellWidth, cellHeight)
      if (!columns) throw new Error('레이어 시트의 가로 또는 세로가 1024px를 넘습니다.')
      if ([x, y].some((position) => position < -1024 || position > 2048)) throw new Error('구운 칸의 위치가 −1024~2048px 범위를 벗어납니다.')

      const entry: LayerSheetJson = {
        id: layer.id, name: layer.name, file: `layers/${layer.id}.png`, cellWidth, cellHeight, columns,
        frameCount, durations, x, y, blend: layer.blend, order: manifest.layers.length
      }
      const sheet = blankRgba(columns * cellWidth, Math.ceil(frameCount / columns) * cellHeight)
      taus.forEach((tau, i) => {
        const frame = valueFrames ? valueFrames[i] : drawLayerLocal(layer, tau, sources)
        if (frame) pasteFrame(sheet, frame, i % columns * cellWidth + frame.x - x, Math.floor(i / columns) * cellHeight + frame.y - y)
      })
      if (body.kind === 'values') quantize(sheet, layer.name)
      const firstFrame = drawLayerAt(layer, 0, sources)
      if (firstFrame) first.push({ layer, placed: firstFrame })
      manifest.layers.push(entry)
      files.push({ path: entry.file, bytes: toPng(sheet) })
      rows.push({
        id: layer.id, name: layer.name, kind: body.kind, frameCount, blend: layer.blend, hidden: !!layer.hidden,
        outside: Math.max(-x, -y, x + cellWidth - doc.canvas.width, y + cellHeight - doc.canvas.height, 0),
        edgeDifferences: edgeDifferences(layer, sources)
      })
    } catch (error) {
      issues.push(`${layer.name} · ${errorText(error)}`)
    }
  }

  if (!manifest.layers.length && !issues.length) issues.push('보낼 레이어가 없습니다. 레이어에 그림이나 값을 넣어 주세요.')
  const composite = composePlaced(doc, first, 'canvas').image
  quantize(composite, '합친 첫 컷')
  return { failure, picture: toPng(composite), manifest, files, rows, adjusted, emptyLayers, issues, colors }
}

async function layerPictures(asset: AssetHandle, layered: LayeredDoc) {
  const images = new Map<string, Rgba | null>()
  for (const blob of layerBlobs(layered)) {
    if (images.has(blob.hash)) continue
    try {
      const image = decodePng(await asset.blobs.get(blob))
      images.set(blob.hash, { ...image, data: new Uint8ClampedArray(image.data) })
    } catch {
      images.set(blob.hash, null)
    }
  }
  return images
}

export async function bakeLayeredProp(asset: AssetHandle, doc: PixelDocument, gameId?: string | null, preview = false, locate = false) {
  if (!doc.layered) throw new Error('확정 판에 레이어 문서가 없습니다.')
  const profile = await effectCheckProfile(asset, gameId)
  const colors = profile?.colors ?? doc.palette
  const images = await layerPictures(asset, doc.layered)
  return bakeLayers(doc.layered, {
    picture: (blob) => images.get(blob.hash) ?? null, base: null, palettes: { game: colors }
  }, colors, preview, locate)
}

// ── M38 레이어 이펙트 (m38-effect-layers.md 4절, 5-2) ──────────────────────

/** game-workbench `readSheet` and its re-bake: cell side, cut count, the one-row source and the 4096 grid it bakes into. */
const EFFECT_CELL_EDGE = 1024
const EFFECT_ROW_LIMIT = 16384
const GAME_GRID_LIMIT = 4096
const GAME_LAYER_ID = /^[a-z][a-z0-9-]{0,47}$/
const EFFECT_SHEET_FILE = /^layers\/([a-z][a-z0-9-]{0,31})\.png$/

/** The grid game-workbench re-bakes a one-row sheet into (4-2): columns, rows and its size. */
export function gameGrid({ frameWidth, frameHeight, frameCount }: { frameWidth: number; frameHeight: number; frameCount: number }) {
  const columns = Math.max(1, Math.floor(GAME_GRID_LIMIT / frameWidth))
  const rows = Math.ceil(frameCount / columns)
  return { columns, rows, width: Math.min(columns, frameCount) * frameWidth, height: rows * frameHeight }
}

/** 4-2 크기 한도: null when game-workbench takes and bakes the sheet. */
export function effectSheetLimitProblem(name: string, sheet: { frameWidth: number; frameHeight: number; frameCount: number }): string | null {
  const { frameWidth, frameHeight, frameCount } = sheet
  const fits = frameWidth >= 1 && frameHeight >= 1 && frameWidth <= EFFECT_CELL_EDGE && frameHeight <= EFFECT_CELL_EDGE &&
    frameCount >= 1 && frameCount <= 64 && frameWidth * frameCount <= EFFECT_ROW_LIMIT && gameGrid(sheet).height <= GAME_GRID_LIMIT
  return fits ? null
    : `${name} 레이어의 컷 수나 크기를 줄여 주세요. 칸 ${frameWidth}×${frameHeight}px, ${frameCount}컷은 게임이 굽는 ${GAME_GRID_LIMIT}×${GAME_GRID_LIMIT}px나 칸 한 변 ${EFFECT_CELL_EDGE}px, 컷 1–64를 넘습니다.`
}

/**
 * 4-3: `<layer id>-<inner id>`, characters outside `[a-z0-9-]` made `-`, cut to 32 and given `-2`, `-3`… while it
 * clashes with an id already taken. The layer id starts with a lowercase letter, so the result does too.
 */
export function valueLayerId(layerId: string, innerId: string, taken: Set<string>): string {
  const raw = `${layerId}-${innerId}`.replace(/[^a-z0-9-]/g, '-')
  let id = raw.slice(0, 32)
  for (let k = 2; taken.has(id); k++) id = `${raw.slice(0, 32 - `-${k}`.length)}-${k}`
  taken.add(id)
  return id
}

/** The cuts of an effect sheet layer (4-1): a `once` frames layer plays its cuts in drawn order, without the start offset. */
function effectCuts(layer: LoopLayer): { taus: number[]; durations: number[] } {
  const { body } = layer
  if (body.kind !== 'frames' || layer.play?.lasts !== 'once') return bakeCuts(layer)
  let at = 0
  const taus = body.cuts.map((cut) => {
    const start = at
    at += cut.durationMs
    return start
  })
  return { taus, durations: body.cuts.map((cut) => Math.max(20, Math.round(cut.durationMs / layer.speed))) }
}

const lastsText = (lasts: EffectLasts) => lasts === 'once' ? '한 번' : lasts === 'cast' ? '시전 동안' : `${lasts.ms}ms`

/** One sent layer; `order` is filled in by `orderPieces` once every layer is known. */
type EffectPiece =
  | { kind: 'sheet'; layer: LoopLayer; json: EffectSheetLayerJson }
  /** `drawOrder`: the inner layer's own M33 order, which decides how the inner layers stack. */
  | { kind: 'values'; layer: LoopLayer; inner: { json: EffectValueLayerJson; drawOrder: number }[] }

/**
 * 4-4 `order`: list order kept. Behind layers count up from the bottom of the list (−n … −1), front layers from just
 * above the character line (1 … m); never 0. A value layer's inner layers take consecutive numbers in their draw order.
 */
function orderPieces(pieces: EffectPiece[]): LayeredEffectJson['layers'] {
  const numbers = new Map<EffectPiece, number[]>()
  const assign = (list: EffectPiece[], start: number) => {
    let next = start
    for (const piece of [...list].reverse()) {
      if (piece.kind === 'sheet') {
        numbers.set(piece, [next++])
        continue
      }
      const own: number[] = []
      const ranks = piece.inner.map(({ drawOrder }, i) => ({ drawOrder, i })).sort((a, b) => a.drawOrder - b.drawOrder || a.i - b.i)
      for (const { i } of ranks) own[i] = next++
      numbers.set(piece, own)
    }
  }
  const behind = pieces.filter((piece) => piece.layer.play?.behind)
  assign(behind, -behind.reduce((sum, piece) => sum + (piece.kind === 'sheet' ? 1 : piece.inner.length), 0))
  assign(pieces.filter((piece) => !piece.layer.play?.behind), 1)
  return pieces.flatMap((piece): LayeredEffectJson['layers'] => {
    const own = numbers.get(piece) ?? []
    return piece.kind === 'sheet' ? [{ ...piece.json, order: own[0] }] : piece.inner.map(({ json }, i) => ({ ...json, order: own[i] }))
  })
}

/**
 * 4-4 보내기 전 검사: the finished `effect.json` read with game-workbench's rules (layer ids, ids used twice, sheet
 * fields and PNG sizes, the size limit), since one wrong layer makes the game refuse the whole effect.
 * `sizes` holds each `layers/*.png` as written.
 */
export function layeredEffectProblems(effect: LayeredEffectJson, sizes: ReadonlyMap<string, { width: number; height: number }>): string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  if (!effect.layers.length) problems.push('보낼 레이어가 없습니다.')
  for (const layer of effect.layers) {
    if (!GAME_LAYER_ID.test(layer.id)) problems.push(`층 이름표(id) ${layer.id}가 게임 규칙(영문 소문자로 시작, 48자까지)에 맞지 않습니다.`)
    if (seen.has(layer.id)) problems.push(`층 이름표(id) ${layer.id}가 두 번 쓰였습니다.`)
    seen.add(layer.id)
    if (!Number.isInteger(layer.order) || layer.order === 0) problems.push(`${layer.id} 층의 앞뒤 순서가 0이거나 정수가 아닙니다.`)
    if (layer.blend !== undefined && layer.blend !== 'add') problems.push(`${layer.id} 층의 섞기는 더하기만 쓸 수 있습니다.`)
    if (layer.style !== 'sheet') {
      if ('lasts' in layer) problems.push(`${layer.id} 값 층에는 트는 시간(lasts)을 쓸 수 없습니다.`)
      continue
    }
    const { sheet } = layer
    if (EFFECT_SHEET_FILE.exec(sheet.file)?.[1] !== layer.id) problems.push(`${layer.id} 층의 시트 파일은 layers/${layer.id}.png여야 합니다.`)
    const limit = effectSheetLimitProblem(layer.id, sheet)
    if (limit) problems.push(limit)
    if (sheet.durations.length !== sheet.frameCount || sheet.durations.some((ms) => !Number.isInteger(ms) || ms < 20 || ms > 60000)) {
      problems.push(`${layer.id} 층의 컷 시간은 컷마다 20–60000ms여야 합니다.`)
    }
    if ([sheet.anchor.x, sheet.anchor.y].some((value) => !Number.isInteger(value) || value < -1024 || value > 2048)) {
      problems.push(`${layer.id} 층의 기준점이 −1024–2048px 밖입니다.`)
    }
    if (sheet.loop !== (layer.lasts !== 'once')) problems.push(`${layer.id} 층의 반복이 트는 시간과 맞지 않습니다.`)
    const size = sizes.get(sheet.file)
    if (!size) problems.push(`${sheet.file} 그림이 묶음에 없습니다.`)
    else if (size.width !== sheet.frameWidth * sheet.frameCount || size.height !== sheet.frameHeight) {
      problems.push(`${sheet.file} 그림 크기 ${size.width}×${size.height}px가 가로 한 줄 ${sheet.frameWidth * sheet.frameCount}×${sheet.frameHeight}px와 다릅니다.`)
    }
  }
  return problems
}

/**
 * A layered effect can go to a game other than the one it was made with (보내기 창의 검사 기준 게임), so its value-layer
 * input colours are moved to the nearest colour of the palette it goes to, as M37 6절 does for a new template. Says
 * which colours moved, per layer, for the send check.
 */
function snapValueColors(doc: LayeredDoc, colors: readonly string[]): { doc: LayeredDoc; recolored: string[] } {
  const palette = colors.map((color) => color.toLowerCase())
  if (palette.length < 2 || palette.length > 256) return { doc, recolored: [] }
  const recolored: string[] = []
  for (const layer of doc.layers) {
    if (layer.body.kind !== 'values') continue
    const moved = new Map<string, string>()
    const walk = (value: unknown): void => {
      if (isHex(value)) {
        const near = nearestPaletteColor(value, palette)
        if (near !== value) moved.set(value, near)
      } else if (Array.isArray(value)) value.forEach(walk)
      else if (typeof value === 'object' && value !== null) Object.values(value).forEach(walk)
    }
    walk(layer.body.layers.filter((value) => !value.hidden))
    if (moved.size) recolored.push(`${layer.name}: ${[...moved].map(([from, to]) => `${from} → ${to}`).join(', ')}`)
  }
  return { doc: recolored.length ? snapLayeredColors(doc, palette) : doc, recolored }
}

export interface LayeredEffectSheetRow {
  id: string
  name: string
  frameCount: number
  frameWidth: number
  frameHeight: number
  lasts: EffectLasts
  /** One loop as the game plays it (sum of the cut times). */
  loopMs: number
}

/**
 * M38 4절: a layered effect document baked for one game's palette. Every layer but a `once` value layer becomes a
 * one-row sheet `layers/<id>.png`; `once` value layers go as value layers for game-workbench to bake. No merged
 * first cut (4-5). `effect` has no sheet layer when only value layers were sent (5-1 갈래 `values`).
 */
/**
 * M45: the value layers' 게임 팔레트 slots as real colours from `colors`, for a check game without a palette (game-workbench
 * would drop a layer whose slot it cannot fill). Slots `colors` lacks stay, and the colour check blocks them.
 */
function resolveGameSlots(doc: LayeredDoc, colors: readonly string[]): { doc: LayeredDoc; resolved: string[] } {
  const resolved = new Map<number, string>()
  const layers = doc.layers.map((layer) => {
    if (layer.body.kind !== 'values') return layer
    const values = layer.body.layers.map((value) => value.hidden || !value.colorRamp ? value : {
      ...value, colorRamp: value.colorRamp.map((stop) => {
        if (typeof stop.color === 'string' || stop.color.palette !== 'game') return stop
        const hex = resolveEffectColor(stop.color, { game: colors })?.toLowerCase()
        if (!hex) return stop
        resolved.set(stop.color.index, hex)
        return { ...stop, color: hex }
      })
    })
    return { ...layer, body: { ...layer.body, layers: values } }
  })
  if (!resolved.size) return { doc, resolved: [] }
  return { doc: { ...doc, layers }, resolved: [...resolved].sort(([a], [b]) => a - b).map(([index, hex]) => `${index + 1}번 → ${hex}`) }
}

export function bakeLayeredEffect(made: LayeredDoc, sources: SampleSources, colors: string[], meta: { id: string; name: string }, preview = false,
  options: { resolveGame?: boolean; locate?: boolean } = {}) {
  let failure: SendLocation | undefined
  const { allowed, adjusted, quantize } = paletteSnapper(colors, preview)
  const { doc: own, resolved } = options.resolveGame ? resolveGameSlots(made, colors) : { doc: made, resolved: [] }
  const { doc, recolored } = snapValueColors(own, colors)
  const issues = layeredProblems(doc, { kind: 'effect' })
  // 4-12: without a palette the pictures and value colours go as drawn (as M45 does for value effects); only a value
  // layer coloured by a 게임 팔레트 slot has nothing to read its colour from.
  const paletteless = !colors.length
  if (paletteless) {
    const slotted = doc.layers.filter((layer) => layer.play && layer.body.kind === 'values' && layer.body.layers.some((value) => !value.hidden
      && value.colorRamp?.some((stop) => typeof stop.color !== 'string' && stop.color.palette === 'game'))).map((layer) => layer.name)
    if (slotted.length) issues.push(`팔레트가 없는 게임이라 게임 팔레트 칸으로 색을 정한 값 레이어(${slotted.join(', ')})의 색을 정할 수 없습니다. 그 층의 색을 직접 고르거나 「검사 기준 게임」에서 팔레트가 있는 게임을 고르세요.`)
  } else if (colors.length < 2 || colors.length > 256) issues.push('레이어 이펙트를 보내려면 팔레트에 2–256색이 있어야 합니다.')
  const anchor = doc.anchor ?? { x: Math.floor(doc.canvas.width / 2), y: Math.floor(doc.canvas.height / 2) }
  const files: { path: string; bytes: Buffer }[] = []
  const sizes = new Map<string, { width: number; height: number }>()
  const sheets: LayeredEffectSheetRow[] = []
  const valueLayers: string[] = []
  const emptyLayers: string[] = []
  const pieces: EffectPiece[] = []
  const taken = new Set(doc.layers.map((layer) => layer.id))

  for (const layer of doc.layers) {
    const { body, play, scale = 1 } = layer
    if (!play) continue
    if (isEmptyLayer(layer)) {
      emptyLayers.push(layer.name)
      continue
    }
    const blend = layer.blend === 'add' ? { blend: 'add' as const } : {}
    if (body.kind === 'values' && sentAsValues(layer)) {
      const shown = body.layers.filter((value) => !value.hidden)
      if (!shown.length) {
        emptyLayers.push(layer.name)
        continue
      }
      const problems = paletteless ? [] : valueColorProblems(layer, shown, sources, colors)
      if (problems.length) {
        issues.push(...problems)
        continue
      }
      pieces.push({
        kind: 'values', layer, inner: shown.map(({ hidden: _hidden, ...value }) => ({
          drawOrder: value.order,
          json: {
            ...scaleValueLayer(value, scale), id: valueLayerId(layer.id, value.id, taken), trigger: 'inherit', follow: play.follow, order: 0,
            delayMs: value.delayMs + play.delayMs, offsetX: value.offsetX * scale + layer.x - anchor.x, offsetY: value.offsetY * scale + layer.y - anchor.y,
            ...blend
          }
        }))
      })
      valueLayers.push(layer.name)
      continue
    }

    const problems = rasterProblems(layer, sources, paletteless ? null : allowed, options.locate ? (owner, image, cells, total, cut) => {
      const { taus } = effectCuts(owner)
      failure ??= rasterLocation(owner, image, cells, total, cut, taus, taus.length)
    } : undefined)
    if (body.kind === 'values' && !paletteless) problems.push(...valueColorProblems(layer, body.layers.filter((value) => !value.hidden), sources, colors))
    if (problems.length) {
      issues.push(...problems)
      continue
    }
    try {
      const { taus, durations } = effectCuts(layer)
      if (durations.some((duration) => duration < 20 || duration > 60000)) throw new Error('굽고 난 컷 시간은 20–60000ms여야 합니다. 레이어 속도를 조절해 주세요.')
      const scaledLayer = body.kind === 'values' && scale !== 1
        ? { ...layer, body: { ...body, layers: body.layers.map((value) => scaleValueLayer(value, scale)) } }
        : layer
      const valueFrames = body.kind === 'values' ? taus.map((tau) => drawLayerLocal(scaledLayer, tau, sources)) : null
      const box = boxOf(layer, valueFrames ?? [])
      if (!box) {
        emptyLayers.push(layer.name)
        continue
      }
      const { x, y, width: frameWidth, height: frameHeight } = box
      const frameCount = taus.length
      const sheetScale = body.kind === 'values' ? 1 : scale
      const limit = effectSheetLimitProblem(layer.name, { frameWidth, frameHeight, frameCount })
      const scaledGrid = gameGrid({ frameWidth: Math.round(frameWidth * sheetScale), frameHeight: Math.round(frameHeight * sheetScale), frameCount })
      if (sheetScale !== 1 && scaledGrid.height > GAME_GRID_LIMIT) throw new Error('배율을 적용한 시트가 4096×4096px보다 큽니다.')
      if (limit) {
        issues.push(limit)
        continue
      }
      const sheet = blankRgba(frameWidth * frameCount, frameHeight)
      taus.forEach((tau, i) => {
        const frame = valueFrames ? valueFrames[i] : drawLayerLocal(layer, tau, sources)
        if (frame) pasteFrame(sheet, frame, i * frameWidth + frame.x - x, frame.y - y)
      })
      if (body.kind === 'values') quantize(sheet, layer.name)
      const file = `layers/${layer.id}.png` as const
      files.push({ path: file, bytes: toPng(sheet) })
      sizes.set(file, { width: sheet.width, height: sheet.height })
      // Legacy 100% sheets keep their existing game-anchor layout.
      const pivot = sheetScale === 1 ? anchor : layer
      pieces.push({
        kind: 'sheet', layer, json: {
          style: 'sheet', id: layer.id,
          sheet: { file, frameWidth, frameHeight, frameCount, durations, loop: play.lasts !== 'once', anchor: { x: pivot.x - x, y: pivot.y - y } },
          trigger: 'inherit', delayMs: play.delayMs, follow: play.follow, order: 0,
          offsetX: pivot.x - anchor.x, offsetY: pivot.y - anchor.y, scale: sheetScale, lasts: play.lasts, ...blend
        }
      })
      sheets.push({ id: layer.id, name: layer.name, frameCount, frameWidth, frameHeight, lasts: play.lasts, loopMs: durations.reduce((sum, ms) => sum + ms, 0) })
    } catch (error) {
      issues.push(`${layer.name} · ${errorText(error)}`)
    }
  }

  if (!pieces.length && !issues.length) issues.push('보낼 레이어가 없습니다. 레이어에 그림이나 값을 넣어 주세요.')
  const effect: LayeredEffectJson = { version: 2, id: meta.id, name: meta.name, description: '', layers: orderPieces(pieces) }
  if (!issues.length) issues.push(...layeredEffectProblems(effect, sizes))
  // 4-12: without a palette the bundle's production palette is the colours really drawn, which game-workbench needs as
  // 2–256 colours: checked here so the send check stops it, not the send.
  const palette = paletteless ? drawnPalette(files, effect) : colors
  if (paletteless && !issues.length && (palette.length < 2 || palette.length > 256)) {
    issues.push(`팔레트 없이 그린 색이 ${palette.length}가지라 게임이 이 묶음을 받지 않습니다. ${palette.length < 2 ? '그림이나 값을 넣어' : '색을 256가지 아래로 줄여'} 다시 확정하거나 「검사 기준 게임」에서 팔레트가 있는 게임을 고르세요.`)
  }
  const notes = sheets.flatMap(({ name, lasts, loopMs }) => {
    if (lasts === 'once' || lasts === 'cast') return []
    const shown = lastsLife(lasts, loopMs, 0)
    return shown === lasts.ms ? [] : [`${name}: 정한 시간 ${lastsText(lasts)} → 실제 ${shown}ms 보임 (한 바퀴 ${loopMs}ms)`]
  })
  return { failure, effect, files, sheets, valueLayers, adjusted, recolored, resolved, emptyLayers, issues, notes, colors, palette }
}

export type LayeredEffectBake = ReturnType<typeof bakeLayeredEffect>

/**
 * Every opaque colour of the baked PNGs and every `#rrggbb` the effect's value layers name, lower case, sorted. A
 * palette needs 2 colours: a one-colour effect (the 마법진 template's light) gets an unused black or white beside it.
 */
function drawnPalette(files: { path: string; bytes: Buffer }[], effect: object): string[] {
  const seen = new Set<string>()
  const hex = (n: number) => n.toString(16).padStart(2, '0')
  for (const { path, bytes } of files) {
    if (!path.endsWith('.png')) continue
    const { data } = decodePng(bytes)
    for (let i = 0; i < data.length; i += 4) if (data[i + 3]) seen.add(`#${hex(data[i])}${hex(data[i + 1])}${hex(data[i + 2])}`)
  }
  const walk = (value: unknown): void => {
    if (typeof value === 'string') { if (/^#[0-9a-f]{6}$/i.test(value)) seen.add(value.toLowerCase()) }
    else if (Array.isArray(value)) value.forEach(walk)
    else if (value && typeof value === 'object') Object.values(value).forEach(walk)
  }
  walk(effect)
  const drawn = [...seen].sort()
  return drawn.length === 1 ? [...drawn, drawn[0] === '#000000' ? '#ffffff' : '#000000'].sort() : drawn
}

/** The layered effect of a confirmed 04-layers version, baked with the target game's palette (4-5, like M37 props). */
export async function bakeLayeredEffectAsset(asset: AssetHandle, doc: PixelDocument, gameId?: string | null, preview = false, locate = false) {
  if (!doc.layered) throw new Error('확정 판에 레이어 문서가 없습니다.')
  const profile = await effectCheckProfile(asset, gameId)
  const colors = profile?.colors ?? doc.palette
  const images = await layerPictures(asset, doc.layered)
  return bakeLayeredEffect(doc.layered, {
    picture: (blob) => images.get(blob.hash) ?? null, base: null, palettes: { game: colors }
  }, colors, { id: `effect-${asset.meta.assetId}`, name: asset.meta.name }, preview, { resolveGame: profile !== null && !profile.colors, locate })
}

/**
 * M52-6: a layered effect's still for the library list: every shown layer at the moment that paints the most (16 times
 * over its longest loop), canvas size. Null when nothing paints. The pixel layers of 04-layers are empty for an effect.
 */
export async function layeredEffectStill(asset: AssetHandle, layered: LayeredDoc, colors: string[]): Promise<Buffer | null> {
  const images = await layerPictures(asset, layered)
  const sources: SampleSources = { picture: (blob) => images.get(blob.hash) ?? null, base: null, palettes: { game: colors } }
  const loop = Math.max(1, ...layered.layers.filter((layer) => !layer.hidden).map((layer) => baseLoopMs(layer.body)))
  let best: { image: Rgba; cover: number } | null = null
  for (let i = 0; i < 16; i++) {
    const { image } = composeAt(layered, ((i + 0.5) / 16) * loop, sources)
    let cover = 0
    for (let a = 3; a < image.data.length; a += 4) cover += image.data[a]
    if (cover > (best?.cover ?? 0)) best = { image, cover }
  }
  return best ? toPng(best.image) : null
}
