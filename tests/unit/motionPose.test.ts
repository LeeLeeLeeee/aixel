import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { defaultView } from '../../src/shared/mannequin'
import { posedModel, cameraFor, partMask, partSilhouettes, toScreen } from '../../src/shared/mannequinModel'
import { previewFit } from '../../src/shared/mannequinMotion'
import { templateMotion, templateById } from '../../src/shared/motionTemplates'
import { expectedOcclusions, focalSilhouette, projectMotion, redrawWarning, visibleChecks } from '../../src/shared/motionPoseChecks'
import { restoreCutOrder } from '../../src/shared/motionPose'
import { footContact, lockFeet, screenDrag } from '../../src/shared/footLock'
import { blankImage, setPixel, pixelAt } from '../../src/core/png'
import { polishVisibility } from '../../src/core/stages/motionPolishView'
import { exposedFill } from '../../src/core/stages/motionDraftPicture'
import { applyDepthShade, depthShade, limbRoles, orderLimbEnds } from '../../src/core/methods/pixel/depthShade'

const fit = { ...previewFit({ template: 'humanoid', templateVersion: 1 }, defaultView('side', 'e')),
  rest: {'leg_l_up.spread': 2, 'leg_r_up.spread': 2, 'arm_l_up.spread': 2, 'arm_r_up.spread': 2, 'arm_l_up.raise': -19, 'arm_l_lo.bend': 77, 'arm_r_up.raise': -19, 'arm_r_lo.bend': 77, 'arm_l_up.twist': -36, 'arm_r_up.twist': -36},
  body: { head: 0.26, shoulder: 0.29, torso: 0.32, leg: 0.34, arm: 0.25, limb: 0.077 }, scale: 59, ground: { x: 31.5, y: 58.5 } }
