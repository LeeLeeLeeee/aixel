import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Part, PartLayer } from '../shared/partDrawer'
import { asArray, asInt, asRecord, asString } from '../shared/json'
import { nearestPaletteColor } from '../shared/layered/color'
import { EditRefusedError } from './draftErrors'
import type { EditChange } from './edits'
import { readJson, writeFileAtomic, writeJsonAtomic } from './fsx'
import { libraryPaths, type Library } from './library'
import type { MethodContext } from './method'
import type { Cel, Layer, PixelDocument } from './methods/pixel/document'
import { layerListChanges } from './methods/pixel/groupChanges'
import { drawOrder, gridFromRgba, layerGrid } from './methods/pixel/grid'
import { isDrawnLayer } from './methods/pixel/layerChanges'
import { PREVIEW_KINDS, renderFrame } from './methods/pixel/render'
import { blankImage, decodePng, encodePng, setPixel } from './png'

/**
 * The part drawer: `parts/<id>/part.json` with one picture per layer and cut, all cut to the same box so the pieces and
 * cuts stay lined up. A part is only ever copied: a picture it was put in keeps nothing of it but plain layers.
 */

const partDir = (lib: Library, id: string): string => {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new EditRefusedError('없는 부품입니다')
  return join(libraryPaths.parts(lib.root), id)
}

/** Keeps these layers, bottom first, as they are in every cut they are painted in. */
export async function savePart(lib: Library, doc: PixelDocument, ctx: MethodContext, layerIds: readonly string[], name: string): Promise<Part> {
  const label = name.trim()
  if (!label) throw new EditRefusedError('부품 이름이 비어 있습니다')
  const layers = doc.layers.filter((layer) => layerIds.includes(layer.id) && isDrawnLayer(layer))
  if (!layers.length || layers.length !== layerIds.length) throw new EditRefusedError('그림이나 이펙트 레이어만 부품으로 저장합니다')
  const cuts = (await Promise.all(doc.frames.map(async ({ id }, at) => ({
    id, at, grids: await Promise.all(layers.map((layer) => layerGrid(doc, ctx, layer, id)))
  })))).filter(({ grids }) => grids.some(({ cells }) => cells.some(Boolean)))
  if (!cuts.length) throw new EditRefusedError('저장할 픽셀 없음')

  const order = drawOrder(doc, cuts[0].id).filter((id) => layerIds.includes(id))
  for (const { id, at, grids } of cuts) {
    const painted = new Set(layers.filter((_, i) => grids[i].cells.some(Boolean)).map((layer) => layer.id))
    const here = drawOrder(doc, id).filter((layerId) => painted.has(layerId))
    if (here.join() !== order.filter((layerId) => painted.has(layerId)).join()) {
      throw new EditRefusedError(`${at + 1}번 컷에서 레이어 앞뒤가 달라 부품으로 저장 못 함 · 한 레이어로 합치기 먼저`)
    }
  }

  const spots = cuts.flatMap(({ grids }) => grids.flatMap(({ cells }) => cells.flatMap((color, i) => color ? [i] : [])))
  const xs = spots.map((i) => i % doc.width)
  const ys = spots.map((i) => Math.floor(i / doc.width))
  const [left, top] = [xs.reduce((a, b) => Math.min(a, b)), ys.reduce((a, b) => Math.min(a, b))]
  const width = xs.reduce((a, b) => Math.max(a, b)) - left + 1
  const height = ys.reduce((a, b) => Math.max(a, b)) - top + 1
  const whole = gridFromRgba(await renderFrame(doc, ctx, cuts[0].id, PREVIEW_KINDS)).cells
  const ground = Math.floor(whole.reduce((last, color, i) => color ? i : last, 0) / doc.width) + 1

  const part: Part = {
    id: randomUUID(), name: label, savedAt: new Date().toISOString(), width, height, fromMiddle: left - Math.floor(doc.width / 2), aboveGround: ground - top,
    layers: order.map((id): PartLayer => {
      const at = layers.findIndex((layer) => layer.id === id)
      const layer = layers[at]
      return {
        name: layer.name, kind: layer.kind === 'fx' ? 'fx' : 'pixel',
        cuts: cuts.map(({ id: frameId, grids }) => {
          const cel = isDrawnLayer(layer) ? layer.cels[frameId] : undefined
          const dither = cel?.dither?.map(({ x, y }) => ({ x: x + cel.x - left, y: y + cel.y - top }))
            .filter(({ x, y }) => x >= 0 && y >= 0 && x < width && y < height)
          return {
            cells: Array.from({ length: width * height }, (_, i) => grids[at].cells[(top + Math.floor(i / width)) * doc.width + left + i % width]),
            ...(dither?.length && { dither })
          }
        })
      }
    })
  }
  const dir = partDir(lib, part.id)
  await mkdir(dir, { recursive: true })
  for (const [i, layer] of part.layers.entries()) {
    for (const [n, { cells }] of layer.cuts.entries()) await writeFileAtomic(join(dir, pictureName(i, n)), encodePng(picture(width, height, cells)))
  }
  // Written last: a folder without it is not a part.
  await writeJsonAtomic(join(dir, 'part.json'), {
    schemaVersion: 1, ...part, layers: part.layers.map((layer) => ({ ...layer, cuts: layer.cuts.map(({ dither }) => ({ dither: dither ?? [] })) }))
  })
  return part
}

