import { expect, it } from 'vitest'
import type { WalkTrail } from '../../src/shared/trail'
import { gaitOf, standing, stepWalker, turnRound, walkerLegs, type Gait } from '../../src/renderer/workspace/assets/trail/walkGait'
import { bodyTurn, flat, legOrder, seen } from '../../src/shared/trailStand'
import type { AssetViewpoint } from '../../src/shared/mannequin'
import poses from '../fixtures/walk-poses.json'
import quarter from '../fixtures/walk-poses-quarter.json'
import side from '../fixtures/walk-poses-side.json'

// Workbench app/tests/fixtures/walk-poses.json, walk-poses-quarter.json and walk-poses-side.json, made by Godot. The preview's floor is open and the body only walks or
// stands, so the cases with a push, a turn on the spot or a closed cell are Godot's and the Workbench's.
const still = (step: number[]): boolean => !step[0] && !step[1]
type Case = Pick<(typeof poses)[number], 'blocked' | 'moves'>
const alone = ({ blocked, moves }: Case): boolean => !blocked.length && moves.every(({ step, walked, face }) => walked || (still(step) && still(face)))
const mine = poses.filter(alone)
const slanted = quarter.filter(alone)

/** The preview steps in source px; the game's px here, so its 0.01 px of slack in a stretched leg is the same. */
function scaled(gait: Gait, by: number): Gait {
  const spot = ({ x, y }: { x: number; y: number }) => ({ x: x * by, y: y * by })
  const { legs, lengths, stride, radius, rise, unit } = gait
  return {
    ...gait, legs: legs.map((leg) => ({ ...leg, hip: spot(leg.hip), home: spot(leg.home) })),
    lengths: [lengths[0] * by, lengths[1] * by], stride: stride * by, radius: radius * by, rise: rise * by, unit: unit * by
  }
}

it('걷기만 하는 경우가 다리 수마다 있다', () => {
  expect(new Set(mine.map(({ trail }) => trail.count))).toEqual(new Set([2, 4, 6, 8]))
  expect(mine.length).toBeGreaterThanOrEqual(10)
  expect(new Set(slanted.map(({ trail }) => trail.count))).toEqual(new Set([2, 4, 6, 8]))
  expect(slanted.length).toBeGreaterThanOrEqual(7)
})

it.each(slanted.map((one) => [one.name, one] as const))('쿼터뷰에서 Godot과 같은 높이, 발, 무릎과 앞뒤 순서: %s', (_name, one) => {
  const camera: AssetViewpoint = 'quarter'
  const gait = scaled(gaitOf(one.trail as WalkTrail, camera), one.scale)
  let walker = standing(gait, flat({ x: one.start[0], y: one.start[1] }, camera), one.look)
  const near = ({ x, y }: { x: number; y: number }, [px, py]: number[], what: string): void => expect(Math.hypot(x - px, y - py), what).toBeLessThan(0.01)
  let ticks = 0
  for (const { step, ticks: many } of one.moves) for (let i = 0; i < many; i++) {
    walker = stepWalker(gait, walker, flat({ x: step[0], y: step[1] }, camera))
    if (++ticks % one.every) continue
    const pose = one.poses[ticks / one.every - 1]
    const at = `${ticks}틱`
    near(seen(walker.at, camera), pose.at, `${at} 몸`)
    expect(gait.rise).toBeCloseTo(pose.rise, 3)
    expect(Math.abs(Math.sin((bodyTurn(camera, walker) - pose.turn) / 2)), `${at} 기울기`).toBeLessThan(0.001)
    expect([walker.flip, walker.group, walker.up], at).toEqual([pose.mirror, pose.group, pose.stepping])
    const { behind, before } = legOrder(gait, walker)
    expect([...behind, -1, ...before], `${at} 순서`).toEqual(pose.order)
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

const level = side.filter(({ rows, moves }) => new Set(rows.slice(0, -1).join('')).size === 1 && moves.every(({ floor }) => floor))
it('옆뷰 비교에는 다리 2·4·6·8개를 옆에서 그린 것과 위에서 그린 것이 다 있다', () => {
  expect(level.map(({ trail }) => trail.count)).toEqual([2, 4, 6, 8, 2, 4, 6, 8])
})

it.each(level.map((one) => [one.name, one] as const))('옆뷰에서 Godot과 같은 높이, 발, 무릎과 돌기: %s', (_name, one) => {
  const gait = scaled(gaitOf(one.trail as WalkTrail, 'side'), one.scale)
  let walker = standing(gait, { x: one.start[0], y: one.start[1] }, one.look === 1 ? 0 : Math.PI)
  const near = ({ x, y }: { x: number; y: number }, [px, py]: number[], what: string): void => expect(Math.hypot(x - px, y - py), what).toBeLessThan(0.01)
  let ticks = 0
  for (const { step, face, walked, ticks: many } of one.moves) for (let i = 0; i < many; i++) {
    // The game also turns one that stands to what it looks at; the preview has nothing to look at.
    if (!walked && face * walker.flip < 0) turnRound(walker)
    walker = stepWalker(gait, walker, { x: step[0], y: step[1] })
    if (++ticks % one.every) continue
    const pose = one.poses[ticks / one.every - 1]
    const at = `${ticks}틱`
    near({ x: walker.at.x, y: walker.at.y - gait.rise }, pose.middle, `${at} 몸`)
    expect([walker.flip, walker.group, walker.up], at).toEqual([pose.side, pose.group, pose.stepping])
    walker.feet.forEach((foot, leg) => near(foot, pose.feet[leg], `${at} 발 ${leg}`))
    walkerLegs(gait, walker).forEach(({ hip, knee, foot, side: bend }, leg) => {
      const [h, k, f, s] = pose.legs[leg] as [number[], number[], number[], number]
      near(hip, h, `${at} 엉덩이 ${leg}`)
      near(knee, k, `${at} 무릎 ${leg}`)
      near(foot, f, `${at} 그린 발 ${leg}`)
      expect(bend, `${at} 굽힘 ${leg}`).toBe(s)
    })
  }
})
