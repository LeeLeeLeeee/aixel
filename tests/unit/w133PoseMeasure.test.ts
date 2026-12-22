import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decodePng, pixelAt, type Rgba } from '../../src/core/png'
import { drawPoses, measurePose } from '../../src/core/stages/poseSheet'
import { registerBodyPlans } from '../../src/shared/bodyPlan'
import type { MannequinFit, MannequinTemplate } from '../../src/shared/mannequin'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { posedModel } from '../../src/shared/mannequinModel'
import { projectMotion } from '../../src/shared/motionPoseChecks'
import type { PlanPose, PoseSize } from '../../src/shared/motionPlan'

/** The 모형 and pictures of real characters: W129's hunter, knight, gorilla and bat, W131's, and lab-motion's 라온, 달이, 돌쇠. */
const folder = join(__dirname, '../fixtures/w133-pose')
const picture = (name: string): Rgba => decodePng(readFileSync(join(folder, `${name}.png`)))
interface Character { fit: MannequinFit; base: string; views: Record<string, { fit: MannequinFit; size: PoseSize | null }>; plan?: MannequinTemplate; roll?: MotionDoc }
const characters = JSON.parse(readFileSync(join(folder, 'poses.json'), 'utf8')) as Record<string, Character>
const measured = (name: string, dir: string): PoseSize | undefined => {
  const { fit, base, views } = characters[name]
  return measurePose({ fit, picture: picture(`${name}-${base}`) }, views[dir].fit, picture(`${name}-${dir}`))
}

/** Separate painted pieces on the sheet cell, and whether any reaches its edge. */
function pieces(image: Rgba): { count: number; cut: boolean } {
  const { width, height } = image
  const seen = new Uint8Array(width * height)
  let count = 0, cut = false
  for (let start = 0; start < seen.length; start++) {
    if (seen[start] || !pixelAt(image, start % width, Math.floor(start / width))) continue
    count++
    const queue = [start]
    seen[start] = 1
    while (queue.length) {
      const at = queue.pop()!
      const x = at % width, y = Math.floor(at / width)
      cut ||= x === 0 || y === 0 || x === width - 1 || y === height - 1
      for (const [a, b] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        const next = b * width + a
        if (a < 0 || b < 0 || a >= width || b >= height || seen[next] || !pixelAt(image, a, b)) continue
        seen[next] = 1
        queue.push(next)
      }
    }
  }
  return { count, cut }
}

describe('W133 모형 시트의 비율 재기', () => {
  beforeAll(() => registerBodyPlans(Object.values(characters).flatMap(({ plan }) => plan ? [plan] : [])))
  afterAll(() => registerBodyPlans([]))

  it.each([['gorilla264', '엎드려 네 발로 버틴 사람 틀'], ['bat14', '날개 달린 몸'], ['hunter28', '비율이 맞지 않는 옆모습'], ['knight100', '비율이 맞지 않는 옆모습']])('%s: %s은 재지 않고 맞춘 모형을 그대로 그린다', (name) => {
    expect(measured(name, 'e')).toBeUndefined()
    const image = picture(`${name}-e`)
    const { fit } = characters[name].views.e
    const model = posedModel(fit)
    const pose: PlanPose = { motionId: 'm', version: 1, fit, amount: 1, support: {}, floor: Math.round(fit.ground.y) - 1 }
    const [cell] = drawPoses(pose, [{ model, support: [] } as unknown as Parameters<typeof drawPoses>[1][number]], image)
    expect(pieces(cell)).toEqual({ count: 1, cut: false })
  }, 60_000)

  it('구르며 옆으로 나가는 컷도 몸 전체가 칸 안에 보인다', () => {
    const { views: { e: { fit } }, roll } = characters.hunter28
    const pose: PlanPose = { motionId: 'm', version: 1, fit, amount: 0, support: {}, floor: 30 }
    const cells = drawPoses(pose, projectMotion(fit, roll!, 0), { width: 32, height: 32 })
    expect(cells.map(pieces)).toEqual(cells.map(() => ({ count: 1, cut: false })))
  })

  it('선 사람은 전과 같은 비율로 잰다', () => {
    for (const [name, dirs] of Object.entries({ sprout48: ['s', 'e', 'n'], raon: ['s', 'e'], dal: ['s', 'n'], dol: ['s'] })) {
      for (const dir of dirs) expect(measured(name, dir), `${name} ${dir}`).toEqual(characters[name].views[dir].size)
    }
  })
})