const pictureName = (layer: number, cut: number): string => `layer-${layer + 1}-cut-${cut + 1}.png`

function picture(width: number, height: number, cells: readonly (string | null)[]) {
  const image = blankImage(width, height)
  cells.forEach((color, i) => { if (color) setPixel(image, i % width, Math.floor(i / width), color) })
  return image
}

export async function readPart(lib: Library, id: string): Promise<Part> {
  const dir = partDir(lib, id)
  const raw = asRecord(await readJson(join(dir, 'part.json')), 'part.json')
  if (raw.schemaVersion !== 1) throw new Error('모르는 부품 형식입니다')
  const [width, height] = [asInt(raw.width, 'width'), asInt(raw.height, 'height')]
  return {
    id, name: asString(raw.name, 'name'), savedAt: asString(raw.savedAt, 'savedAt'), width, height,
    fromMiddle: asInt(raw.fromMiddle, 'fromMiddle'), aboveGround: asInt(raw.aboveGround, 'aboveGround'),
    layers: await Promise.all(asArray(raw.layers, 'layers').map(async (value, i): Promise<PartLayer> => {
      const layer = asRecord(value, `layers[${i}]`)
      return {
        name: asString(layer.name, `layers[${i}].name`), kind: layer.kind === 'fx' ? 'fx' : 'pixel',
        cuts: await Promise.all(asArray(layer.cuts, `layers[${i}].cuts`).map(async (cut, n) => {
          const image = decodePng(await readFile(join(dir, pictureName(i, n))))
          if (image.width !== width || image.height !== height) throw new Error('부품 그림의 크기가 다릅니다')
          const dither = asArray(asRecord(cut, 'cut').dither, 'dither').map((at) => {
            const spot = asRecord(at, 'dither')
            return { x: asInt(spot.x, 'x'), y: asInt(spot.y, 'y') }
          })
          return { cells: gridFromRgba(image).cells, ...(dither.length && { dither }) }
        }))
      }
    }))
  }
}

/** The newest first; a part that cannot be read is counted, not hidden. */
export async function listParts(lib: Library): Promise<{ parts: Part[]; unreadable: number }> {
  const ids = await readdir(libraryPaths.parts(lib.root)).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw error
  })
  const reads = await Promise.allSettled(ids.filter((id) => !id.startsWith('.')).map((id) => readPart(lib, id)))
  const parts = reads.flatMap((read) => read.status === 'fulfilled' ? [read.value] : [])
  return { parts: parts.sort((a, b) => b.savedAt.localeCompare(a.savedAt)), unreadable: reads.length - parts.length }
}

