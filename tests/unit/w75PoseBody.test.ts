import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it } from 'vitest'
import { initialFit, legChecks, mannequinCheckLabel, mannequinChecks } from '../../src/core/methods/pixel/mannequin'
import { modelJointGaps } from '../../src/core/methods/pixel/mannequinRig'
import { assetCheckSettings, createCharacter } from '../../src/core/stages'
import { brokenPartsCheck, readRigCheckReport } from '../../src/core/stages/rigStages'
import { bodyCheckRows } from '../../src/core/stages/state'
import { flexSheetHint } from '../../src/renderer/stage/Cards'
import { firstBlockLine } from '../../src/renderer/stage/tasks/PoseFirst'
import { JointNames, jointSpots, lookText, poseJointPoints, posePartList } from '../../src/renderer/stage/tasks/PoseParts'
import { BODY_EXAMPLES, latestBodyPlan, readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import { bodyPartNames, bodySlides, limbWords, motionBodyNames, motionPartText, stageBody } from '../../src/shared/bodyWords'
import { drawPose } from '../../src/shared/drawPose'
import { defaultView, type MannequinFit } from '../../src/shared/mannequin'
import { partMask, posedModel } from '../../src/shared/mannequinModel'
import { partNamesIn } from '../../src/shared/partNames'
import type { RunRigSnapshot } from '../../src/shared/runs'
import type { StageCheck, StageView } from '../../src/shared/stages'
import type { RigPartLayer, RigSkeleton } from '../../src/core/methods/pixel/document'
import { tempLibrary } from './helpers'
import { blankImage, setPixel, type Rgba } from '../../src/core/png'

// W75 고침 pose: 자세 확인의 부위·관절 이름과 검사 글을 몸 틀(물고기, 탈것, 물개)에 맞춤. 사람형·네발은 그대로.

beforeAll(() => registerBodyPlans(BODY_EXAMPLES.map((e) => readBodyPlan({ ...e.plan, id: `ex-${e.id}`, version: 1 }, e.id))))

const meta = (id: string) => ({ partRig: 'custom', bodyPlan: { id, version: latestBodyPlan(id)!.version } })
const fish = () => stageBody(meta('fish'))!
const humanoid = () => stageBody(meta('humanoid'))!
const sealExample = () => readBodyPlan({ ...BODY_EXAMPLES.find(({ id }) => id === 'seal')!.plan, id: 'test-seal', version: 1 }, '물개 예시')

function check(id: string, label: string, text: string): StageCheck {
  return { id, label, level: 'notice', ok: false, text, amount: '', cells: [], cellCount: 0, frameId: null, candidateId: null, proposalId: null }
}

describe('몸 틀의 부위 이름 (W75plans-2)', () => {
  it('W75real2-05: 부위 굽힘 알림은 팔다리 묶음 이름(flip_l)도 몸 틀 이름으로 쓴다', () => {
    const seal = stageBody(meta('ex-seal'))!
    const detail = '크게 꺾으면 떨어진 조각·작은 구멍이 늘어남(원래 자세보다): flip_l back45 조각 3개·작은 구멍 0칸, hflip_r up 조각 2개·작은 구멍 1칸 — review/flex-4x.png를 봅니다'
    const [flex] = readRigCheckReport([{ id: 'flex', ok: true, severity: 'warning', detail }], bodyPartNames(seal)).checks
    expect(flex.text).toBe('크게 꺾으면 떨어진 조각·작은 구멍이 늘어남(원래 자세보다): 왼 앞 지느러미 뒤로 45° 조각 3개, 작은 구멍 0칸, 오른 뒤 지느러미 위로 듦 조각 2개, 작은 구멍 1칸')
    expect(seal.labels).toMatchObject({ flip_l_up: '왼 앞 지느러미 위', body_1: '몸 앞' })
  })

  it('저장된 물개 검사에 섞인 부위와 사슬 이름을 읽고 조사를 맞춘다', () => {
    const names = motionBodyNames(latestBodyPlan('ex-seal'))
    expect(motionPartText('body_1가 디딤 · 왼 flip(4%) · hflip r · 꼬리 fin', names)).toBe(
      '몸 앞이 디딤 · 왼 앞 지느러미(4%) · 오른 뒤 지느러미 · 꼬리 지느러미'
    )
  })
  it('부위로 짠 틀은 제 부위 이름을, 사람형은 공통 이름을 쓴다', () => {
    expect(fish()).toMatchObject({ limbs: false, plants: 0 })
    expect(fish().labels).toMatchObject({ fin_l: '왼 가슴지느러미', fin_r: '오른 가슴지느러미', tail_fin: '꼬리 지느러미', body_1: '몸 앞' })
    expect(stageBody(meta('vehicle'))!.labels).toMatchObject({ wheel_l_f: '왼 바퀴 앞', chassis: '차체' })
    expect(humanoid()).toMatchObject({ limbs: true })
    // 사람형은 지금 이름 그대로(공통 이름이 이 틀에서 나왔다).
    expect(bodyPartNames(humanoid())).toBeUndefined()
    expect(stageBody({})).toBeNull()
  })

  it('자세 확인 부위 목록과 검토 지적, 검사 글이 부위 ID 대신 몸 틀 이름을 쓴다', () => {
    const parts = { partIds: ['fin_l', 'tail_fin', 'body_1'], partGuide: [], body: fish() } as unknown as StageView
    expect(posePartList(parts, null).map(({ label }) => label)).toEqual(['왼 가슴지느러미', '꼬리 지느러미', '몸 앞'])
    expect(lookText('fin_l · 끝이 뭉개짐', bodyPartNames(fish()))).toBe('왼 가슴지느러미 · 끝이 뭉개짐')
    expect(partNamesIn('작은 조각: fin_l 0칸 0줄, body_2 3칸', bodyPartNames(fish()))).toBe('작은 조각: 왼 가슴지느러미 0칸 0줄, 몸 가운데 3칸')
    // 몸 틀이 없으면 지금처럼.
    expect(posePartList({ partIds: ['fin_l', 'hand_r'] } as unknown as StageView, null).map(({ label }) => label)).toEqual(['fin l', '오른 손'])
  })

  it('빈 몸통과 부위 검사는 저장된 영어 이름 대신 몸 틀 이름을 쓴다', () => {
    const layer = {
      kind: 'rig-part', id: 'rig', name: '관절', visible: true, shapes: [], frames: { f1: [] },
      parts: [{ id: 'body_1', name: 'body 1', parent: null, anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 } },
        { id: 'head', name: '머리', parent: 'body_1', anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 } }]
    } as unknown as RigPartLayer
    const text = brokenPartsCheck(layer, 'f1', new Map<string, Rgba>(), 8, 8, bodyPartNames(fish()))!.text
    expect(text).toContain('몸 앞 보이는 칸 0칸')
    expect(brokenPartsCheck(layer, 'f1', new Map<string, Rgba>(), 8, 8)!.text).toContain('body 1 보이는 칸 0칸')
  })
})

