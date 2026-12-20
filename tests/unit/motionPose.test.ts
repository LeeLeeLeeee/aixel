import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { defaultView } from '../../src/shared/mannequin'
import { posedModel, cameraFor, toScreen } from '../../src/shared/mannequinModel'
import { previewFit } from '../../src/shared/mannequinMotion'
import { templateMotion, templatesFor } from '../../src/shared/motionTemplates'
import { projectMotion, visibleChecks } from '../../src/shared/motionPoseChecks'
import { restoreCutOrder } from '../../src/shared/motionPose'
import { footContact, lockFeet, screenDrag } from '../../src/shared/footLock'
import { blankImage, setPixel, pixelAt } from '../../src/core/png'
import { rigDrawOrder } from '../../src/core/methods/pixel/render'
import { applyDepthShade, depthShade, limbRoles, orderPlantedFeet } from '../../src/core/methods/pixel/depthShade'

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
  it('등록한 컷 구성으로 돌아가면 삭제한 컷은 복원하고 남은 컷의 편집을 유지한다', () => {
    const changed = { ...walk.cuts[2], ms: 152, label: '변경', held: 'person' as const }
    const extra = { ...changed, id: 'extra' }
    const key = { pose: { 'root.z': 0.01 }, ease: 'linear' as const }
    const restored = restoreCutOrder(walk, { ...walk, cuts: [changed, extra, walk.cuts[1]], keys: { [changed.id]: key, extra: key } })
    expect(restored.cuts).toEqual(walk.cuts.map((c, i) => i === 2 ? changed : c))
    expect(restored.keys[walk.cuts[0].id]).toEqual(walk.keys[walk.cuts[0].id])
    expect(restored.keys[changed.id]).toEqual(key)
    expect(restored.keys.extra).toBeUndefined()
  })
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
  it('옆뷰 8컷 걷기의 실제 접점은 잠금 전 0.815px 움직이고 잠금 뒤 발목과 정강이가 함께 움직인다', () => {
    const frame = side[1]
    expect(frame.feet[left].rawSlip).toBeCloseTo(0.815, 3)
    expect(frame.feet[left].slip).toBeLessThan(0.01)
    expect(footContact(frame.model, left)).toEqual(frame.feet[left].world)
    const old = posedModel(fit, frame.pose)
    const local = new Vector3().setFromMatrixPosition(old.world.get(left)!).applyMatrix4(old.world.get('leg_l_lo')!.clone().invert())
    const ankle = new Vector3().setFromMatrixPosition(frame.model.world.get(left)!)
    expect(local.applyMatrix4(frame.model.world.get('leg_l_lo')!).distanceTo(ankle)).toBeLessThan(1e-9)
  })
  it('세 시점에서 골반 끌기가 화면 축을 따른다', () => {
    for (const facing of [fit, front, quarter]) {
      const camera = cameraFor(facing.view)
      const delta = screenDrag(facing.view, 2, 3)
      expect(delta.dot(camera.r)).toBeCloseTo(2)
      expect(delta.dot(camera.u)).toBeCloseTo(-3)
      expect(delta.dot(camera.d)).toBeCloseTo(0)
    }
  })
  it('네발 몸 틀의 앞다리와 뒷다리를 모두 다리로 센다', () => {
    const animal = previewFit({ template: 'quadruped', templateVersion: 1 }, front.view)
    const model = posedModel(animal)
    const { legs, hands, limbs } = limbRoles(model)
    expect(legs.size).toBe(8)
    expect(hands.size).toBe(0)
    expect(limbs.map(p => p[2]).sort()).toEqual([...model.template.contacts].sort())
    expect([...depthShade({ ...animal, view: fit.view }, model)].filter(id => legs.has(id))).toHaveLength(4)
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
  it('디딤점을 가린 같은 다리만 넘고 반대 다리, 골반, 공중의 발은 순서를 유지한다', () => {
    const frame = side[1]
    const { x, y } = frame.feet[left].screen
    const image = blankImage(1, 1)
    setPixel(image, 0, 0, '#ffffff')
    const order = (parts: string[], support = frame.support) => {
      const layers = parts.map(part => ({ part, image, x: Math.floor(x), y: Math.floor(y), place: { partId: part, z: 0 } }))
      orderPlantedFeet(layers, { ...frame, support }, parts)
      expect(rigDrawOrder(parts, layers.map(l => l.place)).map(p => p.partId)).toEqual(layers.map(l => l.part))
      return layers.map(l => l.part)
    }
    const own = [left, 'leg_l_lo', 'leg_l_up']
    expect(order(own)).toEqual(['leg_l_lo', 'leg_l_up', left])
    for (const front of ['leg_r_up', 'leg_r_lo', right, 'pelvis']) {
      expect(order([...own, front])).toEqual([...own, front])
    }
    expect(order(own, [])).toEqual(own)
  })
  it('두 발이 디딘 컷에서 한 발을 올리면 다른 디딤점이 가려질 때는 순서를 지킨다', () => {
    const frame = side[0]
    const image = blankImage(2, 1)
    setPixel(image, 0, 0, '#ffffff')
    setPixel(image, 1, 0, '#ffffff')
    const parts = [left, right, 'leg_l_lo']
    const layers = parts.map((part, i) => ({ part, image, x: [0, 1, -1][i], y: 0, place: { partId: part, z: 0 } }))
    const feet = Object.fromEntries(both.map((id, x) => [id, {
      ...frame.feet[id], screen: { ...frame.feet[id].screen, x, y: 0 }
    }]))
    orderPlantedFeet(layers, { ...frame, feet }, parts)
    expect(layers.map(l => l.part)).toEqual(parts)
  })
  it('먼 부위는 한 단계 낮추고 다른 부위와 겹친 경계만 가장 어둡게 한다', () => {
    const image = blankImage(4, 1)
    for (let i = 0; i < 4; i++) setPixel(image, i, 0, '#ffffff')
    applyDepthShade(image, new Set(['leg']), ['leg', 'leg', 'body', 'leg'],
      new Map([['leg', new Set([0, 1, 2, 3])]]), [], () => ['#000000', '#777777', '#ffffff'])
    expect([0, 1, 2, 3].map(x => pixelAt(image, x, 0))).toEqual(['#777777', '#000000', '#ffffff', '#000000'])
  })
  it('같은 자세를 뒤에서 보면 먼 팔다리가 바뀐다', () => {
    const back = { ...fit, view: defaultView('top-down', 'n') }
    const pairs = side.map(f => {
      const model = posedModel(fit, f.pose)
      return [depthShade(front, model), depthShade(back, model)]
    })
    const count = (part: string) => pairs.filter(([a, b]) => a.has(part + '_l') && b.has(part + '_r') || a.has(part + '_r') && b.has(part + '_l')).length
    expect(count('foot')).toBe(8)
    expect(count('hand')).toBe(6)
  })
})