export async function removePart(lib: Library, id: string): Promise<void> {
  await rm(partDir(lib, id), { recursive: true })
}

/** Where a copy goes: its top-left cell, and which of the part's pictures each cut takes. */
export interface PartPlace {
  x: number
  y: number
  cuts: readonly { frameId: string; picture: number }[]
  /** Colours the picture does not have: added to its palette, or changed to its nearest ones. */
  colors: 'add' | 'match'
  /** The layer whose place it takes. */
  replaces?: string
}

/** Copies the part in front of everything as plain layers, in one group when there are several. */
export async function insertPart(doc: PixelDocument, ctx: MethodContext, part: Part, { x, y, cuts, colors, replaces }: PartPlace): Promise<{ changes: EditChange[]; layerId: string }> {
  if (!cuts.length) throw new EditRefusedError('넣을 컷을 먼저 고르세요')
  const taken = cuts.map(({ frameId, picture: at }) => {
    const cut = doc.frames.findIndex(({ id }) => id === frameId)
    if (cut < 0 || !part.layers[0].cuts[at]) throw new Error('없는 컷입니다')
    const out = part.layers.some((layer) => layer.cuts[at].cells.some((color, i) => {
      const [cx, cy] = [x + i % part.width, y + Math.floor(i / part.width)]
      return color && (cx < 0 || cy < 0 || cx >= doc.width || cy >= doc.height)
    }))
    if (out) throw new EditRefusedError(`${cut + 1}번 컷 · 부품이 캔버스 밖으로 나감`)
    return { frameId, at }
  })
  const missing = [...new Set(part.layers.flatMap((layer) => taken.flatMap(({ at }) => layer.cuts[at].cells)))]
    .filter((color): color is string => color !== null && !doc.palette.includes(color))
  const palette = colors === 'add' ? [...doc.palette, ...missing] : doc.palette
  if (palette.length > 256) throw new EditRefusedError('팔레트는 256색까지 · 가까운 색으로 맞추기')
  const near = new Map(colors === 'match' ? missing.map((color) => [color, nearestPaletteColor(color, doc.palette)]) : [])

  const group = part.layers.length > 1 ? { id: randomUUID(), name: part.name } : null
  const offset = Math.max(0, Math.max(-1, ...doc.layers.map((layer, i) => i + (layer.orderOffset ?? 0))) + 1 - doc.layers.length)
  const added = await Promise.all(part.layers.map(async (layer): Promise<Layer> => ({
    id: randomUUID(), name: group ? layer.name : part.name, visible: true, kind: layer.kind,
    cels: Object.fromEntries((await Promise.all(taken.map(async ({ frameId, at }): Promise<[string, Cel][]> => {
      const { cells, dither } = layer.cuts[at]
      if (!cells.some(Boolean)) return []
      const image = await ctx.blobs.put(encodePng(picture(part.width, part.height, cells.map((color) => color && (near.get(color) ?? color)))), 'png')
      return [[frameId, { image, x, y, z: 0, ...(dither && { dither }) }]]
    }))).flat()),
    ...(offset && { orderOffset: offset }), ...(group && { groupId: group.id })
  })))
  const old = doc.layers.find(({ id }) => id === replaces)
  if (replaces && !old) throw new Error('바꿔 끼울 레이어가 없습니다')
  if (old?.locked) throw new EditRefusedError(`「${old.name}」 레이어가 잠겨 있음`)
  const layers = !old ? [...doc.layers, ...added] : doc.layers.flatMap((layer): Layer[] => layer !== old ? [layer]
    : added.map(({ orderOffset: _top, ...item }) => ({ ...item, ...(old.orderOffset && { orderOffset: old.orderOffset }), ...(old.limb && { limb: old.limb }) }) as Layer))
  return {
    changes: [
      ...layerListChanges(doc, layers, [...doc.groups ?? [], ...(group ? [group] : [])]),
      ...(palette.length > doc.palette.length ? [{ type: 'value' as const, path: ['palette'], before: [...doc.palette], after: palette }] : [])
    ],
    layerId: added[added.length - 1].id
  }
}