describe('관절 점 이름 (W75plans-3)', () => {
  const fishRig: RunRigSnapshot = {
    width: 16, height: 16, partCount: 3,
    bones: [{ id: 'body_1', parent: null, pivot: { x: 8, y: 8 } }, { id: 'fin_r', parent: 'body_1', pivot: { x: 6, y: 10 } }],
    ikEnds: [], tips: { fin_r: { x: 4, y: 12 } }
  }

  it('편집기와 같은 이름: 몸 틀 부위 이름에 뿌리와 끝을 붙인다', () => {
    expect(poseJointPoints(fishRig, fish()).map(({ label }) => label)).toEqual(['몸 앞 뿌리', '오른 가슴지느러미 뿌리', '오른 가슴지느러미 끝'])
    const human: RunRigSnapshot = {
      width: 16, height: 16, partCount: 2, tips: {},
      bones: [{ id: 'pelvis', parent: null, pivot: { x: 8, y: 8 } }, { id: 'leg_l_lo', parent: 'pelvis', pivot: { x: 8, y: 12 } }],
      ikEnds: [{ id: 'leg_l', boneId: 'leg_l_lo', point: { x: 8, y: 15 } }]
    }
    expect(poseJointPoints(human, humanoid()).map(({ label }) => label)).toEqual(['골반', '왼 무릎', '왼 발목'])
  })

  it('점마다 마우스와 키보드 초점을 받는 자리를 두고, 이름은 올리기 전에는 그리지 않는다', () => {
    const html = renderToStaticMarkup(h(JointNames, { rig: fishRig, body: fish(), scale: 10 }))
    expect(html).toContain('aria-label="관절 점 이름"')
    expect(html).toContain('tabindex="0" role="img" aria-label="오른 가슴지느러미 끝" style="left:45px;top:125px"')
    expect(html).not.toContain('class="pose-joint-name"')
  })
})

