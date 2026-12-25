import { expect, it } from 'vitest'
import type { WalkTrail } from '../../src/shared/trail'
import { gaitOf, standing, stepWalker, walkerLegs, type Gait } from '../../src/renderer/workspace/assets/trail/walkGait'
import poses from '../fixtures/walk-poses.json'

// Workbench app/tests/fixtures/walk-poses.json, made by Godot. The preview's floor is open and the body only walks or
// stands, so the cases with a push, a turn on the spot or a closed cell are Godot's and the Workbench's.
const still = (step: number[]): boolean => !step[0] && !step[1]
const mine = poses.filter(({ blocked, moves }) => !blocked.length && moves.every(({ step, walked, face }) => walked || (still(step) && still(face))))

/** The preview steps in source px; the game's px here, so its 0.01 px of slack in a stretched leg is the same. */
function scaled({ legs, lengths, stride, limit, radius }: Gait, by: number): Gait {
  const spot = ({ x, y }: { x: number; y: number }) => ({ x: x * by, y: y * by })
  return {
    legs: legs.map((leg) => ({ ...leg, hip: spot(leg.hip), home: spot(leg.home) })),
    lengths: [lengths[0] * by, lengths[1] * by], stride: stride * by, limit: limit * by, radius: radius * by
  }
}

it('걷기만 하는 경우가 다리 수마다 있다', () => {
  expect(new Set(mine.map(({ trail }) => trail.count))).toEqual(new Set([2, 4, 6, 8]))
  expect(mine.length).toBeGreaterThanOrEqual(10)
})

it.each(mine.map((one) => [one.name, one] as const))('Godot과 같은 발, 무릎과 방향: %s', (_name, { trail, scale, look, start, moves, every, poses: wanted }) => {
  const gait = scaled(gaitOf(trail as WalkTrail), scale)
  let walker = standing(gait, { x: start[0], y: start[1] }, look)
  const near = ({ x, y }: { x: number; y: number }, [px, py]: number[], what: string): void =>
    expect(Math.hypot(x - px, y - py), what).toBeLessThan(0.01)
  let ticks = 0
  for (const { step, ticks: many } of moves) for (let i = 0; i < many; i++) {
    walker = stepWalker(gait, walker, { x: step[0], y: step[1] })
    if (++ticks % every) continue
    const pose = wanted[ticks / every - 1]
    const at = `${ticks}틱`
    near(walker.at, pose.at, `${at} 몸`)
    expect(Math.hypot(Math.cos(walker.angle) - Math.cos(pose.angle), Math.sin(walker.angle) - Math.sin(pose.angle)), `${at} 방향`).toBeLessThan(0.001)
    expect([walker.flip, walker.group, walker.up], at).toEqual([pose.mirror, pose.group, pose.stepping])
    walker.feet.forEach((foot, leg) => near(foot, pose.feet[leg], `${at} 발 ${leg}`))
    walkerLegs(gait, walker).forEach(({ hip, knee, foot, side }, leg) => {
      const [h, k, f, s] = pose.legs[leg] as [number[], number[], number[], number]
      near(hip, h, `${at} 엉덩이 ${leg}`)
      near(knee, k, `${at} 무릎 ${leg}`)
      near(foot, f, `${at} 그린 발 ${leg}`)
      expect(side, `${at} 굽힘 ${leg}`).toBe(s)
    })
  }
})
