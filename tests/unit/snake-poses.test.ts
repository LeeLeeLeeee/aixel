import { expect, it } from 'vitest'
import { layTrail, type SnakeTrail } from '../../src/shared/trail'
import poses from '../fixtures/snake-poses.json'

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