describe('몸 틀에 맞는 검사와 안내 (W75plans-4)', () => {
  it('부위로 짠 몸의 관절·부위 검사는 팔다리 대신 부위라고 쓰고, 사람형은 그대로 둔다', () => {
    const rows = [
      check('sharedLine', '팔다리 구분', '두 뼈가 한 팔다리 위(그림의 한 팔다리에 두 뼈를 붙였는지 봅니다): 왼 가슴지느러미·몸 앞 80%'),
      check('flex', '팔다리 굽힘', '크게 꺾어도 몸이 끊기거나 뚫리지 않음')
    ]
    expect(bodyCheckRows('05-joints', rows, fish())[0]).toMatchObject({
      label: '부위 구분', text: '두 뼈가 한 부위 위(그림의 한 부위에 두 뼈를 붙였는지 봅니다): 왼 가슴지느러미·몸 앞 80%'
    })
    expect(bodyCheckRows('06-parts', rows, fish())[1].label).toBe('부위 굽힘')
    expect(bodyCheckRows('06-parts', rows, humanoid())).toEqual(rows)
    expect(bodyCheckRows('06-parts', rows, null)).toEqual(rows)
    // 관절·부위가 아닌 단계는 건드리지 않는다.
    expect(bodyCheckRows('04-touch', rows, fish())).toEqual(rows)
    expect(limbWords('빈 몸통과 팔다리', stageBody(meta('vehicle')))).toBe('빈 몸통과 부위')
  })

  it('굽힘 그림 안내는 다섯 자세를 단정하지 않고, 사람형·네발은 그대로 둔다', () => {
    const old = '한 줄이 팔다리 하나입니다. 왼쪽부터 원래 자세, 앞으로 60°, 뒤로 45°, 가운데 관절 60° 굽힘, 위로 들기입니다.'
    expect(flexSheetHint(humanoid())).toBe(old)
    expect(flexSheetHint(null)).toBe(old)
    const hint = flexSheetHint(fish())
    expect(hint).toContain('한 줄이 움직이는 부위 하나입니다. 왼쪽부터 원래 자세, 앞으로 60°, 뒤로 45°, 위로 들기입니다.')
    expect(hint).toContain('마디가 둘 이상 이어진 부위는')
    expect(hint).not.toContain('팔다리')
  })

  it('첫 화면의 막는 검사: 디딤 부위가 없는 몸은 모형 다리 검사를 말하지 않는다', () => {
    expect(firstBlockLine(humanoid())).toBe('확정을 막는 검사는 지금 앱과 같습니다: 꼭 있어야 하는 관절 점, 모형 다리가 그림에서 벗어나거나 가려짐, 부위를 합친 그림이 손질 그림과 다름.')
    expect(firstBlockLine(fish())).toBe('확정을 막는 검사는 지금 앱과 같습니다: 꼭 있어야 하는 관절 점, 부위를 합친 그림이 손질 그림과 다름.')
    expect(firstBlockLine(stageBody(meta('vehicle')))).not.toContain('다리')
    expect(firstBlockLine(stageBody(meta('ex-seal')))).toContain('모형의 디딤 부위가 그림에서 벗어나거나 가려짐')
  })

  it('물개 모형의 디딤 검사는 다리 대신 디딤 부위라고 쓰고, 사람형은 그대로 둔다', () => {
    const painted = (fit: MannequinFit): Rgba => {
      const mask = partMask(fit, posedModel(fit), 48, 48)
      const data = new Uint8Array(48 * 48 * 4)
      mask.cells.forEach((c, i) => { if (c) data.set([90, 60, 40, 255], i * 4) })
      return { width: 48, height: 48, data }
    }
    const view = defaultView('side', undefined)
    const sealPlan = latestBodyPlan('ex-seal')!
    const seal: MannequinFit = { template: 'ex-seal', templateVersion: 1, body: {}, joints: {}, extras: [], rest: drawPose(sealPlan, view), view, scale: 30, ground: { x: 24, y: 44 } }
    const sealTexts = legChecks(seal, painted(seal)).map(({ text }) => text).join(' ')
    expect(sealTexts).toContain('디딤 부위가')
    expect(sealTexts).not.toMatch(/다리[가를]/)
    const human = latestBodyPlan('humanoid')!
    const person: MannequinFit = { template: 'humanoid', templateVersion: human.version, body: {}, joints: {}, extras: [], rest: drawPose(human, view), view, scale: 40, ground: { x: 24, y: 46 } }
    expect(legChecks(person, painted(person)).map(({ text }) => text)).toContain('두 다리가 모두 보입니다')
  })
})

