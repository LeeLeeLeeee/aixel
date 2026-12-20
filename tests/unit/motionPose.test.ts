import { describe, expect, it } from 'vitest'
import { defaultView } from '../../src/shared/mannequin'
import { posedModel, cameraFor, toScreen } from '../../src/shared/mannequinModel'
import { previewFit } from '../../src/shared/mannequinMotion'
import { templateMotion, templatesFor } from '../../src/shared/motionTemplates'
import { projectMotion, visibleChecks } from '../../src/shared/motionPoseChecks'
import { footContact, lockFeet } from '../../src/shared/footLock'
import { blankImage, setPixel, pixelAt } from '../../src/core/png'
import { applyDepthShade, depthShade } from '../../src/core/methods/pixel/depthShade'

const fit = { ...previewFit({ template: 'humanoid', templateVersion: 1 }, defaultView('side', 'e')),
  rest: {'leg_l_up.spread': 2, 'leg_r_up.spread': 2, 'arm_l_up.spread': 2, 'arm_r_up.spread': 2, 'arm_l_up.raise': -19, 'arm_l_lo.bend': 77, 'arm_r_up.raise': -19, 'arm_r_lo.bend': 77, 'arm_l_up.twist': -36, 'arm_r_up.twist': -36},
  body: { head: 0.26, shoulder: 0.29, torso: 0.32, leg: 0.34, arm: 0.25, limb: 0.077 }, scale: 59, ground: { x: 31.5, y: 58.5 } }
const walk = templateMotion(templatesFor(fit).find(t => t.name === '걷기')!, { cuts: 8, speed: 760, stride: 0.9, bob: 2, swing: 32 }, { leg: 0.26, scale: 50 }, true)
const left = 'foot_l', right = 'foot_r'
const both = [left, right]
const side = projectMotion(fit, walk)
const front = { ...fit, view: defaultView('top-down', 's') }
const quarter = { ...fit, scale: 49.984, ground: { x: 31.197, y: 58.745 }, view: defaultView('quarter', 'se') }

describe('캐릭터용 동작 사본', () => {
  it('8컷 디딤과 3D 접점은 카메라에 따라 변하지 않는다', () => {
    expect(side.map(c => [...c.support].sort())).toEqual([both, [left], [left], [left], both, [right], [right], [right]])
    for (const facing of [fit, front, quarter]) {
      for (const [i, frame] of projectMotion(facing, walk).entries()) {
        for (const id of frame.support) {
          expect(frame.feet[id].world).toEqual(side[i].feet[id].world)
          expect(frame.feet[id].screen).toEqual(toScreen(facing, cameraFor(facing.view), side[i].feet[id].world))
          expect(frame.feet[id].slip).toBeCloseTo(0, 9)
        }
      }
    }
  })
  it('골반을 옮겨도 디딘 발목의 접점을 유지한다', () => {
    const old = side[2].pose
    const next = lockFeet(fit, old, { ...old, 'root.z': 0.01 }, [left])
    const point = footContact(posedModel(fit, old, 'none'), left)
    expect(footContact(posedModel(fit, next, 'none'), left).distanceTo(point)).toBeLessThan(0.0001)
  })
  it('se 3번 컷은 두 발이 같은 행에 있어도 왼발만 디딘다', () => {
    const frame = projectMotion(quarter, walk)[2]
    expect(both.map(id => Math.floor(frame.feet[id].screen.y))).toEqual([57, 57])
    expect(frame.support).toEqual([left])
  })
  it('7차 초안의 보이는 발과 디딤발을 따로 센다', () => {
    const pixels = [[28, 0], [18, 0], [6, 0], [6, 5], [0, 15], [0, 11], [0, 0], [12, 0]]
    const checks = visibleChecks(pixels.map(([l, r], i) => ({ visible: { foot_l: l, foot_r: r },
      feet: both, hands: [], support: side[i].support, legBottom: null, soleBottom: null })), true)
    expect(checks.flatMap((c, i) => c.includes('발 가림') ? [i + 1] : [])).toEqual([1, 2, 3, 5, 6, 7, 8])
    expect(checks.flatMap((c, i) => c.includes('디딤발 가림') ? [i + 1] : [])).toEqual([1, 5, 7, 8])
  })
  it('먼 부위는 한 단계 낮추고 다른 부위와 겹친 경계만 가장 어둡게 한다', () => {
    const image = blankImage(4, 1)
    for (let i = 0; i < 4; i++) setPixel(image, i, 0, '#ffffff')
    applyDepthShade(image, new Set(['leg']), ['leg', 'leg', 'body', 'leg'],
      new Map([['leg', new Set([0, 1, 2, 3])]]), [], ['#000000', '#777777', '#ffffff'])
    expect([0, 1, 2, 3].map(x => pixelAt(image, x, 0))).toEqual(['#777777', '#000000', '#ffffff', '#000000'])
  })
  it('같은 자세를 뒤에서 보면 먼 팔다리가 바뀐다', () => {
    const back = { ...fit, view: defaultView('top-down', 'n') }
    const pairs = side.map(f => [depthShade(front, f.model), depthShade(back, f.model)])
    const count = (part: string) => pairs.filter(([a, b]) => a.has(part + '_l') && b.has(part + '_r') || a.has(part + '_r') && b.has(part + '_l')).length
    expect(count('foot')).toBe(8)
    expect(count('hand')).toBe(6)
  })
})
