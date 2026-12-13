import type { PartEditCounts } from '../../shared/stages'
import type { MethodContext } from '../method'
import { decodePng, pixelAt, type Rgba } from '../png'
import type { PixelDocument, Point, RigPartLayer } from '../methods/pixel/document'
import { findRigLayer, hiddenCells } from '../methods/pixel/rigChanges'
import { partOwners } from '../methods/pixel/rigOverlay'

function moveCells(layer: RigPartLayer, width: number, height: number, cells: Set<number>): void {
  for (const move of layer.moves ?? []) {
    if ('cells' in move) {
      for (const [x, y] of move.cells) {
        if (x >= 0 && y >= 0 && x < width && y < height) cells.add(y * width + x)
      }
      continue
    }
    const [left, top, right, bottom] = move.box
    for (let y = Math.max(0, top); y <= Math.min(height - 1, bottom); y++) {
      for (let x = Math.max(0, left); x <= Math.min(width - 1, right); x++) cells.add(y * width + x)
    }
  }
}

const pointMoved = (before: Point | undefined, after: Point | undefined): boolean =>
  before?.x !== after?.x || before?.y !== after?.y

/** Counts changes in part ownership, covered paint and part attachment/rotation points. */
export async function countPartEdits(before: PixelDocument, after: PixelDocument, ctx: MethodContext): Promise<PartEditCounts | null> {
  const a = findRigLayer(before)
  const b = findRigLayer(after)
  const first = before.frames[0]?.id
  const last = after.frames[0]?.id
  if (!a?.parts.length || !b?.parts.length || !first || !last || before.width !== after.width || before.height !== after.height) return null
  const priorParts = new Map(a.parts.map((part) => [part.id, part]))
  let points = 0
  for (const part of b.parts) {
    const prior = priorParts.get(part.id)
    if (!prior) continue
    if (pointMoved(prior.anchor, part.anchor)) points++
    if (pointMoved(prior.pivot, part.pivot)) points++
  }
  const images = new Map<string, Promise<Rgba>>()
  const imageOf = (shape: RigPartLayer['shapes'][number]): Promise<Rgba> => {
    const cached = images.get(shape.image.hash)
    if (cached) return cached
    const image = ctx.blobs.get(shape.image).then(decodePng)
    images.set(shape.image.hash, image)
    return image
  }
  const width = after.width
  const height = after.height
  const candidates = new Set<number>()
  moveCells(a, width, height, candidates)
  moveCells(b, width, height, candidates)
  const moved = new Set<number>()
  if (candidates.size) {
    const owners = async (layer: RigPartLayer, frameId: string): Promise<Int32Array> =>
      partOwners(layer, frameId, new Map(await Promise.all(layer.shapes.map(async (shape) => [shape.image.hash, await imageOf(shape)] as const))), width, height)
    const [from, to] = await Promise.all([owners(a, first), owners(b, last)])
    for (const cell of candidates) {
      if (a.parts[from[cell]]?.id !== b.parts[to[cell]]?.id) moved.add(cell)
    }
  }
  const priorShapes = new Map(a.shapes.map((shape) => [shape.id, shape]))
  const currentShapes = new Map(b.shapes.map((shape) => [shape.id, shape]))
  const priorPlaces = new Map((a.frames[first] ?? []).map((place) => [place.partId, place]))
  let hidden = 0
  for (const place of b.frames[last] ?? []) {
    const prior = priorPlaces.get(place.partId)
    const oldShape = prior && priorShapes.get(prior.shapeId)
    const shape = currentShapes.get(place.shapeId)
    if (!prior || !oldShape || !shape || oldShape.image.hash === shape.image.hash) continue
    const [oldImage, newImage, oldHidden, newHidden] = await Promise.all([
      imageOf(oldShape), imageOf(shape),
      hiddenCells(before, ctx, a, first, oldShape.id), hiddenCells(after, ctx, b, last, shape.id)
    ])
    // Shape images may grow when painted. Compare the same canvas position in both crops.
    const covered = new Map<string, Point>()
    for (const [placement, cells] of [[prior, oldHidden], [place, newHidden]] as const) {
      for (const cell of cells) {
        const [x, y] = cell.split(',').map(Number)
        const point = { x: x + placement.x, y: y + placement.y }
        covered.set(`${point.x},${point.y}`, point)
      }
    }
    const at = (image: Rgba, x: number, y: number): string | null =>
      x >= 0 && y >= 0 && x < image.width && y < image.height ? pixelAt(image, x, y) : null
    for (const { x, y } of covered.values()) {
      if (x >= 0 && y >= 0 && x < width && y < height && moved.has(y * width + x)) continue
      if (at(oldImage, x - prior.x, y - prior.y) !== at(newImage, x - place.x, y - place.y)) hidden++
    }
  }
  return { moved: moved.size, hidden, points }
}