describe('리뷰: 같은 부위는 화면마다 같은 이름', () => {
  const fishFit = (): MannequinFit => ({
    template: 'fish', templateVersion: latestBodyPlan('fish')!.version, body: {}, joints: {}, extras: [], rest: {}, view: defaultView('side', undefined), scale: 30, ground: { x: 24, y: 40 }
  })

  it('파이썬 검사 글을 저장 전에 읽을 때 몸 틀 이름을 쓴다(body_1이 공통 이름 「몸 1」이 되지 않음)', () => {
    const raw = [{ id: 'tinyParts', ok: true, severity: 'warning', detail: '작은 조각: body_1 3칸, fin_l 0칸' }]
    expect(readRigCheckReport(raw, bodyPartNames(fish())).checks[0].text).toBe('작은 조각: 몸 앞 3칸, 왼 가슴지느러미 0칸')
    expect(readRigCheckReport(raw).checks[0].text).toBe('작은 조각: 몸 1 3칸, fin_l 0칸')
  })

  it('모형과 다른 관절 검사는 모형 틀의 부위 이름을 쓴다', () => {
    const skeleton = { bones: [{ id: 'fin_l', parent: 'body_1', pivot: { x: -50, y: -50 } }] } as unknown as RigSkeleton
    expect(modelJointGaps(skeleton, fishFit()).map(({ label }) => label)).toEqual(['왼 가슴지느러미'])
  })

  it('부위로 짠 몸의 모형 디딤 검사 제목은 디딤 부위, 사람형은 다리', () => {
    const view = defaultView('side', undefined)
    const seal: MannequinFit = { ...fishFit(), template: 'ex-seal', templateVersion: 1, view }
    expect(['legs-hidden', 'legs-off', 'legs-fit'].map((id) => mannequinCheckLabel(id as 'legs-hidden', seal))).toEqual(['숨은 디딤 부위', '그림 밖 디딤 부위', '디딤 부위 맞춤'])
    const person: MannequinFit = { ...fishFit(), template: 'humanoid', templateVersion: latestBodyPlan('humanoid')!.version }
    expect(mannequinCheckLabel('legs-hidden', person)).toBe('숨은 다리')
    expect(mannequinCheckLabel('overlap', seal)).toBe('그림 위 모형')
  })

  it('검사 설정의 이름이 물고기 검사 결과와 같다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '물고기', request: '물고기', gameId: null, partRig: 'custom', bodyPlan: { id: 'fish', version: 1 }, mannequin: true })
    const labels = (await assetCheckSettings({ root: lib.root, assetId: asset.meta.assetId })).groups.flatMap(({ rows }) => rows).map(({ label }) => label)
    expect(labels).toEqual(expect.arrayContaining(['부위 구분', '부위 굽힘']))
    expect(labels.join()).not.toContain('팔다리')
    const { asset: person } = await createCharacter(lib.root, { name: '병정', request: '병정', gameId: null, partRig: 'biped', mannequin: true })
    const personLabels = (await assetCheckSettings({ root: lib.root, assetId: person.meta.assetId })).groups.flatMap(({ rows }) => rows).map(({ label }) => label)
    expect(personLabels).toEqual(expect.arrayContaining(['팔다리 구분', '팔다리 굽힘']))
  })
})

describe('리뷰: 관절 점 이름 표시', () => {
  it('같은 자리에 겹친 관절 점은 한 자리에서 이름을 함께 보인다', () => {
    const points = [
      { key: 'body_1', label: '몸 앞 뿌리', point: { x: 8, y: 8 } },
      { key: 'head', label: '머리 뿌리', point: { x: 8, y: 8 } },
      { key: 'tip:head', label: '머리 끝', point: { x: 2, y: 8 } }
    ]
    expect(jointSpots(points, 10).map(({ label }) => label)).toEqual(['몸 앞 뿌리, 머리 뿌리', '머리 끝'])
    // 6칸 떨어진 점: 한 칸이 2px이면 12px라 한 자리, 3px이면 18px라 따로 둔다.
    expect(jointSpots(points, 2).map(({ label }) => label)).toEqual(['몸 앞 뿌리, 머리 뿌리, 머리 끝'])
    expect(jointSpots(points, 3).length).toBe(2)
  })

  it('검토 지적 상세도 부위 ID 대신 몸 틀 이름을 쓴다', () => {
    expect(lookText('fin_l · 끝이 뭉개짐', bodyPartNames(fish()))).toBe('왼 가슴지느러미 · 끝이 뭉개짐')
  })
})

