import { describe, expect, it } from 'vitest'
import type { RigSkeleton } from '../../src/core/methods/pixel/document'
import { restoreModelExposure } from '../../src/core/methods/pixel/depthShade'
import { blankImage, setPixel } from '../../src/core/png'
import { draftReach, fitReach } from '../../src/core/stages/motionDraftReach'
import { defaultView } from '../../src/shared/mannequin'
import { partMask, posedModel, projectJoints, surfaceDepth } from '../../src/shared/mannequinModel'
import { previewFit, type MotionDoc } from '../../src/shared/mannequinMotion'
import { basisOf, templateMotion, templatesFor } from '../../src/shared/motionTemplates'
import { focalSilhouette, projectMotion } from '../../src/shared/motionPoseChecks'

const body = { template: 'humanoid', templateVersion: 1 } as const
const side = { ...previewFit(body, defaultView('side', 'e')), scale: 55, ground: { x: 32, y: 60 } }
const front = { ...side, view: defaultView('top-down', 's') }
const quarter = { ...side, view: defaultView('quarter', 'se') }
const pose = { 'arm_l_up.raise': 66, 'arm_l_up.spread': 45 }
const canvas = { width: 64, height: 64 }
const rigPose = { rot: {}, world: {}, move: {}, ik: {}, attach: {}, order: {} }
const chain = ['arm_l_up', 'arm_l_lo', 'hand_l']

describe('핵심 컷에서 모형 자세를 새 초안으로 옮김', () => {
  it.each([side, front, quarter])('작게 그린 팔의 관절이 투영 관절에 닿고 손에 붙은 물건은 손과 함께 이동한다 ($view.azimuth)', fit => {
    const model = posedModel(fit, pose)
    const skeleton: RigSkeleton = { body: 'biped', groundY: 60, height: 55, ik: {}, tips: {}, rest: null, bones:
      [...chain, 'prop'].map((id, i, ids) => ({ id, partId: id, parent: ids[i - 1] ?? null, radius: 1, pivot: { x: 8 + i * 2, y: 15 } })) }
    const mapped = new Map(chain.map(id => [id, id]))
    const reach = draftReach(fit, model, 'arm_l', [], skeleton, mapped, rigPose)
    const image = blankImage(3, 3)
    for (let x = 0; x < 3; x++) setPixel(image, x, 1, '#aa7733')
    const joints = projectJoints(fit, model).filter(p => p.kind === 'joint')
    const shoulder = joints.find(p => p.part === chain[0])!
    const offset = { x: 8 - shoulder.x, y: 15 - shoulder.y }
    const cells = (tile: ReturnType<typeof fitReach>) => [...tile.image.data].filter((value, i) => i % 4 === 3 && value).length
    for (const [i, id] of chain.entries()) {
      const tile = fitReach({ x: 8 + i * 2, y: 14, pivot: { x: 0, y: 1 }, image }, reach.get(id), canvas)
      const target = joints.find(p => p.part === id)!
      expect({ x: tile.x + tile.pivot!.x, y: tile.y + tile.pivot!.y }).toEqual({ x: target.x + offset.x, y: target.y + offset.y })
      if (i < 2) expect(cells(tile)).toBeGreaterThanOrEqual(3)
      else expect(tile.image).toBe(image)
    }
    const prop = fitReach({ x: 14, y: 14, pivot: { x: 0, y: 1 }, image }, reach.get('prop'), canvas)
    const hand = joints.find(p => p.part === 'hand_l')!
    expect({ x: prop.x, y: prop.y + prop.pivot!.y }).toEqual({ x: hand.x + offset.x + 2, y: hand.y + offset.y })
    expect(prop.image).toBe(image)
    expect(draftReach(fit, model, 'arm_l', ['hand_l'], skeleton, mapped, rigPose).size).toBe(0)
  })

  const makeSkeleton = (ids: string[], lastX: number) => ({
    body: 'biped', groundY: 60, height: 55, ik: {}, tips: {}, rest: null,
    bones: ids.map((id, i) => ({ id, partId: id, parent: ids[i - 1] ?? null, radius: 1, pivot: { x: [8, 10, lastX][i], y: 15 } }))
  }) satisfies RigSkeleton

  it('팔꿈치와 손이 같은 칸이어도 뻗기 보정을 적용한다', () => {
    const skeleton = makeSkeleton(chain, 10)
    const reach = draftReach(side, posedModel(side, pose), 'arm_l', [], skeleton, new Map(chain.map(id => [id, id])), rigPose)
    expect(reach.get('hand_l')?.to).toBeDefined()
    expect(reach.get('hand_l')?.to).not.toEqual({ x: 10, y: 15 })
    expect(reach.get('arm_l_lo')?.axes?.[0]).toBeDefined()
  })

  it('손이 아래팔에 합쳐진 리그는 아래팔 끝까지 뻗는다', () => {
    const base = posedModel(side, pose)
    const lower = chain[1]
    const model = { ...base, template: { ...base.template, contacts: [...base.template.contacts, lower] } }
    const skeleton = { ...makeSkeleton(chain.slice(0, 2), 10), tips: { [lower]: { x: 11, y: 15 } } }
    const reach = draftReach(side, model, 'arm_l', [], skeleton, new Map(chain.map(id => [id, id])), rigPose)
    expect(Math.hypot(reach.get(lower)?.axes?.[1].x ?? 0, reach.get(lower)?.axes?.[1].y ?? 0)).toBeGreaterThan(1)
    expect(draftReach(side, model, 'arm_l', [lower], skeleton, new Map(chain.map(id => [id, id])), rigPose).size).toBe(0)
  })

  it('길이 한 칸인 부위도 캔버스 크기 안에서만 변환한다', () => {
    const tile = { x: -32, y: -32, image: blankImage(64, 64) }
    const reach = { from: { x: 0, y: 0 }, to: { x: 0, y: 0 }, axes: [{ x: 1, y: 0 }, { x: 60, y: 60 }] } as const
    const placed = fitReach(tile, { ...reach, axes: [...reach.axes] }, { width: 512, height: 512 })
    expect(placed.x).toBe(0)
    expect(placed.y).toBe(0)
    expect(placed.image.width).toBeLessThanOrEqual(512)
    expect(placed.image.height).toBeLessThanOrEqual(512)
  })

  function exposure() {
    const model = posedModel(side, pose)
    const mask = partMask(side, model, 64, 64)
    const end = mask.parts.indexOf('hand_l') + 1
    const depth = surfaceDepth(side, model, mask.width)
    const visible = Array.from(mask.cells.entries()).filter(([, value]) => value === end).slice(0, 10).map(([j]) => j)
    expect(visible).toHaveLength(10)
    const blocked = mask.cells.findIndex((id, j) => id > 0 && id !== end && Number.isFinite(depth('hand_l', j)))
    expect(blocked).toBeGreaterThanOrEqual(0)
    const near = mask.parts[mask.cells[blocked] - 1]
    const unknown = mask.cells.findIndex((_, j) => !Number.isFinite(depth('hand_l', j)))
    return { model, mask, visible, blocked, near, unknown }
  }

  it('손 표면을 확인할 수 없는 칸은 원래 앞 부위를 덮지 않는다', () => {
    const { model, mask, visible, blocked, near, unknown } = exposure()
    const layers = [{ part: 'hand_l', cells: [visible[0], blocked, unknown] }, { part: near, cells: [visible[0], blocked, unknown] }]
    const raised = restoreModelExposure(layers, side, model, mask)
    const owner = (j: number) => raised.get(j)?.layer.part ?? layers.findLast(l => l.cells.includes(j))?.part
    expect(owner(visible[0])).toBe('hand_l')
    expect(owner(blocked)).toBe(near)
    expect(owner(unknown)).toBe(near)
  })

  it('한 칸이 이미 보여도 모형에서 보이는 나머지 칸을 합성에 복원한다', () => {
    const { model, mask, visible, near } = exposure()
    const layers = [{ part: 'hand_l', cells: visible }, { part: near, cells: visible.slice(1) }]
    const raised = restoreModelExposure(layers, side, model, mask)
    expect(visible.map(j => raised.get(j)?.layer.part ?? layers.findLast(l => l.cells.includes(j))?.part)).toEqual(visible.map(() => 'hand_l'))
  })

  it('합성에서 가려진 칸까지 원래 부위 레이어에 보존한다', () => {
    const { model, mask, visible, blocked, near } = exposure()
    const layers = [{ part: 'hand_l', cells: [visible[0], blocked] }, { part: near, cells: [visible[0], blocked] }]
    restoreModelExposure(layers, side, model, mask)
    expect(layers.find(l => l.part === 'hand_l')?.cells).toEqual([visible[0], blocked])
  })

})

