import type { PartEditCounts } from '../../shared/stages'
import { applyValueChange, isValueChange } from '../edits'
import type { MethodContext } from '../method'
import { decodePng, pixelAt, type Rgba } from '../png'
import type { PixelDocument, Point, RigPartLayer } from '../methods/pixel/document'
import { rigDrawOrder } from '../methods/pixel/render'
import { findRigLayer, hiddenCells, paintShape } from '../methods/pixel/rigChanges'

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

export interface HiddenPartEdit extends Point {
  partId: string
  before: string | null
  after: string | null
  dither?: true
}

const pointKey = ({ x, y }: Point): string => `${x},${y}`

/** Compares setup edits against the cut before manual work, using canvas coordinates for covered paint. */
export async function comparePartEdits(before: PixelDocument, after: PixelDocument, ctx: MethodContext): Promise<{
  moved: number
  hidden: HiddenPartEdit[]
  points: number
} | null> {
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
  const priorShapes = new Map(a.shapes.map((shape) => [shape.id, shape]))
  const currentShapes = new Map(b.shapes.map((shape) => [shape.id, shape]))
  const moved = new Set<number>()
  if (candidates.size) {
    const occupiedBy = async (layer: RigPartLayer, frameId: string, shapes: typeof priorShapes): Promise<Map<string, Set<number>>> => {
      const occupied = new Map<string, Set<number>>()
      for (const place of layer.frames[frameId] ?? []) {
        const shape = shapes.get(place.shapeId)
        if (!shape) continue
        const image = await imageOf(shape)
        const cells = occupied.get(place.partId) ?? new Set<number>()
        occupied.set(place.partId, cells)
        for (let y = Math.max(0, place.y); y < Math.min(height, place.y + image.height); y++) {
          for (let x = Math.max(0, place.x); x < Math.min(width, place.x + image.width); x++) {
            const cell = y * width + x
            const alpha = ((y - place.y) * image.width + x - place.x) * 4 + 3
            if (candidates.has(cell) && image.data[alpha] !== 0) cells.add(cell)
          }
        }
      }
      return occupied
    }
    const [from, to] = await Promise.all([occupiedBy(a, first, priorShapes), occupiedBy(b, last, currentShapes)])
    for (const [part, cells] of from) {
      for (const cell of cells) if (!to.get(part)?.has(cell)) moved.add(cell)
    }
    for (const [part, cells] of to) {
      for (const cell of cells) if (!from.get(part)?.has(cell)) moved.add(cell)
    }
  }
  const priorPlaces = new Map((a.frames[first] ?? []).map((place) => [place.partId, place]))
  const hidden: HiddenPartEdit[] = []
  for (const place of b.frames[last] ?? []) {
    const prior = priorPlaces.get(place.partId)
    const oldShape = prior && priorShapes.get(prior.shapeId)
    const shape = currentShapes.get(place.shapeId)
    if (!prior || !oldShape || !shape) continue
    if (oldShape.image.hash === shape.image.hash && JSON.stringify(oldShape.dither) === JSON.stringify(shape.dither)) continue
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
    const oldDither = new Set(oldShape.dither?.map(pointKey))
    const newDither = new Set(shape.dither?.map(pointKey))
    for (const { x, y } of covered.values()) {
      const oldX = x - prior.x
      const oldY = y - prior.y
      const newX = x - place.x
      const newY = y - place.y
      const oldColor = at(oldImage, oldX, oldY)
      const newColor = at(newImage, newX, newY)
      const oldKey = pointKey({ x: oldX, y: oldY })
      const newKey = pointKey({ x: newX, y: newY })
      const dither = newDither.has(newKey)
      if (oldColor === newColor && oldDither.has(oldKey) === dither) continue
      // Moving the visible color between parts is separate from painting underneath another part.
      const coveredInBoth = oldHidden.has(oldKey) && newHidden.has(newKey)
      if (!coveredInBoth && x >= 0 && y >= 0 && x < width && y < height && moved.has(y * width + x)) continue
      hidden.push({ partId: place.partId, x, y, before: oldColor, after: newColor, ...(dither ? { dither: true } : {}) })
    }
  }
  return { moved: moved.size, hidden, points }
}

export async function countPartEdits(before: PixelDocument, after: PixelDocument, ctx: MethodContext): Promise<PartEditCounts | null> {
  const edits = await comparePartEdits(before, after, ctx)
  return edits && { ...edits, hidden: edits.hidden.length }
}

/** Replays covered paint from front to back, so each cell is still covered after any edits in front of it. */
export async function keepHiddenPartEdits(cut: PixelDocument, edits: HiddenPartEdit[], ctx: MethodContext): Promise<
  { document: PixelDocument; unkept: [] } | { document: null; unkept: HiddenPartEdit[] }
> {
  const frame = cut.frames[0]?.id
  const rig = findRigLayer(cut)
  if (!rig || !frame) return { document: null, unkept: edits }
  const remaining = new Set(edits)
  const palette = new Set(cut.palette)
  let document = cut
  const placements = rigDrawOrder(rig.parts.map(({ id }) => id), rig.frames[frame] ?? []).reverse()
  for (const place of placements) {
    const own = [...remaining].filter(({ partId, x, y, after }) =>
      partId === place.partId && x >= 0 && y >= 0 && x < cut.width && y < cut.height && (after === null || palette.has(after)))
    if (!own.length) continue
    const layer = findRigLayer(document)!
    const shape = layer.shapes.find(({ id }) => id === place.shapeId)!
    const covered = await hiddenCells(document, ctx, layer, frame, shape.id)
    const kept = own.filter(({ x, y }) => covered.has(`${x - place.x},${y - place.y}`))
    if (!kept.length) continue
    const image = decodePng(await ctx.blobs.get(shape.image))
    const currentDither = new Set(shape.dither?.map(pointKey))
    const cells = kept.flatMap((edit) => {
      remaining.delete(edit)
      const x = edit.x - place.x
      const y = edit.y - place.y
      const before = pixelAt(image, x, y)
      return before === edit.after && currentDither.has(pointKey({ x, y })) === !!edit.dither
        ? [] : [{ x, y, before, after: edit.after, dither: edit.dither }]
    })
    for (const dither of [undefined, true] as const) {
      const strokes = cells.filter((cell) => cell.dither === dither)
      if (!strokes.length) continue
      const changes = await paintShape(document, ctx, layer.id, shape.id, strokes, { mode: 'setup', setupFrameId: frame, dither })
      document = changes.filter(isValueChange).reduce((current, edit) => applyValueChange(current, edit, 'forward'), document)
    }
  }
  return remaining.size ? { document: null, unkept: [...remaining] } : { document, unkept: [] }
}
