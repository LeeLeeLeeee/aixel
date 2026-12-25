import { expect, it } from 'vitest'
import { layTrail, type SnakeTrail } from '../../src/shared/trail'
import { crawl, crawler, quarterPieces, sidePieces, type Sides } from '../../src/renderer/workspace/assets/trail/snakePieces'
import poses from '../fixtures/snake-poses.json'
import slanted from '../fixtures/snake-poses-quarter.json'
import level from '../fixtures/snake-poses-side.json'

// Workbench app/tests/fixtures/snake-poses.json, filtered to turned === null.
// The closed preview path has no reversals. Sample its distances in source pixels.
function behind(way: number[][], distance: number) {
  for (let i = way.length - 1; i > 0; i--) {
    const [x, y] = way[i]
    const [px, py] = way[i - 1]
    const length = Math.hypot(px - x, py - y)
    if (distance <= length) return { x: x + (px - x) * distance / length, y: y + (py - y) * distance / length }
    distance -= length
  }
  throw new Error('길이 꼬리까지 닿지 않습니다')
}

it.each(poses)('Godot과 같은 머리 방향과 마디 연결점 #%#', ({ trail, count, scale, way, pose }) => {
  const path = way.map(([x, y]) => [x / scale, y / scale])
  const result = layTrail(trail as SnakeTrail, count, back => behind(path, back))
  const angle = (value: number, target: number) => {
    expect(Math.cos(value)).toBeCloseTo(Math.cos(target), 4)
    expect(Math.sin(value)).toBeCloseTo(Math.sin(target), 4)
  }
  angle(result.head.angle, pose.head)
  const [joint, direction] = pose.tail as [number[], number]
  angle(result.tail.angle, direction)
  const length = trail.body.front[0] - trail.body.back[0]
  const check = (x: number, y: number, [px, py]: number[]) => expect(Math.hypot(x * scale - px, y * scale - py)).toBeLessThan(0.01)
  check(result.tail.x, result.tail.y, joint)
  result.bodies.forEach(({ x, y, angle, stretch }, i) => {
    const [front, back] = pose.bodies[i]
    check(x, y, front)
    check(x - Math.cos(angle) * length * stretch, y - Math.sin(angle) * length * stretch, back)
  })
})

// Workbench app/tests/fixtures/snake-poses-quarter.json, the walks with no push and no turn straight back.
it.each([['along both cell lines', 17], ['round and pushed', 11]] as const)('쿼터뷰에서 Godot과 같은 머리와 마디: %s', (name, until) => {
  const { start, look, every, moves, poses: wanted } = slanted.find((one) => one.name === name)!
  const trail = poses[0].trail as SnakeTrail
  // Before its start it lies straight back.
  const way = [[start[0] - look[0] * 999, start[1] * 2], [start[0], start[1] * 2]]
  const sides: Sides = []
  let [ticks, seen] = [0, 0]
  for (const { step, ticks: many } of moves) for (let i = 0; i < many && ticks / every < until; i++) {
    const [x, y] = way.at(-1)!
    way.push([x + step[0], y + step[1] * 2])
    const pieces = quarterPieces(trail, trail.count, (back) => behind(way, back), sides)
    if (++ticks % every) continue
    const pose = wanted[ticks / every - 1]
    const near = (a: number[], b: number[], what: string): void => expect(Math.hypot(a[0] - b[0], a[1] - b[1]), `${ticks}틱 ${what}`).toBeLessThan(0.01)
    const head = pieces.at(-1)!.matrix
    // The way it lay before the start is not the game's: it had none.
    if (ticks * Math.hypot(step[0], step[1] * 2) < 14) continue
    near([head[4], head[5]], pose.head[0], '머리')
    near([head[0], head[1]], pose.head[1], '머리 가로')
    near([head[2], head[3]], pose.head[2], '머리 세로')
    // From the head back; the pieces come sorted by depth, so each is found by its own middle.
    for (const piece of pose.pieces.slice(0, -1)) {
      if (!piece) continue
      const [front, back] = piece as [number[], number[], number, number]
      const middle = [(front[0] + back[0]) / 2, (front[1] + back[1]) / 2]
      const mine = pieces.filter(({ id }) => id === 'body').toSorted((a, b) => Math.hypot(a.matrix[4] - middle[0], a.matrix[5] - middle[1]) - Math.hypot(b.matrix[4] - middle[0], b.matrix[5] - middle[1]))[0].matrix
      near([mine[4] + mine[0] * 8, mine[5] + mine[1] * 8], front, '앞 연결점')
      near([mine[4] - mine[0] * 8, mine[5] - mine[1] * 8], back, '뒤 연결점')
      seen++
    }
  }
  expect(seen).toBeGreaterThan(20)
})

// Workbench app/tests/fixtures/snake-poses-side.json, the walks on a level floor with no push.
it.each(level.filter(({ name }) => name === '걷기와 돌기').map((one) => [one.scale, one] as const))('옆뷰에서 Godot과 같은 머리와 마디: %s배', (scale, { trail: made, start, every, moves, poses: wanted }) => {
  const trail = made as SnakeTrail
  let snake = crawler(start[0] / scale, 999)
  let ticks = 0
  let seen = 0
  for (const { step, face, walked, ticks: many } of moves.slice(0, 6)) for (let i = 0; i < many; i++) {
    // The game also turns one that stands to what it looks at; the preview has nothing to look at.
    if (!walked && face * snake.look < 0) snake = { turns: [...snake.turns, snake.turns.at(-1)!], look: -snake.look as 1 | -1, swing: 14 - Math.min(snake.swing, 14) }
    snake = crawl(trail, snake, step[0] / scale, 1 / 60)
    if (++ticks % every) continue
    const pose = wanted[ticks / every - 1]
    const near = (x: number, y: number, [px, py]: number[], what: string): void => expect(Math.hypot(x * scale - px, y * scale + start[1] - py), `${ticks}틱 ${what}`).toBeLessThan(0.02)
    const pieces = sidePieces(trail, trail.count, snake, [])
    const head = pieces.at(-1)!.matrix
    near(head[4], 0, pose.at, '머리')
    expect(head[0]).toBe(pose.side)
    const bodies = pieces.filter(({ id }) => id === 'body').toReversed()
    const drawn = pose.bodies.filter(([[ax, ay], [bx, by]]) => Math.hypot(ax - bx, ay - by) >= 0.5 * scale)
    expect(bodies).toHaveLength(drawn.length)
    bodies.forEach(({ matrix: [a, b, , , x, y] }, at) => {
      near(x + a * 8, y + b * 8, drawn[at][0], `마디 ${at} 앞`)
      near(x - a * 8, y - b * 8, drawn[at][1], `마디 ${at} 뒤`)
      seen++
    })
    const [joint, angle] = pose.tail as [number[], number]
    const { matrix: [a, b, , , x, y] } = pieces[0]
    near(x + a * 9, y + b * 9, joint, '꼬리')
    expect(Math.abs(Math.sin((Math.atan2(b, a) - angle) / 2))).toBeLessThan(0.001)
  }
  expect(seen).toBeGreaterThan(200)
})
