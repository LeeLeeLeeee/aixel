import { expect, it } from 'vitest'
import type { MannequinFit } from '../../src/shared/mannequin'
import { partSilhouettes } from '../../src/shared/mannequinModel'
import { defaultMotions, previewFit } from '../../src/shared/mannequinMotion'
import { projectMotion } from '../../src/shared/motionPoseChecks'
import { motionFootTargets } from '../../src/core/stages/motionDraftPicture'

const views = [
  ['탑뷰', { azimuth: 0, elevation: 50 }],
  ['옆뷰', { azimuth: 270, elevation: 0 }],
  ['쿼터뷰', { azimuth: 315, elevation: 30 }]
] as const satisfies readonly (readonly [string, MannequinFit['view']])[]

for (const [label, view] of views) {
  it.each(['humanoid', 'quadruped'] as const)(`${label} %s · 발의 독립 실루엣과 공통 바닥 이동`, template => {
    const { doc } = defaultMotions(template).find(motion => motion.id === `${template}-walk`)!
    const fit = { ...previewFit(doc, view), ground: { x: 80, y: 80 } }
    const frames = projectMotion(fit, doc, 0)
    const { dy, footTargets } = motionFootTargets(fit, frames, 75)
    expect(dy).toBeLessThan(0)
    for (const [index, frame] of frames.entries()) {
      const masks = partSilhouettes(fit, frame.model, 160, 144)
      for (const [id, foot] of Object.entries(frame.feet)) {
        const last = masks.get(id)!.lastIndexOf(1)
        expect(last).toBeGreaterThanOrEqual(0)
        expect(footTargets[index][id]).toEqual({ x: Math.floor(foot.screen.x), y: Math.floor(last / 160) + dy })
      }
    }
    expect(Math.max(...frames.flatMap((frame, index) => frame.support.map(id => footTargets[index][id].y)))).toBe(75)

    // An entirely airborne cycle cannot trigger the shift, even below the floor.
    const airborne = frames.map(frame => ({ ...frame, support: [] }))
    expect(motionFootTargets(fit, airborne, 75).dy).toBe(0)
  })
}
