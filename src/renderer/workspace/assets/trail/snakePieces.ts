/**
 * W223: a snake's pieces as they are seen in each view, back to front, by the game's rules (`snake_trail.gd`,
 * `side_trail.gd`), in source px.
 */
import { layTrail, type SnakeTrail, type TrailPartId, type TrailPose } from '../../../../shared/trail'
import { clamp, type Spot } from './trailGeometry'

export interface SnakePiece {
  id: TrailPartId
  /** The spot of its picture that is put at the end of `matrix`. */
  pivot: readonly [number, number]
  /** As a canvas takes it: the picture's way along, its way down, and where the pivot is. */
  matrix: readonly [number, number, number, number, number, number]
}
/** Which way up each piece is: the head, the tail and then the bodies. Kept from one drawing to the next. */
export type Sides = (1 | -1 | undefined)[]

/** The part of its way a piece goes back over straight up or down before it is turned over. */
const MIRROR = 0.17
const SWING_SECONDS = 0.25

const side = (sides: Sides, at: number, right: number): 1 | -1 => {
  const before = sides[at]
  return sides[at] = before === undefined ? right < -0.001 ? -1 : 1 : right * before < -MIRROR ? -before as 1 | -1 : before
}
/** A picture laid along `line`, `long` source px of it, its lit side up. */
function laid(id: TrailPartId, pivot: SnakePiece['pivot'], line: Spot, long: number, at: Spot, sides: Sides, own: number): SnakePiece {
  const length = Math.hypot(line.x, line.y) || 1
  const m = side(sides, own, line.x / length)
  return { id, pivot, matrix: [line.x / long, line.y / long, -line.y / length * m, line.x / length * m, at.x, at.y] }
}
const half = (a: Spot, b: Spot): Spot => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const less = (a: Spot, b: Spot): Spot => ({ x: a.x - b.x, y: a.y - b.y })

export function topPieces(trail: SnakeTrail, count: number, path: (back: number) => Spot): SnakePiece[] {
  const { head, bodies, tail } = layTrail(trail, count, path)
  const put = (id: TrailPartId, pivot: SnakePiece['pivot'], { x, y, angle, stretch }: TrailPose): SnakePiece =>
    ({ id, pivot, matrix: [Math.cos(angle) * stretch, Math.sin(angle) * stretch, -Math.sin(angle), Math.cos(angle), x, y] })
  return [
    { depth: tail.depth, piece: put('tail', trail.tail.front, tail) },
    ...bodies.toReversed().map((pose) => ({ depth: pose.depth, piece: put('body', trail.body.front, pose) })),
    { depth: head.depth, piece: put('head', [trail.head.width / 2, trail.head.height / 2], head) }
  ].sort((a, b) => a.depth - b.depth).map(({ piece }) => piece)
}

/** `path`: on the floor as it is, twice as deep as it is seen. The pieces lie half a body above it. */
export function quarterPieces(trail: SnakeTrail, count: number, path: (back: number) => Spot, sides: Sides): SnakePiece[] {
  const { head, body, tail } = trail
  const lay = layTrail(trail, count, path)
  const rise = body.height / 2
  const seen = ({ x, y }: Spot): Spot => ({ x, y: y / 2 - rise })
  const step = body.front[0] - body.back[0]
  const back = ({ x, y, angle }: TrailPose, by: number): Spot => ({ x: x - Math.cos(angle) * by, y: y - Math.sin(angle) * by })
  const looks = { x: Math.cos(lay.head.angle), y: Math.sin(lay.head.angle) / 2 }
  const long = Math.hypot(looks.x, looks.y)
  const m = side(sides, 0, looks.x / long)
  const top = { x: -looks.y / long * m, y: looks.x / long * m }
  const middle = seen(lay.head)
  const [jx, jy] = [head.back[0] - head.width / 2, head.back[1] - head.height / 2]
  const neck = { x: middle.x + looks.x * jx + top.x * jy, y: middle.y + looks.y * jx + top.y * jy }
  const pieces = lay.bodies.map((pose, i) => {
    const end = back(pose, pose.stretch * step)
    const [front, hind] = [i ? seen(pose) : neck, seen(end)]
    return { depth: half(pose, end).y, piece: laid('body', [(body.front[0] + body.back[0]) / 2, (body.front[1] + body.back[1]) / 2], less(front, hind), step, half(front, hind), sides, i + 2) }
  })
  const end = back(lay.tail, tail.front[0])
  const [front, hind] = [seen(lay.tail), seen(end)]
  pieces.push({ depth: half(lay.tail, end).y, piece: laid('tail', [tail.front[0] / 2, tail.front[1]], less(front, hind), tail.front[0], half(front, hind), sides, 1) })
  return [
    ...pieces.toReversed().sort((a, b) => a.depth - b.depth).map(({ piece }) => piece),
    { id: 'head', pivot: [head.width / 2, head.height / 2], matrix: [looks.x, looks.y, top.x, top.y, middle.x, middle.y] }
  ]
}

