import { execFile } from 'node:child_process'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { effectAnchor } from '../../../shared/kinds'
import type { AssetViewpoint } from '../../../shared/mannequin'
import { paintCutRect, paintCuts, type PaintCuts, type PaintDocument, type PaintLayout, type PaintPoint, type PaintRect, type PaintScriptInput, type PaintSettings, type PaintSize } from '../../../shared/paint'
import { asArray, asInt, asRecord } from '../../../shared/json'
import type { MethodStageScriptContext } from '../../method'
import { blankImage, encodePng, type Rgba } from '../../png'
import { compositePaint } from './composite'
import { PAINT_MAX_CANVAS, PAINT_TILE_SIZE, parsePaintLayout, parseRect } from './document'
import { blit, tileCrop } from './runPixels'
import { paintFitSize, paintSheetSize, readPaintSettings } from './settings'
import { decodePaintPng, paintTilesFromImage, readPaintTile, storePaintTile } from './tiles'
import { pythonToolsError } from '../../pythonTools'

const execute = promisify(execFile)

type Background = { kind: 'remove-background'; mode: 'auto' | 'keep'; erase: PaintPoint[]; keep: PaintPoint[] }
type Fit = { kind: 'fit'; destination?: PaintRect; layout?: PaintLayout | null }

export function preparePaintScript(stageId: string, value: unknown): Background | Fit {
  const raw = asRecord(value ?? {}, '2D 그림 실행 설정')
  if (stageId === '03-remove-background') {
    const mode = raw.mode ?? 'auto'
    if (mode !== 'auto' && mode !== 'keep') throw new Error('배경을 지우거나 유지할지 골라 주세요.')
    const points = (value: unknown) => asArray(value ?? [], '배경 표시').map((entry) => {
      const point = asRecord(entry, '배경 표시')
      return { x: asInt(point.x, '배경 표시 x', 0), y: asInt(point.y, '배경 표시 y', 0) }
    })
    return { kind: 'remove-background', mode, erase: points(raw.erase), keep: points(raw.keep) }
  }
  if (stageId !== '04-fit') throw new Error('그림 스크립트를 실행할 단계가 아닙니다.')
  return {
    kind: 'fit',
    ...(raw.destination === undefined ? {} : { destination: parseRect(raw.destination, '그림 배치') }),
    ...(raw.layout === undefined ? {} : { layout: parsePaintLayout(raw.layout) })
  }
}

async function writeMask(dir: string, name: 'erase' | 'keep', points: PaintPoint[], canvas: PaintSize) {
  if (!points.length) return {}
  const image = blankImage(canvas.width, canvas.height)
  for (const { x, y } of points) {
    if (x >= canvas.width || y >= canvas.height) throw new Error('배경 표시가 입력 그림 밖에 있습니다.')
    image.data[(y * canvas.width + x) * 4 + 3] = 255
  }
  const file = `in/${name}.png` as const
  await writeFile(join(dir, file), encodePng(image))
  return { [name]: file }
}

async function python(ctx: MethodStageScriptContext, input: PaintScriptInput) {
  const dir = ctx.directory
  await writeFile(join(dir, 'input.json'), JSON.stringify(input))
  try {
    await execute(ctx.pythonPath ?? 'python3', ['-B', resolve(ctx.resourceRoot, 'python/paint.py')], { cwd: dir, signal: ctx.signal })
  } catch (error) {
    ctx.signal.throwIfAborted()
    const stderr = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : ''
    throw pythonToolsError(error) ?? new Error(`그림 스크립트를 실행하지 못했습니다. ${stderr || String(error)}`)
  }
  ctx.signal.throwIfAborted()
  if (!(await lstat(join(dir, 'out'))).isDirectory()) throw new Error('그림 결과 폴더를 읽을 수 없습니다.')
  return asRecord(JSON.parse((await output(dir, 'out/result.json')).toString()), '그림 결과')
}

async function output(dir: string, file: string): Promise<Buffer> {
  const path = join(dir, file)
  if (!(await lstat(path)).isFile()) throw new Error(`그림 결과 파일을 읽을 수 없습니다: ${file}`)
  return readFile(path)
}

