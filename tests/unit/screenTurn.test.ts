import { describe, expect, it } from 'vitest'
import { Vector3 } from 'three'
import { bodyPlanFor } from '../../src/shared/bodyPlan'
import { rootAngles, type MannequinFit, type MannequinPose } from '../../src/shared/mannequin'
import { screenTurn, turnedBy } from '../../src/shared/mannequinHandles'
import { cameraFor, posedModel } from '../../src/shared/mannequinModel'

const base = { template: 'humanoid', templateVersion: 1, body: {}, joints: {}, rest: {}, scale: 40, ground: { x: 32, y: 60 } } as const
const view = (azimuth: number, elevation = 0): MannequinFit => ({ ...base, view: { azimuth, elevation } }) as MannequinFit
const [front, left, right] = [view(0), view(90), view(270)]
const template = bodyPlanFor(front)

/** 화면에서 본 팔다리의 방향(위에서 시계 방향). */
function limb(fit: MannequinFit, pose: MannequinPose, part: string | null, flip: boolean): number {
  const model = posedModel(fit, pose)
  const id = part ?? template.parts.find((p) => !p.parent)!.id
  const world = model.world.get(id)!
  const tip = part ? model.parts.find((p) => p.id === part)!.tip.clone() : new Vector3(0, 1, 0)
  const to = tip.applyMatrix4(world).sub(new Vector3().setFromMatrixPosition(world))
  const { r, u } = cameraFor(fit.view)
  return Math.atan2(to.dot(r) * (flip ? -1 : 1), to.dot(u)) * 180 / Math.PI
}
const apart = (a: number, b: number): number => ((a - b) % 360 + 540) % 360 - 180

describe('W232 screenTurn', () => {
  const poses: MannequinPose[] = [{}, { 'arm_l_up.raise': 35, 'arm_r_up.raise': -20, 'arm_l_up.spread': 25, 'arm_r_up.spread': 25, 'arm_l_lo.bend': 40, 'arm_r_lo.bend': 40, 'leg_l_up.raise': 30, 'root.pitch': 10 }]
  for (const flip of [false, true]) for (const azimuth of [0, 45, 90, 135, 180, 225, 270, 315]) for (const elevation of [0, 30, 50]) {
    it(`보는 방향 ${azimuth}° · 높이 ${elevation}°${flip ? ' · 거울' : ''}: 손잡이는 팔다리 쪽에 있고 같은 쪽으로 돈다`, () => {
      const fit = view(azimuth, elevation)
      let seen = 0
      for (const pose of poses) for (const part of [null, ...template.parts.filter((p) => p.parent).map((p) => p.id)]) {
        const angles = part ? template.parts.find((p) => p.id === part)!.angles : rootAngles()
        for (const { name } of angles) {
          const turn = screenTurn(fit, posedModel(fit, pose), pose, part, name, flip)
          if (!turn) continue
          seen++
          const key = `${part ?? 'root'}.${name}`
          for (const by of [-40, 0, 25]) {
            const changed = { ...pose, [key]: (pose[key] ?? 0) + by }
            const at = limb(fit, changed, part, flip)
            expect(Math.abs(apart(turn.at(by), at)), key).toBeLessThan(0.01)
            // 끄는 동안 고리와 눈금이 바뀌지 않고, 도는 쪽도 그대로다.
            expect(screenTurn(fit, posedModel(fit, changed), changed, part, name, flip)?.way, key).toBe(turn.way)
            expect(Math.sign(apart(turn.at(by + 4), at)), key).toBe(turn.way)
          }
          // 화면에서 30° 끌면 팔다리도 화면에서 30° 돈다.
          for (const turned of [30, -30]) expect(Math.abs(apart(turn.at(turnedBy(turn, turned, -170, 170)), turn.at(0) + turned)), key).toBeLessThan(0.1)
        }
      }
      expect(seen).toBeGreaterThan(0)
    })
  }

  it('옆모습의 앞으로 들기와 정면의 옆으로 벌리기는 좌우 팔 모두 화면에서 돌고, 서로 바뀐 방향에서는 눈금이다', () => {
    const turn = (fit: MannequinFit, part: string, name: string) => screenTurn(fit, posedModel(fit, {}), {}, part, name)
    for (const part of ['arm_l_up', 'arm_r_up']) {
      expect(turn(left, part, 'raise')).not.toBeNull()
      expect(turn(right, part, 'raise')!.way).toBe(-turn(left, part, 'raise')!.way)
      expect(turn(front, part, 'spread')).not.toBeNull()
      expect(turn(view(0, 50), part, 'spread')).not.toBeNull()
      expect(turn(view(0, 50), part, 'raise')).toBeNull()
      // 기본 자세가 팔을 뒤로 19° 둔 캐릭터도 같다.
      const back = { 'arm_l_up.raise': -19, 'arm_r_up.raise': -19 }
      expect(screenTurn(view(0, 50), posedModel(view(0, 50), back), back, part, 'spread')).not.toBeNull()
      expect(turn(front, part, 'raise')).toBeNull()
      expect(turn(left, part, 'spread')).toBeNull()
    }
    expect(turn(front, 'arm_l_up', 'spread')!.way).toBe(-turn(front, 'arm_r_up', 'spread')!.way)
  })
})
