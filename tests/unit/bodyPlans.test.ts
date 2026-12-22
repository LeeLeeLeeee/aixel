import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BODY_EXAMPLES, bodyPlan, bodyPlanFor, readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import { guidePng } from '../../src/core/methods/pixel/mannequin'
import { defaultView, type MannequinFit } from '../../src/shared/mannequin'
import { fitWithin, guideColor, partMask, posedModel, surfaceDepth } from '../../src/shared/mannequinModel'

/** A fit of a plan at its defaults within the box 8–88 × 20–84 of a 96 canvas. */
export function fitOf(template: string, templateVersion: number, view = defaultView('side', 'e'), body: Record<string, number> = {}): MannequinFit {
  const fit: MannequinFit = { template, templateVersion, body, joints: {}, extras: [], rest: {}, view, scale: 40, ground: { x: 48, y: 90 } }
  return { ...fit, ...fitWithin(fit, { left: 8, top: 20, right: 88, bottom: 84 }) }
}

describe('M11b 몸 틀: 새 몸', () => {
  registerBodyPlans(BODY_EXAMPLES.map((e) => readBodyPlan({ ...e.plan, id: `ex-${e.id}`, version: 1 }, e.id)))

  it('W133: 부위가 닿는 범위만 훑은 마스크는 모든 칸을 훑은 것과 같다', () => {
    for (const id of ['humanoid', 'quadruped', 'fish', 'vehicle', ...BODY_EXAMPLES.map((e) => `ex-${e.id}`)]) {
      for (const view of [defaultView('side', 'e'), defaultView('quarter', 'se'), defaultView('quarter', 'ne')]) {
        const fit = fitOf(id, 1, view)
        // Partly past the canvas as well.
        for (const ground of [fit.ground, { x: 10, y: 60 }]) {
          const placed = { ...fit, ground }
          const model = posedModel(placed)
          const depth = surfaceDepth(placed, model, 96)
          const cells = partMask(placed, model, 96, 96).cells
          const wrong = cells.findIndex((cell, i) => (cell > 0) !== model.parts.some((part) => depth(part.id, i) < Infinity))
          expect(wrong, `${id} ${view.azimuth} ${ground.x}`).toBe(-1)
        }
      }
    }
  })

  it('내장 물고기와 탈것, 여섯 예시가 읽히고 모형과 마스크가 된다', async () => {
    const shots = process.env.AIXEL_M11B_SHOTS
    if (shots) await mkdir(shots, { recursive: true })
    for (const id of ['fish', 'vehicle', ...BODY_EXAMPLES.map((e) => `ex-${e.id}`)]) {
      const plan = bodyPlan(id, 1)!
      expect(plan, id).not.toBeNull()
      const shown = new Set<number>()
      for (const view of [defaultView('side', 'e'), defaultView('quarter', 'se'), defaultView('quarter', 'ne'), defaultView('quarter', 'sw')]) {
        const fit = fitOf(id, 1, view)
        const model = posedModel(fit)
        expect(model.parts.length).toBe(plan.parts.length)
        if (shots) await writeFile(join(shots, `${id}-${view.azimuth}-1x.png`), guidePng(fit, fit.rest, 96, 96, { joints: true, zoom: 1 }))
        const cells = new Set(partMask(fit, model, 96, 96).cells)
        cells.delete(0)
        // The far side hides behind the near one from the side; still a good share shows from each view.
        expect(cells.size, `${id} ${view.azimuth}`).toBeGreaterThanOrEqual(plan.parts.length * 0.4)
        for (const c of cells) shown.add(c)
      }
      // Every part shows from at least one of the four views.
      expect(shown.size, id).toBe(plan.parts.length)
    }
  })

  it('부위가 20개를 넘으면 부위마다 다른 색', () => {
    const dragon = bodyPlanFor({ template: 'ex-dragon', templateVersion: 1 })
    expect(dragon.parts.length).toBeGreaterThan(20)
    const colors = dragon.parts.map((_, i) => guideColor(i, dragon.parts.length))
    expect(new Set(colors).size).toBe(dragon.parts.length)
    // Up to 20 parts keep the fixed colours (the built-in plans' guides stay as they were).
    expect(guideColor(3, 16)).toBe('#5aa9e6')
  })
})