async function background(doc: PaintDocument, task: Background, ctx: MethodStageScriptContext): Promise<PaintDocument> {
  const { directory: dir, blobs } = ctx
  const composite = 'in/composite.png'
  await writeFile(join(dir, composite), encodePng(await compositePaint(doc, blobs)))
  const masks = task.mode === 'auto' ? { ...await writeMask(dir, 'erase', task.erase, doc.canvas), ...await writeMask(dir, 'keep', task.keep, doc.canvas) } : {}
  const result = await python(ctx, { kind: task.kind, composite, mode: task.mode, ...masks })
  if (result.kind !== task.kind || result.erase !== 'out/erase.png') throw new Error('배경 지우기 결과 경로가 다릅니다.')
  const mask = decodePaintPng(await output(dir, result.erase), doc.canvas).data
  const matte = result.matte === null ? null : asArray(result.matte, '배경 색').map((v) => asInt(v, '배경 색', 0))
  if (matte && (matte.length !== 3 || matte.some((v) => v > 255))) throw new Error('배경 색을 읽을 수 없습니다.')
  const layers = []
  for (const layer of doc.layers) {
    const tiles = []
    for (const tile of layer.tiles) {
      ctx.signal.throwIfAborted()
      const image = await readPaintTile(blobs, doc.canvas, tile)
      const left = tile.x * PAINT_TILE_SIZE
      const top = tile.y * PAINT_TILE_SIZE
      let changed = false
      for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) {
          const erase = mask[((top + y) * doc.canvas.width + left + x) * 4 + 3]
          const offset = (y * image.width + x) * 4
          if (!erase || !image.data[offset + 3]) continue
          changed = true
          const keep = 255 - erase
          image.data[offset + 3] = Math.round(image.data[offset + 3] * keep / 255)
          if (keep && matte && image.data[offset + 3]) {
            for (let c = 0; c < 3; c++) {
              image.data[offset + c] = Math.min(255, Math.max(0, Math.round((image.data[offset + c] * 255 - matte[c] * erase) / keep)))
            }
          }
        }
      }
      const png = changed ? await storePaintTile(blobs, doc.canvas, tile, image) : tile.png
      if (png) tiles.push({ x: tile.x, y: tile.y, png })
    }
    layers.push({ ...layer, tiles })
  }
  return { ...doc, layers, layout: null, selection: null, redrawMask: null }
}

function bounds() {
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  return {
    add(x: number, y: number) {
      x1 = Math.min(x, x1)
      y1 = Math.min(y, y1)
      x2 = Math.max(x, x2)
      y2 = Math.max(y, y2)
    },
    rect(): PaintRect | null {
      return x1 === Infinity ? null : { x: x1, y: y1, width: x2 - x1 + 1, height: y2 - y1 + 1 }
    }
  }
}

function visitAlpha(image: Rgba, visit: (x: number, y: number) => void) {
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.data[(y * image.width + x) * 4 + 3]) visit(x, y)
    }
  }
}

/** Where the picture is, over all layers. In a multi-cut effect: inside one cut, over all cuts, so the cuts keep their places beside each other. */
async function sourceBounds(doc: PaintDocument, ctx: Pick<MethodStageScriptContext, 'blobs'>, cuts: PaintCuts | null): Promise<PaintRect> {
  const area = bounds()
  for (const layer of doc.layers) {
    if (cuts) {
      for (let i = 0; i < cuts.count; i++) visitAlpha(await tileCrop(ctx.blobs, doc, layer.tiles, paintCutRect(doc.canvas, cuts, i)), area.add)
      continue
    }
    for (const tile of layer.tiles) {
      const image = await readPaintTile(ctx.blobs, doc.canvas, tile)
      visitAlpha(image, (x, y) => area.add(x + tile.x * PAINT_TILE_SIZE, y + tile.y * PAINT_TILE_SIZE))
    }
  }
  return area.rect() ?? { x: 0, y: 0, width: 1, height: 1 }
}

export function defaultPaintLayout(settings: PaintSettings, canvas: PaintSize, view?: AssetViewpoint): PaintLayout | null {
  const { width, height } = canvas
  const x = Math.floor(width / 2)
  const y = Math.floor(height / 2)
  if (settings.kind === 'prop') {
    const top = settings.prop.heightAllowance * settings.prop.tileSize
    return {
      kind: 'prop', anchor: [x, height], collision: { x: 0, y: top, width, height: height - top },
      lightAt: settings.prop.light ? [x, y] : null
    }
  }
  return settings.kind === 'effect' ? { kind: 'effect', anchor: effectAnchor(width, height, settings.effect.placement, view) } : null
}

function defaultDestination(source: PaintRect, canvas: PaintSize, bottom: boolean): PaintRect {
  const scale = Math.min(canvas.width / source.width, canvas.height / source.height)
  const width = Math.max(1, Math.round(source.width * scale))
  const height = Math.max(1, Math.round(source.height * scale))
  return { x: Math.floor((canvas.width - width) / 2), y: bottom ? canvas.height - height : Math.floor((canvas.height - height) / 2), width, height }
}

export async function paintFitDefaults(doc: PaintDocument, ctx: { blobs: MethodStageScriptContext['blobs']; stage: MethodStageScriptContext['stage'] }) {
  const settings = await readPaintSettings(ctx.stage.asset)
  const canvas = paintFitSize(settings)
  const cuts = paintCuts(settings)
  const source = await sourceBounds(doc, ctx, cuts)
  const layout = defaultPaintLayout(settings, canvas, ctx.stage.asset.meta.viewpoint)
  const bottom = settings.kind === 'prop' || (layout?.kind === 'effect' && layout.anchor.y === canvas.height)
  return {
    canvas, source, destination: defaultDestination(source, canvas, bottom), layout,
    ...(cuts && settings.kind === 'effect' ? { cuts: { ...cuts, durationMs: settings.effect.durationMs, loop: settings.effect.loop } } : {})
  }
}