/** A snake from the side on a level floor. `turns`: where it turned round, oldest first, and then where the head is. */
export interface Crawler { turns: number[]; look: 1 | -1; /** How far the neck is on its way behind the head since it last turned. */ swing: number }

const neckOf = ({ head }: SnakeTrail): number => head.width / 2 - head.back[0]
export const longestSnake = ({ head, body, tail }: SnakeTrail, count: number): number => head.width / 2 + neckOf({ head } as SnakeTrail) + (body.front[0] - body.back[0]) * count + tail.front[0]

export const crawler = (x: number, long: number): Crawler => ({ turns: [x - long, x], look: 1, swing: Infinity })

export function crawl(trail: SnakeTrail, { turns, look, swing }: Crawler, dx: number, seconds: number): Crawler {
  const neck = neckOf(trail)
  if (!dx) return swing < neck ? { turns, look, swing: swing + neck / SWING_SECONDS * seconds } : { turns, look, swing }
  const x = turns.at(-1)! + dx
  if (dx * look > 0) return { turns: [...turns.slice(0, -1), x], look, swing: swing + Math.abs(dx) }
  // What lies farther back than any snake is long is not needed again.
  return { turns: [...turns.slice(-16), x], look: look === 1 ? -1 : 1, swing: neck - Math.min(swing, neck) + Math.abs(dx) }
}

/** How far back along its way, and then on past the oldest spot. */
export function crawled({ turns }: Crawler, back: number): number {
  for (let i = turns.length - 1; i > 0; i--) {
    const long = Math.abs(turns[i] - turns[i - 1])
    if (back <= long || i === 1) return turns[i] + Math.sign(turns[i - 1] - turns[i]) * back
    back -= long
  }
  return turns[0]
}

/** The floor is at y 0. The body lies on it and folds back under a head that turned round. */
export function sidePieces(trail: SnakeTrail, count: number, snake: Crawler, sides: Sides): SnakePiece[] {
  const { head, body, tail } = trail
  const [neck, step, x] = [neckOf(trail), body.front[0] - body.back[0], snake.turns.at(-1)!]
  const belly = body.front[1] - body.height
  const joints = Array.from({ length: count + 1 }, (_, i): Spot => ({ x: crawled(snake, neck + step * i), y: belly }))
  const under = snake.look * (Math.min(snake.swing / neck, 1) * 2 - 1)
  joints[0] = { x: x + (head.back[0] - head.width / 2) * under, y: head.back[1] - head.height }
  for (let i = 1; i <= count; i++) {
    const [from, to] = [joints[i - 1], joints[i]]
    if (Math.hypot(to.x - from.x, to.y - from.y) <= step) continue
    // Drawn in, never stretched: first down to the floor, the rest of it along.
    const down = clamp(to.y - from.y, -step, step)
    joints[i] = { x: from.x + Math.sign(to.x - from.x) * Math.sqrt(step ** 2 - down ** 2), y: from.y + down }
  }
  const pieces = joints.slice(1).flatMap((hind, i): SnakePiece[] => {
    const line = less(joints[i], hind)
    // One folded shorter than half a px is not drawn.
    return Math.hypot(line.x, line.y) < 0.5 ? [] : [laid('body', [(body.front[0] + body.back[0]) / 2, body.front[1]], line, step, half(joints[i], hind), sides, i + 2)]
  })
  const last = joints[count]
  const aim = less(last, { x: crawled(snake, neck + step * count + tail.front[0]), y: belly })
  const far = Math.hypot(aim.x, aim.y) || 1
  const way = { x: aim.x / far, y: aim.y / far }
  return [
    laid('tail', [tail.front[0] / 2, tail.front[1]], way, 1, { x: last.x - way.x * tail.front[0] / 2, y: last.y - way.y * tail.front[0] / 2 }, sides, 1),
    ...pieces.toReversed(),
    { id: 'head', pivot: [head.width / 2, head.height / 2], matrix: [snake.look, 0, 0, 1, x, -head.height / 2] }
  ]
}
