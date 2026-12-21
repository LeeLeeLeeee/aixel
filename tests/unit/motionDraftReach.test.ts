import { describe, expect, it } from 'vitest'
import type { RigSkeleton } from '../../src/core/methods/pixel/document'
import { restoreModelExposure } from '../../src/core/methods/pixel/depthShade'
import { blankImage, setPixel } from '../../src/core/png'
import { draftReach, fitReach } from '../../src/core/stages/motionDraftReach'
import { defaultView } from '../../src/shared/mannequin'
import { partMask, posedModel, projectJoints, surfaceDepth } from '../../src/shared/mannequinModel'
import { previewFit, type MotionDoc } from '../../src/shared/mannequinMotion'
import { focalSilhouette, projectMotion } from '../../src/shared/motionPoseChecks'

const body = { template: 'humanoid', templateVersion: 1 } as const
const side = { ...previewFit(body, defaultView('side', 'e')), scale: 55, ground: { x: 32, y: 60 } }
const front = { ...side, view: defaultView('top-down', 's') }
const quarter = { ...side, view: defaultView('quarter', 'se') }
const pose = { 'arm_l_up.raise': 66, 'arm_l_up.spread': 45 }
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
    const cells = (tile: ReturnType<typeof fitReach>) => [...tile.image.data].filter((value, i) => i % 4 === 3 && value).length
    for (const [i, id] of chain.entries()) {
      const tile = fitReach({ x: 8 + i * 2, y: 14, pivot: { x: 0, y: 1 }, image }, reach.get(id))
      const target = joints.find(p => p.part === id)!
      expect({ x: tile.x + tile.pivot!.x, y: tile.y + tile.pivot!.y }).toEqual({ x: target.x, y: target.y })
      if (i < 2) expect(cells(tile)).toBeGreaterThanOrEqual(3)
      else expect(tile.image).toBe(image)
    }
    const prop = fitReach({ x: 14, y: 14, pivot: { x: 0, y: 1 }, image }, reach.get('prop'))
    const hand = joints.find(p => p.part === 'hand_l')!
    expect({ x: prop.x, y: prop.y + prop.pivot!.y }).toEqual({ x: hand.x + 2, y: hand.y })
    expect(prop.image).toBe(image)
    expect(draftReach(fit, model, 'arm_l', ['hand_l'], skeleton, mapped, rigPose).size).toBe(0)
  })

  it('가려졌던 손을 보이게 하고 실제로 앞선 부위와 겹치는 칸은 가린다', () => {
    const model = posedModel(side, pose)
    const mask = partMask(side, model, 64, 64)
    const end = mask.parts.indexOf('hand_l') + 1
    const depth = surfaceDepth(side, model, mask.width)
    const visible = mask.cells.findIndex(part => part === end)
    const blocked = mask.cells.findIndex((id, j) => id > 0 && id !== end && Number.isFinite(depth('hand_l', j)))
    expect(visible).toBeGreaterThanOrEqual(0)
    expect(blocked).toBeGreaterThanOrEqual(0)
    const near = mask.parts[mask.cells[blocked] - 1]
    const layers = [{ part: 'hand_l', cells: [visible, blocked] }, { part: near, cells: [visible, blocked] }]
    const hide = (layer: typeof layers[number], cells: Set<number>) => { layer.cells = layer.cells.filter(j => !cells.has(j)) }
    restoreModelExposure(layers, side, model, mask, hide)
    expect(layers).toEqual([{ part: near, cells: [visible, blocked] }, { part: 'hand_l', cells: [visible] }])
    const stillHidden = [{ part: 'hand_l', cells: [blocked] }, { part: near, cells: [blocked] }]
    restoreModelExposure(stillHidden, side, model, mask, hide)
    expect(stillHidden.map(layer => layer.part)).toEqual(['hand_l', near])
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
  it.each([side, front, quarter])('몸 전체가 움직여도 왼손의 변화가 작으면 표시한 컷에 안내한다 ($view.azimuth)', fit => {
    const report = focalSilhouette(fit, doc, projectMotion(fit, doc), 64, 64)
    expect(report).toMatchObject({ index: 1, warning: expect.stringContaining('왼 손') })
    const unmarked = { ...doc, hit: null }
    expect(focalSilhouette(fit, unmarked, projectMotion(fit, unmarked), 64, 64)).toBeUndefined()
  })
})