async function fit(doc: PaintDocument, task: Fit, ctx: MethodStageScriptContext): Promise<PaintDocument> {
  const { directory: dir, blobs } = ctx
  const defaults = await paintFitDefaults(doc, ctx)
  const { canvas, source, cuts } = defaults
  const sheet = paintSheetSize(await readPaintSettings(ctx.stage.asset))
  // One picture is one cut over the whole canvas.
  const places = cuts ? Array.from({ length: cuts.count }, (_, i) => ({ from: paintCutRect(doc.canvas, cuts, i), to: paintCutRect(sheet, cuts, i) }))
    : [{ from: { x: 0, y: 0 }, to: { x: 0, y: 0 } }]
  const destination = task.destination ?? defaults.destination
  const { x, y, width, height } = destination
  const ratioError = Math.abs(width * source.height - height * source.width)
  if (ratioError > Math.max(source.width, source.height) || Math.max(Math.abs(x), Math.abs(y), width, height) > PAINT_MAX_CANVAS) {
    throw new Error('원본 비율을 유지한 4096px 이내의 배치를 넣어 주세요.')
  }
  const inputs = []
  for (const layer of doc.layers) {
    for (const { from } of places) {
      ctx.signal.throwIfAborted()
      const crop = await tileCrop(blobs, doc, layer.tiles, { ...source, x: from.x + source.x, y: from.y + source.y })
      const file: string = `in/layer-${inputs.length}.png`
      await writeFile(join(dir, file), encodePng(crop))
      inputs.push({ id: layer.id, file })
    }
  }
  const result = await python(ctx, { kind: 'fit', layers: inputs, canvas, sourceBounds: source, destination })
  const files = asArray(result.layers, '크기 맞춤 레이어')
  if (result.kind !== 'fit' || files.length !== inputs.length) throw new Error('크기 맞춤 레이어 수가 다릅니다.')
  const outside = x < 0 || y < 0 || x + width > canvas.width || y + height > canvas.height
  const lost = places.map(() => [bounds(), bounds(), bounds(), bounds()])
  const layers = []
  for (const [layerIndex, layer] of doc.layers.entries()) {
    const fitted = blankImage(sheet.width, sheet.height)
    for (const [cut, { to }] of places.entries()) {
      ctx.signal.throwIfAborted()
      const index = layerIndex * places.length + cut
      const file = asRecord(files[index], '크기 맞춤 레이어')
      const path = `out/layer-${index}.png`
      if (file.id !== layer.id || file.file !== path) throw new Error('크기 맞춤 레이어 ID나 결과 경로가 다릅니다.')
      blit(decodePaintPng(await output(dir, path), canvas), fitted, to)
      if (!outside) continue
      const [left, right, top, bottom] = lost[cut]
      const scaled = decodePaintPng(await output(dir, `out/scaled-${index}.png`), destination)
      visitAlpha(scaled, (sx, sy) => {
        const px = x + sx
        const py = y + sy
        if (px < 0) left.add(0, Math.max(0, Math.min(canvas.height - 1, py)))
        if (px >= canvas.width) right.add(canvas.width - 1, Math.max(0, Math.min(canvas.height - 1, py)))
        if (py < 0) top.add(Math.max(0, Math.min(canvas.width - 1, px)), 0)
        if (py >= canvas.height) bottom.add(Math.max(0, Math.min(canvas.width - 1, px)), canvas.height - 1)
      })
    }
    layers.push({ ...layer, tiles: await paintTilesFromImage(fitted, blobs) })
  }
  const clipped = lost.flatMap((sides, cut) => sides.flatMap((side) => {
    const rect = side.rect()
    return rect ? { ...rect, x: rect.x + places[cut].to.x, y: rect.y + places[cut].to.y } : []
  }))
  return {
    ...doc, canvas: sheet, layers, selection: null, redrawMask: null,
    layout: task.layout === undefined ? defaults.layout : task.layout,
    clipped: clipped.length ? clipped : undefined
  }
}

export async function runPaintScript(doc: PaintDocument, value: unknown, ctx: MethodStageScriptContext): Promise<PaintDocument> {
  const task = preparePaintScript(ctx.stage.id, value)
  await mkdir(join(ctx.directory, 'in'), { recursive: true })
  await mkdir(join(ctx.directory, 'out'), { recursive: true })
  ctx.progress(task.kind === 'fit' ? '레이어의 크기와 자리를 맞춥니다.' : '배경과 반투명 경계를 찾습니다.', 1, 2)
  const result = task.kind === 'fit' ? await fit(doc, task, ctx) : await background(doc, task, ctx)
  ctx.signal.throwIfAborted()
  ctx.progress('전후 그림을 확인할 수 있습니다.', 2, 2)
  return result
}
