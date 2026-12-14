import { buildGuideCutInput, partsAllowedByGuides } from '../../shared/partGuides'
import type { PartEditCounts } from '../../shared/stages'
import { applyValueChange, isValueChange } from '../edits'
import type { MethodContext } from '../method'
import { decodePng, pixelAt, type Rgba } from '../png'
import type { PixelDocument, Point, RigCellMove, RigPartLayer } from '../methods/pixel/document'
import { rigDrawOrder } from '../methods/pixel/render'
import { findRigLayer, hiddenCells, paintShape, setPartPoint } from '../methods/pixel/rigChanges'
import { rigSlotIds } from '../methods/pixel/rigFolderIo'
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

export interface PartPointEdit {
  partId: string
  point: 'anchor' | 'pivot'
}

/** Reapply the editor's point offsets in setup coordinates, keeping the recut pixels in place. */
export function keepPartPoints(cut: PixelDocument, baseline: PixelDocument | null, previous: PixelDocument): {
  document: PixelDocument; unkeptPoints: PartPointEdit[]
} {
  const old = baseline && findRigLayer(baseline)
  const current = findRigLayer(previous)
  const unkeptPoints: PartPointEdit[] = []
  let document = cut
  for (const part of current?.parts ?? []) {
    const before = old?.parts.find(({ id }) => id === part.id)
    if (!before) continue
    for (const point of ['anchor', 'pivot'] as const) {
      if (!pointMoved(before[point], part[point])) continue
      const layer = findRigLayer(document)
      const next = layer?.parts.find(({ id }) => id === part.id)
      if (!layer || !next || cut.width !== baseline?.width || cut.height !== baseline.height ||
          next.parent !== before.parent || next.joint !== before.joint || next.role !== before.role) {
        unkeptPoints.push({ partId: part.id, point })
        continue
      }
      const after = { x: next[point].x + part[point].x - before[point].x, y: next[point].y + part[point].y - before[point].y }
      const changes = setPartPoint(document, layer.id, part.id, point, { before: next[point], after, keepDrawn: true })
      document = changes.filter(isValueChange).reduce((doc, edit) => applyValueChange(doc, edit, 'forward'), document)
    }
  }
  return { document, unkeptPoints }
}

async function boundaryOwnership(doc: PixelDocument, layer: RigPartLayer, ctx: MethodContext) {
  const frame = doc.frames[0].id
  const parts = layer.parts.filter(({ role }) => role !== 'fx')
  const ids = new Set(parts.map(({ id }) => id))
  const places = new Map((layer.frames[frame] ?? []).filter(({ partId }) => ids.has(partId)).map((place) => [place.partId, place]))
  const shapes = new Map(layer.shapes.map((shape) => [shape.id, shape]))
  const images = new Map(await Promise.all(layer.shapes.map(async ({ image }) => [image.hash, decodePng(await ctx.blobs.get(image))] as const)))
  const owners = partOwners({ ...layer, parts, frames: { [frame]: [...places.values()] } }, frame, images, doc.width, doc.height)
  return {
    ids,
    at: (x: number, y: number) => x >= 0 && y >= 0 && x < doc.width && y < doc.height ? parts[owners[y * doc.width + x]]?.id : undefined,
    occupies(partId: string, x: number, y: number) {
      const place = places.get(partId)
      const shape = place && shapes.get(place.shapeId)
      const image = shape && images.get(shape.image.hash)
      if (!place || !image) return false
      const dx = x - place.x, dy = y - place.y
      return dx >= 0 && dy >= 0 && dx < image.width && dy < image.height && pixelAt(image, dx, dy) !== null
    }
  }
}

