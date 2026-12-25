import {
  jointProblem, TRAIL_BOX_MIN, TRAIL_COUNT, TRAIL_LENGTH, type SnakeTrail, type TrailBox, type TrailKind, type TrailPart, type TrailPartId,
  type TrailPoint, type TrailSourceView, type TrailTurns
} from '../../../../shared/trail'

export interface Spot { x: number; y: number }

export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

/** Where a box of a `width` × `height` picture is once the picture is turned clockwise. */
export function turnedBox(box: TrailBox, size: { width: number; height: number }, turns: TrailTurns): TrailBox {
  let { x, y, width, height } = box
  let across = size.height
  let down = size.width
  for (let turn = 0; turn < turns; turn++) {
    ;[x, y, width, height] = [across - y - height, x, height, width]
    ;[across, down] = [down, across]
  }
  return { x, y, width, height }
}

/** Boxes to start from: the painted part in thirds, tail to head; for legs the middle, with a leg up to the front corner. */
export function firstBoxes(source: TrailSourceView, turns: TrailTurns, kind: TrailKind): Record<TrailPartId, TrailBox> {
  const size = turns % 2 ? { width: source.height, height: source.width } : source
  const paint = turnedBox(source.paint, source, turns)
  const all = paint.width >= TRAIL_BOX_MIN * 3 && paint.height >= TRAIL_BOX_MIN ? paint : { x: 0, y: 0, width: size.width, height: size.height }
  if (kind === 'walk') {
    const part = (x: number, y: number, width: number, height: number): TrailBox => ({
      x: all.x + Math.floor(all.width * x), y: all.y + Math.floor(all.height * y),
      width: Math.max(TRAIL_BOX_MIN, Math.floor(all.width * width)), height: Math.max(TRAIL_BOX_MIN, Math.floor(all.height * height))
    })
    return { tail: part(0.75, 0, 0.25, 0.25), head: part(0.65, 0.2, 0.25, 0.25), body: part(0.15, 0.35, 0.65, 0.3) }
  }
  const cuts = [0, 1, 2, 3].map((i) => all.x + Math.round(all.width * i / 3))
  const box = (i: number): TrailBox => ({ x: cuts[i], y: all.y, width: Math.max(TRAIL_BOX_MIN, cuts[i + 1] - cuts[i]), height: all.height })
  return { tail: box(0), body: box(1), head: box(2) }
}

/** `corner`: which sides move (−1 left/top, 1 right/bottom, 0 neither); none: the whole box moves. */
export function draggedBox(box: TrailBox, corner: readonly [number, number] | null, dx: number, dy: number, size: { width: number; height: number }): TrailBox {
  if (!corner) {
    return { ...box, x: clamp(box.x + dx, 0, size.width - box.width), y: clamp(box.y + dy, 0, size.height - box.height) }
  }
  const side = (at: number, length: number, way: number, by: number, end: number): [number, number] => {
    if (way < 0) {
      const from = clamp(at + by, 0, at + length - TRAIL_BOX_MIN)
      return [from, at + length - from]
    }
    return [at, way > 0 ? clamp(length + by, TRAIL_BOX_MIN, end - at) : length]
  }
  const [x, width] = side(box.x, box.width, corner[0], dx, size.width)
  const [y, height] = side(box.y, box.height, corner[1], dy, size.height)
  return { x, y, width, height }
}

/** The joints with one moved by whole px, kept where the game can use them. The body's two stay level. */
export function movedJoint(id: TrailPartId, part: TrailPart, joint: 'front' | 'back', dx: number, dy: number): Pick<TrailPart, 'front' | 'back'> {
  const [fromX, fromY] = part[joint]!
  const y = clamp(fromY + dy, 0, part.height - 1)
  const last = part.width - 1
  let [min, max] = [0, last]
  if (id === 'head') max = Math.ceil(part.width / 2) - 1
  if (id === 'tail') min = 1
  if (id === 'body') {
    const other = part[joint === 'front' ? 'back' : 'front']![0]
    ;[min, max] = joint === 'front' ? [other + TRAIL_LENGTH.min, Math.min(last, other + TRAIL_LENGTH.max)]
      : [Math.max(0, other - TRAIL_LENGTH.max), other - TRAIL_LENGTH.min]
  }
  const moved: TrailPoint = [clamp(fromX + dx, min, max), y]
  if (id !== 'body') return { [joint]: moved }
  const next = { front: [part.front![0], y] as TrailPoint, back: [part.back![0], y] as TrailPoint, [joint]: moved }
  return jointProblem(id, { ...part, ...next }) ? {} : next
}

/** A closed way with straights and four corners, long enough for the longest snake not to meet its own tail. */
export function previewWay({ head, body, tail }: SnakeTrail): { width: number; height: number; length: number; at: (distance: number) => Spot } {
  const thick = Math.max(head.width, head.height, body.height, tail.height)
  const longest = head.width + (body.front[0] - body.back[0]) * TRAIL_COUNT.max + tail.width
  const height = Math.max(longest * 1.15 / 6, thick * 1.5)
  const width = Math.max(height * 2, longest * 1.15 / 2 - height)
  const length = (width + height) * 2
  return {
    width, height, length,
    at: (distance) => {
      const d = ((distance % length) + length) % length
      if (d < width) return { x: d, y: 0 }
      if (d < width + height) return { x: width, y: d - width }
      if (d < width * 2 + height) return { x: width * 2 + height - d, y: height }
      return { x: 0, y: length - d }
    }
  }
}

/** How many body pieces put the tail's joint nearest `to`, with the head at `gone`. */
export function countAt({ head, body }: SnakeTrail, way: (distance: number) => Spot, gone: number, to: Spot): number {
  const [neck, step] = [head.width / 2 - head.back[0], body.front[0] - body.back[0]]
  let best: number = TRAIL_COUNT.min
  let near = Infinity
  for (let count: number = TRAIL_COUNT.min; count <= TRAIL_COUNT.max; count++) {
    const spot = way(gone - neck - count * step)
    const far = Math.hypot(spot.x - to.x, spot.y - to.y)
    if (far < near) [near, best] = [far, count]
  }
  return best
}
