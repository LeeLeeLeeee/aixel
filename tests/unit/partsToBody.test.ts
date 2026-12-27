import { describe, expect, it } from 'vitest'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import { buildBodyPlan, fitFromParts, measureParts, planPartId, type BodyChoices, type BodyStart, type PartsInput } from '../../src/shared/partsToBody'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import type { RigFolderJson, RigFolderPart } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { partsDraftReport, partsInputFrom } from '../../src/core/partsToBody'
import { decodePng } from '../../src/core/png'
import { tempLibrary } from './helpers'

const MOUSE = join(__dirname, '..', '..', 'python', 'tests', 'fixtures', 'mouse_2')
const SIDE = { azimuth: 270, elevation: 0 }

/** The mouse_2 06 rig as the app holds it, read for the rules, with its 04 picture. */
async function mouse() {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, join(MOUSE, 'base.png'), { name: '생쥐' })
  const asset = await openAsset(lib, assetId)
  const rig = JSON.parse(await readFile(join(MOUSE, 'rig.json'), 'utf8')) as RigFolderJson
  const parts: Record<string, RigFolderPart> = {}
  for (const file of await readdir(join(MOUSE, 'parts'))) parts[file.replace(/\.json$/, '')] = JSON.parse(await readFile(join(MOUSE, 'parts', file), 'utf8')) as RigFolderPart
  const { layer } = await readRigFolder({ rig, parts }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
  const picture = decodePng(await readFile(join(MOUSE, 'base.png')))
  const input = await partsInputFrom(layer, 'f1', asset.blobs, { width: picture.width, height: picture.height }, SIDE)
  return { input, picture, skeleton: layer.skeleton! }
}

function draft(input: PartsInput, choices: BodyChoices, start: BodyStart, id: string) {
  const doc = buildBodyPlan(input, choices, start, id)
  const plan = readBodyPlan({ ...doc, id }, id)
  registerBodyPlans([plan])
  return { doc, plan, fit: fitFromParts(plan, input) }
}

