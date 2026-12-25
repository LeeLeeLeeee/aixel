/** W219: the pixel side of the snake's parts and, W222, of the legs: turned to face right, with joints to start from. */
import { opaqueBox } from '../shared/mannequinHandles'
import { TRAIL_BOX_MIN, TRAIL_JOINTS, TRAIL_LENGTH, type TrailKind, type TrailPart, type TrailPartId, type TrailPoint, type TrailTilt, type TrailTurns } from '../shared/trail'
import { crop } from './migrateShared'
import { blankImage, type Rgba } from './png'

export type TrailJoints = Pick<TrailPart, 'front' | 'back'>

export function turned(image: Rgba, turns: TrailTurns, tilt?: TrailTilt): Rgba {
  let from = tilt ? tilted(image, tilt) : image
  for (let turn = 0; turn < turns; turn++) {
    const to = blankImage(from.height, from.width)
    for (let y = 0; y < from.height; y++) for (let x = 0; x < from.width; x++) {
      const at = (y * from.width + x) * 4
      to.data.set(from.data.subarray(at, at + 4), (x * to.width + to.width - 1 - y) * 4)
    }
    from = to
  }
  return from
}

/** Where a cell of a `width` × `height` picture is once `turned`. */
export function turnedPoint([x, y]: TrailPoint, { width, height }: { width: number; height: number }, turns: TrailTurns): TrailPoint {
  for (let turn = 0; turn < turns; turn++) {
    ;[x, y] = [height - 1 - y, x]
    ;[width, height] = [height, width]
  }
  return [x, y]
}

/** Half the slope of a quarter view's floor lines on screen, which go 1 down for 2 along. */
const HALF_SLOPE = Math.atan2(1, 2) / 2
interface Size { width: number; height: number }

export function tiltedSize({ width, height }: Size, tilt: TrailTilt): Size {
  const [cos, sin] = [Math.cos(HALF_SLOPE * tilt), Math.abs(Math.sin(HALF_SLOPE * tilt))]
  return { width: Math.ceil(width * cos + height * sin - 1e-9), height: Math.ceil(width * sin + height * cos - 1e-9) }
}

/** Where a spot of a picture is once the picture is tilted about its middle; `back`: the other way. */
export function tiltedSpot([x, y]: readonly number[], size: Size, tilt: TrailTilt, back = false): [number, number] {
  const [from, to] = back ? [tiltedSize(size, tilt), size] : [size, tiltedSize(size, tilt)]
  const angle = HALF_SLOPE * (back ? -tilt : tilt)
  const [dx, dy, cos, sin] = [x - from.width / 2, y - from.height / 2, Math.cos(angle), Math.sin(angle)]
  return [dx * cos - dy * sin + to.width / 2, dx * sin + dy * cos + to.height / 2]
}

/** Every cell takes the colour of the cell under its middle, so no new colour comes in. */
function tilted(image: Rgba, tilt: TrailTilt): Rgba {
  const { width, height } = tiltedSize(image, tilt)
  const to = blankImage(width, height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const [fx, fy] = tiltedSpot([x + 0.5, y + 0.5], image, tilt, true).map(Math.floor)
    if (fx < 0 || fy < 0 || fx >= image.width || fy >= image.height) continue
    const at = (fy * image.width + fx) * 4
    to.data.set(image.data.subarray(at, at + 4), (y * width + x) * 4)
  }
  return to
}

/** A part of 06/08 turned to face right, and where its cells go. A tilted one is cut to its paint: its corners are empty. */
export interface TurnedPart { image: Rgba; at: (point: TrailPoint) => TrailPoint; from: (point: TrailPoint) => TrailPoint; /** Of the tilted picture. */ cut: TrailPoint }