const walk = templateMotion(templateById('humanoid-walk', 2)!, { cuts: 8, speed: 760, stride: 0.9, bob: 2, swing: 32 }, { leg: 0.26, scale: 50 }, true)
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
          const trailing = (i === 0 && id === right) || (i === 4 && id === left)
          if (trailing) {
            const toe = new Vector3(0, 0, 1).transformDirection(frame.model.world.get(id)!)
            expect(toe.y).toBeLessThan(-0.1)
          } else {
            expect(frame.feet[id].slip).toBeCloseTo(0, 9)
          }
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
  it('최종 합성에서 드러난 숨은 칸만 회전된 모양에서 세고 각도는 설명에만 쓴다', () => {
    const owners = Array<string>(16).fill('arm')
    owners[4] = 'leg'
    expect(exposedFill([[0, 0], [1, 0], [1, 1], [1, 2], [5, 1]], owners, 'arm', 4, { x: -1, y: 0 })).toBe(2)
    expect(redrawWarning('arm_l_up', 40, 180)).toBeUndefined()
    expect(redrawWarning('arm_l_up', 41, null)).toMatch(/그림 다시 필요.*41px.*0°/)
    expect(redrawWarning('arm_l_up', 41, 300)).toMatch(/그림 다시 필요.*41px.*60°/)
  })
  it('옆뷰에서 가까운 팔에 완전히 가린 먼 손은 핵심 컷에서도 안내하지 않는다', () => {
    const hidden = { ...walk, ground: 'none' as const, hit: { cutId: walk.cuts[0].id, chain: 'arm_l' },
      keys: Object.fromEntries(walk.cuts.map(cut => [cut.id, { pose: {}, ease: 'linear' as const }])) }
    const frames = projectMotion(fit, hidden)
    const mask = partMask(fit, frames[0].model, 64, 64)
    expect(partSilhouettes(fit, frames[0].model, 64, 64).get('hand_l')).toContain(1)
    expect(mask.cells).not.toContain(mask.parts.indexOf('hand_l') + 1)
    expect(focalSilhouette(fit, hidden, frames, 64, 64)).toBeUndefined()
  })
  it('옆에서 모형과 그림 모두 가까운 쪽 손발이 가릴 때만 가림 경고를 뺀다', () => {
    const model = posedModel(fit, {})
    const visible = { hand_l: 0, foot_l: 0, hand_r: 0 }
    const silhouettes = partSilhouettes(fit, model, 64, 64)
    const hand = silhouettes.get('hand_l')!
    const a = hand.indexOf(1), b = hand.lastIndexOf(1), c = silhouettes.get(left)!.indexOf(1)
    const coverage = new Map([['hand_l', new Set([a, b])], [left, new Set([c])], ['hand_r', new Set([a])]])
    const cut = { visible, feet: [left], hands: ['hand_l', 'hand_r'], support: [left], legBottom: null, soleBottom: null }
    const check = (owners: string[]) => expectedOcclusions(fit, model, partMask(fit, model, 64, 64), cut, coverage,
      Object.assign([], { [a]: owners[0], [b]: owners[1], [c]: owners[2] }))
    const occluded = check(['hand_r', 'hand_r', right])
    expect(occluded).toEqual(new Set(['hand_l', left]))
    expect(visibleChecks([{ ...cut, occluded }], false)).toEqual([['손 가림']])
    // A single pixel painted over the far foot by an even farther part still matters.
    const reversed = check(['hand_r', 'hand_r', 'hand_l'])
    expect(visibleChecks([{ ...cut, occluded: reversed, hands: ['hand_l'] }], false)).toEqual([['발 가림', '디딤발 가림']])
    expect(check(['hand_r', 'unmapped', right]).has('hand_l')).toBe(false)
  })
  it('다듬기 검토에서 편집한 층 순서와 실제 겹침으로 손발 가림을 다시 판정한다', () => {
    const model = posedModel(fit, {})
    const masks = partSilhouettes(fit, model, 64, 64)
    const a = masks.get('hand_l')!.indexOf(1), b = masks.get(left)!.indexOf(1)
    const part = (bone: string, j: number) => {
      const image = blankImage(64, 64)
      setPixel(image, j % 64, Math.floor(j / 64), '#ffffff')
      return { id: bone, bone, image }
    }
    const parts = [part('hand_l', a), part(left, b), part('hand_r', a), part(right, b)]
    const cut = { visible: { hand_l: 0, foot_l: 0 }, feet: [left], hands: ['hand_l'], support: [left], legBottom: null, soleBottom: null }
    const hidden = blankImage(64, 64)
    const checked = polishVisibility(parts, hidden, cut, { fit, model })
    expect(visibleChecks([checked], false)).toEqual([[]])
    expect(pixelAt(hidden, a % 64, Math.floor(a / 64))).toBe('#00c9ff')
    expect(visibleChecks([polishVisibility(parts, blankImage(64, 64), cut)], false)).toEqual([['발 가림', '디딤발 가림', '손 가림']])
    parts.push(part('hand_l', b))
    const edited = polishVisibility(parts, blankImage(64, 64), { ...cut, visible: { hand_l: 1, foot_l: 0 } }, { fit, model })
    expect(visibleChecks([edited], false)).toEqual([['발 가림', '디딤발 가림']])
  })
  it('덮은 그림이 모형 실루엣보다 크면 부위 중심의 깊이를 쓴다', () => {
    const top = { ...fit, view: { elevation: 90, azimuth: 0 }, ground: { x: 32, y: 32 } }
    const model = posedModel(top, {})
    const mask = partMask(top, model, 64, 64)
    const j = partSilhouettes(top, model, 64, 64).get(left)!.indexOf(1)
    const covered = (owner: string) => expectedOcclusions(top, model, mask,
      { visible: { [left]: 0 }, hands: [], feet: [left] }, new Map([[left, new Set([j])]]), Object.assign([], { [j]: owner }))
    expect(covered(mask.parts[mask.cells[j] - 1])).toEqual(new Set([left]))
    expect(covered('leg_r_up')).toEqual(new Set([left]))
  })
  it('탑뷰에서 정강이 중심이 가까워도 발 뒤에 있는 표면으로 발을 덮으면 경고한다', () => {
    const model = posedModel(front, {
      'leg_l_up.raise': -25, 'leg_r_up.raise': -41, 'leg_l_lo.bend': 58, 'leg_r_lo.bend': 22,
      'arm_l_up.raise': 15, 'arm_r_up.raise': -27, 'arm_l_lo.bend': 45, 'arm_r_lo.bend': 12
    })
    const mask = partMask(front, model, 64, 64)
    const j = 42 * 64 + 36
    expect(mask.parts[mask.cells[j] - 1]).toBe('torso')
    const cut = { visible: { [left]: 0 }, hands: [], feet: [left], support: [left], legBottom: null, soleBottom: null }
    const covered = (owner: string) => expectedOcclusions(front, model, mask, cut,
      new Map([[left, new Set([j])]]), Object.assign([], { [j]: owner }))
    expect(covered('torso')).toEqual(new Set([left]))
    expect(visibleChecks([{ ...cut, occluded: covered('leg_l_lo') }], false)).toEqual([['발 가림', '디딤발 가림']])
  })
  it('7차 초안의 보이는 발과 디딤발을 따로 센다', () => {
    const pixels = [[28, 0], [18, 0], [6, 0], [6, 5], [0, 15], [0, 11], [0, 0], [12, 0]]
    const checks = visibleChecks(pixels.map(([l, r], i) => ({ visible: { foot_l: l, foot_r: r },
      feet: both, hands: [], support: side[i].support, legBottom: null, soleBottom: null })), true)
    expect(checks.flatMap((c, i) => c.includes('발 가림') ? [i + 1] : [])).toEqual([1, 2, 3, 5, 6, 7, 8])
    expect(checks.flatMap((c, i) => c.includes('디딤발 가림') ? [i + 1] : [])).toEqual([1, 5, 7, 8])
  })
  it('모형에서 보이는 손발을 디딤과 무관하게 자기 팔다리 바로 앞으로 옮긴다', () => {
    const model = posedModel(fit, {})
    const mask = partMask(fit, model, 64, 64)
    const order = (parts: string[], cells = parts.map(() => [0])) => {
      const layers = parts.map((part, i) => ({ part, cells: cells[i] }))
      orderLimbEnds(layers, model, mask)
      return layers.map(l => l.part)
    }
    for (const [end, lower, upper] of [[right, 'leg_r_lo', 'leg_r_up'], ['hand_r', 'arm_r_lo', 'arm_r_up']]) {
      const own = [end, lower, upper]
      expect(order(own)).toEqual([lower, upper, end])
      expect(order([...own, 'pelvis'])).toEqual([...own, 'pelvis'])
      expect(order([end, left, lower], [[0, 1], [1], [0]])).toEqual([end, left, lower])
      expect(order([end, lower, left, upper], [[0, 1, 2], [0], [1], [2]])).toEqual([lower, end, left, upper])
      expect(order([end, lower, left], [[0, 1], [0], [1]])).toEqual([lower, end, left])
    }
    for (const parts of [[left, 'leg_l_lo'], ['hand_l', 'arm_l_up'], [right, 'leg_l_up']]) {
      expect(order(parts)).toEqual(parts)
    }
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