it('리뷰 checks: 발을 디디는 네발은 꼬리가 미끄러져도 몸 중심 검사를 쓴다', () => {
  const four = latestBodyPlan('quadruped')!
  const contactWays = Object.fromEntries(four.contacts.map((id) => [id, 'plant' as const]))
  expect(bodySlides({ ...four, contactWays: { ...contactWays, tail: 'slide' } })).toBe(false)
  expect(bodySlides({ ...four, contactWays: { tail: 'slide' } })).toBe(true)
  expect(bodySlides(latestBodyPlan('fish'))).toBe(false)
  expect(bodySlides(sealExample())).toBe(false)
})

it.each(['head', 'skull'])('리뷰 checks: 머리(%s) 밖에 있는 태엽 열쇠의 높이는 쓰지 않는다', (headId) => {
  const seal = sealExample()
  const plan = headId === 'head' ? latestBodyPlan('quadruped')! : {
    ...seal,
    parts: seal.parts.map((part) => part.kind === 'head' ? { ...part, id: headId } : part)
  }
  if (headId === 'skull') registerBodyPlans([plan])
  const view = defaultView('side', undefined)
  const fit: MannequinFit = { template: plan.id, templateVersion: plan.version, body: {}, joints: {}, extras: [],
    rest: drawPose(plan, view), view, scale: 30, ground: { x: 40, y: 44 } }
  const mask = partMask(fit, posedModel(fit), 80, 48)
  const data = new Uint8Array(80 * 48 * 4)
  mask.cells.forEach((cell, i) => { if (cell) data[i * 4 + 3] = 255 })
  const head = mask.parts.indexOf(headId) + 1
  expect(head).toBeGreaterThan(0)
  const headColumns = new Set<number>()
  for (const [i, cell] of mask.cells.entries()) if (cell === head) headColumns.add(i % 80)
  expect(headColumns.size).toBeGreaterThan(0)
  const keyColumn = headColumns.has(1) ? 78 : 1
  expect(headColumns.has(keyColumn)).toBe(false)
  data[keyColumn * 4 + 3] = 255
  const top = () => mannequinChecks(fit, { width: 80, height: 48, data }).find(({ id }) => id === 'top')
  expect(top()).toMatchObject({ ok: true })
  const firstHead = mask.cells.indexOf(head)
  expect(firstHead).toBeGreaterThanOrEqual(160)
  data[(firstHead - 80) * 4 + 3] = 255
  data[(firstHead - 160) * 4 + 3] = 255
  expect(top()).toMatchObject({ ok: false, text: '머리 꼭대기가 손질 그림보다 2칸 아래' })
})

it('머리 자리와 그림이 겹치지 않아도 머리 줄 어긋남을 알린다', () => {
  const picture = blankImage(96, 96)
  for (let y = 10; y < 90; y++) {
    for (let x = 30; x < 66; x++) setPixel(picture, x, y, '#c0602e')
  }
  const fit = initialFit('quadruped', { azimuth: 270, elevation: 0 }, picture)
  const top = mannequinChecks(fit, picture).find(({ id }) => id === 'top')
  expect(top).toMatchObject({
    level: 'warn', ok: false, text: '머리 꼭대기가 손질 그림보다 37칸 아래'
  })
})

it('사람형의 머리 줄은 머리 위로 떨어진 칸도 센다', () => {
  const plan = latestBodyPlan('humanoid')!
  const view = defaultView('side', undefined)
  const fit: MannequinFit = { template: plan.id, templateVersion: plan.version, body: {}, joints: {}, extras: [],
    rest: drawPose(plan, view), view, scale: 30, ground: { x: 40, y: 44 } }
  const picture = blankImage(80, 48)
  const mask = partMask(fit, posedModel(fit), picture.width, picture.height)
  const firstCell = mask.cells.findIndex((part) => part !== 0)
  expect(firstCell).toBeGreaterThanOrEqual(3 * picture.width)
  mask.cells.forEach((part, i) => { if (part) picture.data[i * 4 + 3] = 255 })
  const top = () => mannequinChecks(fit, picture).find(({ id }) => id === 'top')
  expect(top()).toMatchObject({ ok: true, text: '머리 꼭대기가 손질 그림과 같은 줄' })

  picture.data[(firstCell - 3 * picture.width) * 4 + 3] = 255
  expect(top()).toMatchObject({ ok: false, text: '머리 꼭대기가 손질 그림보다 3칸 아래' })
})