describe('부위로 몸 틀 초안 규칙 (M12d D1)', () => {
  it('부위를 재고, near/far는 몸 틀의 좌우 짝 id 하나로 모인다', async () => {
    const { input } = await mouse()
    const measured = measureParts(input)
    expect(planPartId('hl_far_thigh')).toBe('hl_l_thigh')
    expect(measured.order[0]).toBe('spine')
    expect(measured.order).toEqual(expect.arrayContaining(['head', 'tail_1', 'fl_l_up', 'fl_l_lo', 'fl_l_foot', 'hl_l_thigh', 'hl_l_shin', 'hl_l_foot']))
    // 꼬리는 슬롯 하나에 뼈 셋: 끝은 가장 깊은 뼈 tail_3의 끝 칸입니다.
    const tail = measured.parts.find((m) => m.id === 'tail_1')!
    expect(tail.tip).toEqual({ x: 26.5, y: 56.5 })
    expect(measured.parts.filter((m) => m.lowest).map((m) => m.planId)).toEqual(expect.arrayContaining(['fl_l_foot', 'hl_l_foot']))
  })

  it('틀에서 시작(네발): 틀 부위와 각도를 두고 치수만 맞춰, 겹침과 이어짐 검사를 통과한다', async () => {
    const source = await mouse()
    const { doc, plan, fit } = draft(source.input, { label: '생쥐 몸' }, { template: 'quadruped' }, '~draft-mouse-template')
    expect((doc.from as { id: string }).id).toBe('quadruped')
    const knee = plan.parts.find((p) => p.id === 'hl_l_shin')!.angles.find((a) => a.name === 'bend')!
    expect(knee.sign).toBe(readBodyPlan((await import('../../src/shared/bodies/quadruped.v1.json')).default, 'q').parts.find((p) => p.id === 'hl_l_shin')!.angles.find((a) => a.name === 'bend')!.sign)
    const report = partsDraftReport(plan, fit, source)
    // The rule draft stands on the picture, joined, every bone and chain kept; parts still off the picture are said
    // in words for the AI to fix with body_edit (D2), not hidden.
    for (const id of ['overlap', 'detached', 'bones', 'chains']) expect(report.checks.find((c) => c.id === id)!.ok, id).toBe(true)
    expect(report.summary).toMatch(/^초안: 부위 \d+개/)
  })

  it('빈 몸에서 시작: 부위마다 몸 틀 부위 하나, 다리 사슬은 05 IK에서, 검사를 통과한다', async () => {
    const source = await mouse()
    const { plan, fit } = draft(source.input, { label: '생쥐 빈 몸' }, null, '~draft-mouse-empty')
    expect(plan.parts.filter((p) => p.side !== 'r').map((p) => p.id).sort()).toEqual(measureParts(source.input).order.slice().sort())
    expect(plan.chains).toMatchObject({ fl_l: ['fl_l_up', 'fl_l_lo'], hl_l: ['hl_l_thigh', 'hl_l_shin'] })
    expect(plan.contacts).toEqual(expect.arrayContaining(['fl_l_foot', 'fl_r_foot', 'hl_l_foot', 'hl_r_foot']))
    const report = partsDraftReport(plan, fit, source)
    // The rule draft stands on the picture, joined, every bone and chain kept; parts still off the picture are said
    // in words for the AI to fix with body_edit (D2), not hidden.
    for (const id of ['overlap', 'detached', 'bones', 'chains']) expect(report.checks.find((c) => c.id === id)!.ok, id).toBe(true)
  })

  it('AI가 고른 값은 짓기 전에 모두 검사하고, 틀린 것이 있으면 이름과 범위를 적어 거절한다', async () => {
    const { input } = await mouse()
    const refuse = (choices: BodyChoices, start: BodyStart = null) => () => buildBodyPlan(input, choices, start, 'x')
    expect(refuse({ label: '쥐', parts: { wing: { kind: 'wing' } } })).toThrow('없는 부위 wing')
    expect(refuse({ label: '쥐', parts: { head: { oneSide: true } } })).toThrow('near나 far가 있는 부위만')
    expect(refuse({ label: '쥐', parts: { fl_l_up: { oneSide: true } } })).toThrow('두 쪽이 모두 그려져')
    expect(refuse({ label: '쥐', parts: { head: { depth: 5 } } })).toThrow('깊이는 0.3–3배')
    expect(refuse({ label: '쥐', parts: { tail_1: { kind: 'ball', bend: 'up' } } })).toThrow('굽힘 관절에만')
    expect(refuse({ label: '쥐', parts: { hl_l_shin: { kind: 'bend', bend: 'back', range: { min: -40, max: 90 } } } })).toThrow('안에서만 좁힙니다')
    expect(refuse({ label: '쥐', parts: { head: { kind: 'head' } } }, { template: 'quadruped' })).toThrow('head는 틀 부위입니다')
    expect(refuse({ label: ' ' })).toThrow('몸 틀 이름')
  })

  it('굽는 쪽은 각도 부호로 들어가 무릎은 뒤로, 팔꿈치는 앞으로 굽는다', async () => {
    const { input } = await mouse()
    const { plan } = draft(input, {
      label: '쥐', parts: { hl_l_shin: { kind: 'bend', bend: 'back', reach: 'down' }, fl_l_lo: { kind: 'bend', bend: 'forward', reach: 'down', range: { min: 0, max: 90 } } }
    }, null, '~draft-mouse-bend')
    const shin = plan.parts.find((p) => p.id === 'hl_l_shin')!.angles[0]
    const fore = plan.parts.find((p) => p.id === 'fl_l_lo')!.angles[0]
    expect([shin.sign, shin.min, shin.max]).toEqual([1, -30, 150])
    expect([fore.sign, fore.min, fore.max]).toEqual([-1, 0, 90])
  })

  it('W240: 사람형의 팔꿈치와 무릎은 0°부터 굽고, 동물 다리는 뒤로 30°를 남긴다', async () => {
    const { input } = await mouse()
    // The same rig with the names a person's has in 06.
    const legs = { hl_near_thigh: 'leg_near_up', hl_far_thigh: 'leg_far_up', hl_near_shin: 'leg_near_lo', hl_far_shin: 'leg_far_lo' }
    const arms = { fl_near_up: 'arm_near_up', fl_far_up: 'arm_far_up', fl_near_lo: 'arm_near_lo', fl_far_lo: 'arm_far_lo' }
    const named = (names: Record<string, string>) =>
      JSON.parse(JSON.stringify(input), (_, value) => typeof value === 'string' ? names[value] ?? value : value) as PartsInput
    const ranges = (from: PartsInput, id: string) => {
      const { plan } = draft(from, { label: '몸' }, null, id)
      return Object.fromEntries(plan.parts.flatMap((p) => /^(leg|arm|hl|fl)_l_(lo|shin)$/.test(p.id) ? [[p.id, p.angles[0].min]] : []))
    }
    expect(ranges(named({ ...legs, ...arms }), '~draft-person')).toEqual({ leg_l_lo: 0, arm_l_lo: 0 })
    // A leg with a person's name on a body without arms is an animal's.
    expect(ranges(named(legs), '~draft-bird')).toEqual({ leg_l_lo: -30, fl_l_lo: -30 })
    expect(ranges(input, '~draft-animal')).toEqual({ hl_l_shin: -30, fl_l_lo: -30 })
  })
})
