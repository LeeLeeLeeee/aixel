import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decodePng, pixelAt, type Rgba } from '../../src/core/png'
import { cutsOutside, drawPoses, measurePose, posePlacer } from '../../src/core/stages/poseSheet'
import { registerBodyPlans } from '../../src/shared/bodyPlan'
import type { MannequinFit, MannequinTemplate } from '../../src/shared/mannequin'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { posedModel } from '../../src/shared/mannequinModel'
import { projectMotion } from '../../src/shared/motionPoseChecks'
import type { PlanPose, PoseSize } from '../../src/shared/motionPlan'

/** The 모형 and pictures of real characters: W129's hunter, knight, gorilla and bat, W131's, and lab-motion's 라온, 달이, 돌쇠. */
const folder = join(__dirname, '../fixtures/w133-pose')
const picture = (name: string): Rgba => decodePng(readFileSync(join(folder, `${name}.png`)))
interface Character { fit: MannequinFit; base: string; views: Record<string, { fit: MannequinFit; size: PoseSize | null }>; plan?: MannequinTemplate; roll?: MotionDoc; own?: { pose: PlanPose; doc: MotionDoc } }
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

/** Whether anything is painted on the sheet cell's edge, and its lowest painted row. */
function edges({ width, height, data }: Rgba): { cut: boolean; bottom: number } {
  let cut = false, bottom = 0
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!data[(y * width + x) * 4 + 3]) continue
    cut ||= x === 0 || y === 0 || x === width - 1 || y === height - 1
    bottom = y
  }
  return { cut, bottom }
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

  it('치켜든 팔이 위로 나가면 발 줄은 그대로 두고 모든 컷을 같은 크기로 줄인다', () => {
    const { own } = characters.gorilla264
    // A quarter of its 480×288 picture: the same shapes, drawn sooner.
    const { fit, floor } = own!.pose
    const pose: PlanPose = { ...own!.pose, floor: (floor + 1) / 4 - 1, fit: { ...fit, scale: fit.scale / 4, ground: { x: fit.ground.x / 4, y: fit.ground.y / 4 } } }
    const canvas = { width: 120, height: 72 }
    const frames = projectMotion(pose.fit, own!.doc, pose.amount)
    const shown = drawPoses(pose, frames, canvas).map(edges)
    expect(shown.map(({ cut }) => cut)).toEqual([false, false, false, false])
    // Within one canvas cell (8 sheet dots).
    expect(Math.max(...shown.map(({ bottom }) => bottom)) - Math.min(...shown.map(({ bottom }) => bottom))).toBeLessThan(8)
    const place = posePlacer(pose, frames, canvas)
    expect(new Set(frames.map((_, cut) => place(cut, 'torso').scale)).size).toBe(1)
    expect(place(0, 'torso').scale / pose.fit.scale).toBeGreaterThan(0.95)
    // The picture cannot hold it at its real size either: said before the AI is asked.
    expect(cutsOutside(pose, frames, canvas)).toEqual([false, true, false, false])
  })

  it('뜬 컷은 크기를 바꾸지 않고 칸 안으로 옮긴다', () => {
    const { own } = characters.bat14
    const canvas = { width: 32, height: 24 }
    const frames = projectMotion(own!.pose.fit, own!.doc, own!.pose.amount)
    expect(drawPoses(own!.pose, frames, canvas).map((image) => edges(image).cut)).toEqual([false, false])
    const place = posePlacer(own!.pose, frames, canvas)
    const [up, down] = frames.map((_, cut) => place(cut, 'body'))
    expect([up.scale, down.scale]).toEqual([own!.pose.fit.scale, own!.pose.fit.scale])
    // Moved together first, so the body does not jump between the cuts more than it has to.
    expect(Math.abs(up.ground.y - down.ground.y)).toBeLessThan(5)
    expect(cutsOutside(own!.pose, frames, canvas)).toEqual([false, false])
  })

  it('선 사람은 전과 같은 비율로 잰다', () => {
    for (const [name, dirs] of Object.entries({ sprout48: ['s', 'e', 'n'], raon: ['s', 'e'], dal: ['s', 'n'], dol: ['s'] })) {
      for (const dir of dirs) expect(measured(name, dir), `${name} ${dir}`).toEqual(characters[name].views[dir].size)
    }
  })
})