/** Compare the original and fresh owners before asking the cutter to replay any manual claims. */
export async function keepBoundaryMoves(cut: PixelDocument, baseline: PixelDocument | null, moves: RigCellMove[], ctx: MethodContext): Promise<{
  kept: RigCellMove[]; unkeptMoves: RigCellMove[]
}> {
  const kept: RigCellMove[] = [], unkeptMoves: RigCellMove[] = []
  if (!moves.length) return { kept, unkeptMoves }
  const old = baseline && findRigLayer(baseline)
  const next = findRigLayer(cut)
  if (!baseline || !old || !next || old.moves?.length || baseline.width !== cut.width || baseline.height !== cut.height) {
    return { kept, unkeptMoves: moves }
  }
  const [before, after] = await Promise.all([boundaryOwnership(baseline, old, ctx), boundaryOwnership(cut, next, ctx)])
  const guides = buildGuideCutInput(next.guides, rigSlotIds(next))
  // Old box moves applied to the source's cells only. Expand those cells so a box cannot capture new ones.
  const oldClaims = new Map<string, string>()
  for (const move of moves) {
    const cells: [number, number][] = 'cells' in move ? move.cells : []
    if ('box' in move) {
      const [left, top, right, bottom] = move.box
      for (let y = Math.max(0, top); y <= Math.min(cut.height - 1, bottom); y++) {
        for (let x = Math.max(0, left); x <= Math.min(cut.width - 1, right); x++) {
          if ((oldClaims.get(`${x},${y}`) ?? before.at(x, y)) === move.from) cells.push([x, y])
        }
      }
    }
    const clears = new Map<string, string[]>()
    for (const entry of move.clearHidden ?? []) {
      for (const [x, y] of entry.cells) {
        const key = `${x},${y}`
        clears.set(key, [...(clears.get(key) ?? []), entry.part])
      }
    }
    const safe = (x: number, y: number) => {
      const owner = before.at(x, y)
      const newOwner = after.at(x, y)
      return (newOwner === move.part || (owner !== undefined && owner === newOwner && after.ids.has(move.part) &&
        partsAllowedByGuides(guides, [move.part], x, y).length > 0)) &&
        (clears.get(`${x},${y}`) ?? []).every((part) => after.ids.has(part) && before.occupies(part, x, y) === after.occupies(part, x, y))
    }
    const split = (accept: boolean) => {
      const claims = cells.filter(([x, y]) => after.at(x, y) !== move.part && safe(x, y) === accept)
      const clearHidden = (move.clearHidden ?? []).map((entry) => ({ ...entry, cells: entry.cells.filter(([x, y]) => safe(x, y) === accept) }))
        .filter((entry) => entry.cells.length)
      return { part: move.part, cells: claims, ...(clearHidden.length ? { clearHidden } : {}) }
    }
    const accepted = split(true), rejected = split(false)
    if (accepted.cells.length || accepted.clearHidden?.length) kept.push(accepted)
    if (rejected.cells.length || rejected.clearHidden?.length) unkeptMoves.push(rejected)
    for (const [x, y] of cells) oldClaims.set(`${x},${y}`, move.part)
  }
  return { kept, unkeptMoves }
}

/** Replays covered paint from front to back, so each cell is still covered after any edits in front of it. */
export async function keepHiddenPartEdits(cut: PixelDocument, edits: HiddenPartEdit[], ctx: MethodContext): Promise<
  { document: PixelDocument; unkept: [] } | { document: null; unkept: HiddenPartEdit[] }
> {
  const { document, unkept } = await keepSomeHiddenPartEdits(cut, edits, ctx)
  return document && !unkept.length ? { document, unkept: [] } : { document: null, unkept }
}

/**
 * W74 C2 리뷰 1: the cut with every hidden edit that could move, and the ones that could not. `document` is null only
 * when the cut has no rig layer to paint.
 */
export async function keepSomeHiddenPartEdits(cut: PixelDocument, edits: HiddenPartEdit[], ctx: MethodContext): Promise<
  { document: PixelDocument | null; unkept: HiddenPartEdit[] }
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
      const before = x >= 0 && y >= 0 && x < image.width && y < image.height ? pixelAt(image, x, y) : null
      return before === edit.after && currentDither.has(pointKey({ x, y })) === !!edit.dither
        ? [] : [{ x, y, before, after: edit.after, dither: edit.dither }]
    })
    for (const dither of [undefined, true] as const) {
      const strokes = cells.filter((cell) => cell.dither === dither)
      if (!strokes.length) continue
      const live = findRigLayer(document)!.frames[frame].find(({ partId }) => partId === place.partId)!
      const local = strokes.map((cell) => ({ ...cell, x: cell.x + place.x - live.x, y: cell.y + place.y - live.y }))
      const changes = await paintShape(document, ctx, layer.id, shape.id, local, { mode: 'setup', setupFrameId: frame, dither })
      document = changes.filter(isValueChange).reduce((current, edit) => applyValueChange(current, edit, 'forward'), document)
    }
  }
  return { document, unkept: [...remaining] }
}