export function turnedPart(image: Rgba, turns: TrailTurns, tilt?: TrailTilt): TurnedPart {
  const back = (4 - turns) % 4 as TrailTurns
  if (!tilt) {
    const to = turned(image, turns)
    return { image: to, at: (point) => turnedPoint(point, image, turns), from: (point) => turnedPoint(point, to, back), cut: [0, 0] }
  }
  const whole = tilted(image, tilt)
  const { left, top, right, bottom } = opaqueBox(whole) ?? { left: 0, top: 0, right: whole.width - 1, bottom: whole.height - 1 }
  const level = crop(whole, left, top, right - left + 1, bottom - top + 1)
  const to = turned(level, turns)
  const cell = ([x, y]: TrailPoint, back: boolean): TrailPoint => tiltedSpot([x + 0.5, y + 0.5], image, tilt, back).map(Math.floor) as TrailPoint
  return {
    image: to, cut: [left, top],
    at: (point) => { const [x, y] = cell(point, false); return turnedPoint([x - left, y - top], level, turns) },
    from: (point) => { const [x, y] = turnedPoint(point, to, back); return cell([x + left, y + top], true) }
  }
}

/** Joints where the painted part ends, 1–2 px inside so the pieces overlap when the way bends. */
export function firstJoints(id: TrailPartId, image: Rgba, kind: TrailKind = 'snake', toward?: readonly number[]): TrailJoints {
  if (kind === 'walk') return id === 'body' ? {} : limbJoints(image, toward)
  const { width, height } = image
  const paint = opaqueBox(image) ?? { left: 0, top: 0, right: width - 1, bottom: height - 1 }
  const across = paint.right - paint.left + 1 >= TRAIL_BOX_MIN ? paint : { ...paint, left: 0, right: width - 1 }
  const inset = across.right - across.left + 1 >= 8 ? 2 : 1
  const y = Math.min(height - 1, Math.floor((paint.top + paint.bottom + 1) / 2))
  // A head painted only on its right half still joins left of the middle (jointProblem).
  const back = id === 'head' ? Math.min(across.left + inset, Math.ceil(width / 2) - 1) : across.left + inset
  const front = across.right + 1 - inset
  const at = { front: [id === 'body' ? Math.min(front, back + TRAIL_LENGTH.max) : front, y] as TrailPoint, back: [back, y] as TrailPoint }
  return Object.fromEntries(TRAIL_JOINTS[id].map((joint) => [joint, at[joint]]))
}

export function paintedCells({ width, height, data }: Rgba): TrailPoint[] {
  return Array.from({ length: width * height }, (_, i) => i).filter((i) => data[i * 4 + 3]).map((i) => [i % width, Math.floor(i / width)])
}

export function nearestCell(cells: TrailPoint[], [x, y]: readonly number[]): TrailPoint {
  return cells.reduce((best, cell) => Math.hypot(cell[0] - x, cell[1] - y) < Math.hypot(best[0] - x, best[1] - y) ? cell : best)
}

/**
 * The two ends of a part of a leg drawn any way, 1–2 px inside, on its longest line through the middle. `front` is the
 * end nearer `toward` (where the part joins the one before it); without it, the upper one, or the left one of a lying part.
 */
function limbJoints(image: Rgba, toward?: readonly number[]): TrailJoints {
  const cells = paintedCells(image)
  const ends: [TrailPoint, TrailPoint] = [[0, 0], [image.width - 1, 0]]
  if (cells.length) {
    const mean = (of: (cell: TrailPoint) => number): number => cells.reduce((sum, cell) => sum + of(cell), 0) / cells.length
    const [mx, my] = [mean(([x]) => x), mean(([, y]) => y)]
    const angle = Math.atan2(2 * mean(([x, y]) => (x - mx) * (y - my)), mean(([x]) => (x - mx) ** 2) - mean(([, y]) => (y - my) ** 2)) / 2
    const [dx, dy] = [Math.cos(angle), Math.sin(angle)]
    const along = cells.map(([x, y]) => (x - mx) * dx + (y - my) * dy)
    const [min, max] = [along.reduce((a, b) => Math.min(a, b)), along.reduce((a, b) => Math.max(a, b))]
    const inset = max - min >= 7 ? 2 : max - min >= 3 ? 1 : 0
    const at = [min + inset, max - inset].map((t) => nearestCell(cells, [mx + dx * t, my + dy * t]))
    if (String(at[0]) !== String(at[1])) ends.splice(0, 2, at[0], at[1])
  }
  const [a, b] = ends
  const far = ([x, y]: TrailPoint): number => toward ? Math.hypot(x - toward[0], y - toward[1]) : Math.abs(a[1] - b[1]) > Math.abs(a[0] - b[0]) ? y : x
  return far(a) <= far(b) ? { front: a, back: b } : { front: b, back: a }
}
