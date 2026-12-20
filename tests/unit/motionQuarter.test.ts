import { expect, it } from 'vitest'
import sample from '../fixtures/motion-polish/quarter.json'
import { fitFacing, type MannequinFit } from '../../src/shared/mannequin'
import { motionFit } from '../../src/shared/bodyMotion'
import { projectJoints } from '../../src/shared/mannequinModel'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { projectMotion } from '../../src/shared/motionPoseChecks'
import { blankImage, pixelAt, setPixel } from '../../src/core/png'
import { motionAnchors } from '../../src/core/stages/motionPolishPlan'
import { motionResultChecks } from '../../src/core/stages/motionResultChecks'
import { applyDepthShade } from '../../src/core/methods/pixel/depthShade'

for (const { dir, dy, pivot, cuts, arm } of sample.directions) {
  it(`8차 ${dir} · 바닥 보정은 디딘 발목에만 적용하고 실제 골반과 투영을 따로 검사한다`, () => {
    const fit = fitFacing(motionFit(sample.fit as MannequinFit, 't'), 'se', dir === 'se' ? 'se' : 'ne')
    const frames = projectMotion(fit, sample.doc as MotionDoc, 0)
    expect(dy).toBe(-3)
    for (const { pose } of frames) {
      expect(pose).toMatchObject({ 'arm_l_up.spread': 0, 'arm_r_up.spread': 0, 'leg_l_up.spread': 8, 'leg_r_up.spread': 6 })
    }
    for (const [i, { model, support }] of frames.entries()) {
      const { pelvis: [x, y], ankles } = cuts[i]
      const image = blankImage(64, 64)
      setPixel(image, x, y, '#643149')
      const part = { id: 'pelvis', bone: 'pelvis', image }
      const place = { ...part, partId: part.id, shapeId: 'base', pivot, x: x - pivot.x, y: y - pivot.y, z: 0, swap: {} }
      const targets = motionAnchors(projectJoints(fit, model), part.id, support, dy, place)
      expect(targets.anchors).toEqual([{ x, y }, ...ankles])
      expect(targets.projected).toEqual({ x, y })
      const measure = (projected: typeof targets.projected) => motionResultChecks([part],
        { ...targets, projected, feet: {}, support: [] }, image, ['#643149'])
      expect(measure(targets.projected).checks['골반 투영']).toBe(0)
      const wrong = measure({ x, y: y + dy })
      expect(wrong.checks.중심).toBe(0)
      expect(wrong.checks['골반 투영']).toBe(1)
    }
  })
  it(`8차 ${dir} · 왼쪽 아래팔의 노랑을 연두로 바꾸지 않는다`, () => {
    const image = blankImage(3, 1)
    for (const x of [0, 1, 2]) setPixel(image, x, 0, '#ffce73')
    const skipped = applyDepthShade(image, new Set(['arm_l_lo']), ['arm_l_lo', 'arm_l_lo', 'arm_l_lo'],
      new Map(), [], i => i === 0 ? arm : i === 1 ? ['#ffce73', '#86bf81'] : ['#ffce73', '#86bf81', '#e78a49'])
    const expected = dir === 'se' ? '#ffce73' : '#e78a49'
    expect([0, 1, 2].map(x => pixelAt(image, x, 0))).toEqual([expected, '#ffce73', '#e78a49'])
    expect(skipped).toBe(dir === 'se' ? 2 : 1)
  })
}