describe('핵심 컷의 3D 실루엣', () => {
  const doc: MotionDoc = {
    ...body, kind: 'motion', name: '깃발 흔들기', ground: 'none', loop: false, travel: 0,
    cuts: [{ id: 'ready', label: '준비', ms: 80 }, { id: 'flag', label: '흔들기', ms: 80 }, { id: 'release', label: '마침', ms: 80 }],
    keys: {
      ready: { pose, ease: 'linear' },
      flag: { pose: { ...pose, 'root.x': 0.1 }, ease: 'linear' },
      release: { pose, ease: 'linear' }
    },
    hit: { cutId: 'flag', chain: 'arm_l' }
  }
  const attackViews = [
    side, { ...side, view: defaultView('side', 'w') },
    ...(['s', 'e', 'n', 'w'] as const).map(dir => ({ ...side, view: defaultView('top-down', dir) })),
    ...(['se', 'ne', 'sw', 'nw'] as const).map(dir => ({ ...side, view: defaultView('quarter', dir) }))
  ]
  it.each(attackViews)('내장 공격의 후속 자세에는 경고하지 않는다 ($view.azimuth)', fit => {
    const attack = templateMotion(templatesFor(fit).find(t => t.id === 'humanoid-attack')!, {}, basisOf(fit), true)
    expect(focalSilhouette(fit, attack, projectMotion(fit, attack), 64, 64)).toBeUndefined()
  })
  it.each([side, front, quarter])('몸 전체가 움직여도 왼손의 변화가 작으면 표시한 컷에 안내한다 ($view.azimuth)', fit => {
    const report = focalSilhouette(fit, doc, projectMotion(fit, doc), 64, 64)
    expect(report).toMatchObject({ index: 1, warning: expect.stringContaining('왼 손') })
    const unmarked = { ...doc, hit: null }
    expect(focalSilhouette(fit, unmarked, projectMotion(fit, unmarked), 64, 64)).toBeUndefined()
  })
})
