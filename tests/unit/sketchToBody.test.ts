import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { actBodyPlan, listBodyPlans, openBodyPlan, readBodyPlanSketchSource, startBodyPlanFromSketch } from '../../src/core/bodyPlanLibrary'
import { bodySketchPrompt, createBodySketch } from '../../src/core/bodySketchStore'
import { createLibrary, openLibrary } from '../../src/core/library'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { sketchToBody } from '../../src/core/sketchToBody'
import { bodyMotionDefaults } from '../../src/shared/bodyMotionDefaults'
import { motionMatch } from '../../src/shared/bodyMotion'
import { readBodyPlan } from '../../src/shared/bodyPlan'
import type { BodySketchPart, BodySketchStructure } from '../../src/shared/bodySketch'
import { sketchColours } from '../../src/shared/bodySketchColours'
import { previewFit } from '../../src/shared/mannequinMotion'
import { buildBodyPlan, measureParts } from '../../src/shared/partsToBody'

const colours = sketchColours(32)
function part(id: string, parent: string | null, joint: [number, number], tip: [number, number], index: number, label = id): BodySketchPart {
  return { id, parent, joint, tip, label, color: colours[index] }
}

function picture(parts: BodySketchPart[], hidden: string[] = []): Buffer {
  const image = blankImage(160, 128)
  for (const p of parts) {
    if (hidden.includes(p.id)) continue
    const [x0, y0] = p.joint, [x1, y1] = p.tip
    const dx = x1 - x0, dy = y1 - y0, length = dx * dx + dy * dy
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const t = length ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / length)) : 0
      if (Math.hypot(x - x0 - t * dx, y - y0 - t * dy) <= 3) setPixel(image, x, y, p.color.toLowerCase())
    }
  }
  return encodePng(image)
}

function spider(): BodySketchPart[] {
  const parts = [part('body', null, [40, 45], [120, 45], 0)]
  for (let i = 0; i < 3; i++) {
    const x = 40 + i * 35, knee = x + (i - 1) * 10, root = `leg_near_${i + 1}`
    parts.push(part(`${root}_up`, 'body', [x, 48], [knee, 72], i * 2 + 1, '가까운 다리 위'))
    parts.push(part(`${root}_down`, `${root}_up`, [knee + 1, 72], [knee + 3, 103], i * 2 + 2, '가까운 다리 아래'))
    if (i === 2) parts.push(part(`${root}_foot`, `${root}_down`, [knee + 3, 103], [knee + 12, 105], 7, '가까운 발'))
  }
  return parts
}

function draft(parts: BodySketchPart[], hidden: string[] = []) {
  const result = sketchToBody(picture(parts, hidden), { parts })
  const document = buildBodyPlan(result.input, { label: '시험 몸', parts: result.choices }, null, 'test-sketch')
  return { ...result, document, plan: readBodyPlan(document, '시험 몸') }
}

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('그림으로 몸 틀 초안', () => {
  it('정면 T자의 양쪽 팔다리를 각각의 위치에서 읽는다', () => {
    const parts = [
      part('body', null, [80, 25], [80, 65], 0),
      part('head', 'body', [80, 25], [80, 10], 1),
      part('arm_left_up', 'body', [74, 29], [49, 29], 2, '왼팔 위'),
      part('arm_left_low', 'arm_left_up', [49, 29], [30, 29], 3, '왼쪽 아래팔'),
      part('arm_right_up', 'body', [86, 29], [111, 29], 4, '오른팔 위'),
      part('arm_right_low', 'arm_right_up', [111, 29], [138, 29], 5, '오른쪽 아래팔'),
      part('leg_left_up', 'body', [75, 64], [65, 88], 6),
      part('leg_left_low', 'leg_left_up', [65, 88], [62, 113], 7),
      part('leg_right_up', 'body', [85, 64], [95, 88], 8),
      part('leg_right_low', 'leg_right_up', [95, 88], [98, 113], 9)
    ]
    const result = sketchToBody(picture(parts), { parts, view: 'front' })
    expect(result.input.parts).toHaveLength(parts.length)
    expect(result.input.view).toEqual({ azimuth: 0, elevation: 0 })
    const plan = readBodyPlan(buildBodyPlan(result.input, { label: '사람형', parts: result.choices }, null, 'front'), '사람형')
    expect(measureParts(result.input).parts.filter((p) => p.planId === 'arm_l_low')).toEqual(expect.arrayContaining([
      expect.objectContaining({ side: 'far', joint: { x: 49.5, y: 29.5 }, tip: { x: 30.5, y: 29.5 } }),
      expect.objectContaining({ side: 'near', joint: { x: 111.5, y: 29.5 }, tip: { x: 138.5, y: 29.5 } })
    ]))
    expect(plan.parts.map((p) => p.id)).toEqual(expect.arrayContaining(['arm_l_low', 'arm_r_low']))
    expect(plan.parts.find((p) => p.id === 'arm_l_low')?.label).toBe('왼 아래팔')
    expect(plan.parts.find((p) => p.id === 'arm_r_low')?.label).toBe('오른 아래팔')
    expect(plan.parts.find((p) => p.id === 'arm_l_up')?.label).toBe('왼 팔 위')
    expect(plan.parts.find((p) => p.id === 'arm_r_up')?.label).toBe('오른 팔 위')
    const flip = (id: string) => id.replace(/left|right/g, (side) => side === 'left' ? 'right' : 'left')
    const anatomicalIds = parts.map((p) => ({ ...p, id: flip(p.id), parent: p.parent && flip(p.parent) }))
    expect(sketchToBody(picture(parts), { parts: anatomicalIds, view: 'front' }).input).toEqual(result.input)
    expect(plan.chainKinds?.filter((chain) => chain.kind === 'limb')).toHaveLength(4)
    expect(() => sketchToBody(picture(parts), { parts: parts.slice(0, -1), view: 'front' })).toThrow('좌우 부위')
  })

  it('정면 응답의 한 손에만 든 가방을 좌우로 복제하지 않는다', async () => {
    const root = await mkdtemp(join(tmpdir(), 'aixel-sketch-bag-'))
    roots.push(root)
    await createLibrary(root)
    const meta = await createBodySketch(root, '우체부', '한 손에 든 가방', 'front')
    const prompt = await bodySketchPrompt(join(__dirname, '../..'), meta, { count: 1 }, root)
    expect(prompt).toContain('한쪽에만 있는 부위는 id에 `left`나 `right`를 쓰지 않습니다')
    const parts = [
      part('body', null, [80, 25], [80, 65], 0),
      part('hand_left', 'body', [39, 29], [25, 29], 1, '왼손'),
      part('hand_right', 'body', [120, 29], [134, 29], 2, '오른손'),
      part('bag', 'hand_left', [25, 29], [25, 52], 3, '가방')
    ]
    const { input, choices } = sketchToBody(picture(parts), { view: 'front', parts })
    expect(input.parts.find(({ id }) => id === 'bag')?.parent).toBe('hand_far')
    const plan = readBodyPlan(buildBodyPlan(input, { label: '우체부', parts: choices }, null, 'front-bag'), '우체부')
    expect(plan.parts.filter(({ label }) => label === '가방')).toEqual([
      expect.objectContaining({ id: 'bag' })
    ])
    expect(plan.parts.find(({ id }) => id === 'hand_l')?.label).toBe('왼 손')
    expect(plan.parts.find(({ id }) => id === 'hand_r')?.label).toBe('오른 손')
  })

  it('실제 Codex 정면 응답에서 화면 좌우 이름을 캐릭터 좌우로 바로잡는다', async () => {
    const fixture = join(__dirname, '../fixtures/body-sketch/human-front')
    const png = await readFile(fixture + '.png')
    const structure: BodySketchStructure = JSON.parse(await readFile(fixture + '.json', 'utf8'))
    const { input, choices } = sketchToBody(png, { ...structure, view: 'front' })
    const plan = readBodyPlan(buildBodyPlan(input, { label: '우체부', parts: choices }, null, 'human-front'), '우체부')
    const measured = measureParts(input).parts
    for (const [planId, label, screenLeft, screenRight] of [
      ['arm_l_up', '위팔', 501, 750],
      ['arm_l_low', '아래팔', 336, 916],
      ['hand_l', '손', 156, 1096],
      ['leg_l_up', '위다리', 558, 694],
      ['leg_l_low', '아래다리', 534, 718],
      ['foot_l', '발', 526, 725]
    ] as const) {
      const x = (original: number) => Math.round(original * input.width / 1254) + 0.5
      expect(measured.filter((p) => p.planId === planId)).toEqual(expect.arrayContaining([
        expect.objectContaining({ side: 'near', joint: expect.objectContaining({ x: x(screenRight) }) }),
        expect.objectContaining({ side: 'far', joint: expect.objectContaining({ x: x(screenLeft) }) })
      ]))
      const rightId = planId.replace(/_l(?=_|$)/, '_r')
      expect(plan.parts.find((p) => p.id === planId)?.label).toBe('왼 ' + label)
      expect(plan.parts.find((p) => p.id === rightId)?.label).toBe('오른 ' + label)
    }
  })

  it('여섯 다리: 세 마디 다리도 걷기 사슬과 발 디딤으로 만들고 자동 걷기를 낸다', async () => {
    const parts = spider()
    // Input order is not guaranteed: the foot and shin may precede the thigh.
    const reordered = [parts[0], ...parts.slice(1).reverse()]
    const { input, plan } = draft(reordered)
    expect(Object.values(input.skeleton.ik)).toHaveLength(3)
    expect(plan.chainKinds?.filter((chain) => chain.kind === 'limb')).toHaveLength(6)
    expect(plan.chainKinds?.some((chain) => chain.kind === 'segments' && chain.parts.some((id) => id.includes('leg')))).toBe(false)
    expect(plan.contacts).toEqual(expect.arrayContaining(['leg_l_3_foot', 'leg_r_3_foot']))
    const root = await mkdtemp(join(tmpdir(), 'aixel-sketch-spider-'))
    roots.push(root)
    await createLibrary(root)
    const lib = await openLibrary(root)
    const id = await startBodyPlanFromSketch(lib, '거미', { sketchId: 's1', candidateId: 'c1' }, picture(parts), { parts })
    let view = await openBodyPlan(lib, id)
    view = await actBodyPlan(lib, id, { type: 'confirm', hash: view.hash })
    const motions = bodyMotionDefaults((await listBodyPlans(lib)).items)
    const walk = motions.find((item) => item.id === `${id}-v1-walk`)
    expect(walk).toBeDefined()
    expect(motionMatch(walk!.doc, previewFit({ template: id, templateVersion: 1 }, { azimuth: 270, elevation: 0 })).problem).toBeNull()
  }, 30_000)

  it('날개 달린 뱀과 꼬리 둘 여우를 초안으로 만들고 머리와 꼬리를 다리로 취급하지 않는다', () => {
    const snake = [
      part('body', null, [20, 70], [52, 70], 0),
      part('snake_1', 'body', [52, 70], [75, 67], 1), part('snake_2', 'snake_1', [75, 67], [100, 73], 2),
      part('snake_3', 'snake_2', [100, 73], [130, 70], 3),
      part('wing_near_up', 'body', [45, 65], [55, 35], 4), part('wing_near_down', 'wing_near_up', [55, 35], [75, 23], 5),
      part('neck', 'body', [20, 70], [15, 50], 6), part('head', 'neck', [15, 50], [30, 42], 7)
    ]
    const fox = [
      part('body', null, [55, 55], [100, 55], 0),
      part('tail_a_1', 'body', [55, 55], [40, 45], 1), part('tail_a_2', 'tail_a_1', [40, 45], [25, 35], 2),
      part('tail_a_3', 'tail_a_2', [25, 35], [10, 30], 3),
      part('tail_b_1', 'body', [55, 55], [40, 65], 4), part('tail_b_2', 'tail_b_1', [40, 65], [25, 75], 5),
      part('tail_b_3', 'tail_b_2', [25, 75], [10, 80], 6)
    ]
    const snakeDraft = draft(snake), foxDraft = draft(fox)
    expect(Object.keys(snakeDraft.input.skeleton.ik)).toEqual([])
    expect(Object.keys(foxDraft.input.skeleton.ik)).toEqual([])
    expect(snakeDraft.plan.chainKinds?.some((chain) => chain.kind === 'segments')).toBe(true)
    expect(foxDraft.plan.chainKinds?.filter((chain) => chain.kind === 'segments')).toHaveLength(2)
  })

  it('색이 없는 부위는 선으로 채우고 떨어진 같은 색 덩어리는 넣지 않는다', () => {
    const parts = spider()
    const missing = parts[1].id
    const image = blankImage(160, 128)
    for (let y = 5; y < 12; y++) for (let x = 5; x < 12; x++) setPixel(image, x, y, parts[1].color.toLowerCase())
    const result = sketchToBody(encodePng(image), { parts })
    expect(result.fallback).toContain(missing)
    expect(result.input.parts.find((p) => p.id === missing)!.cells.every((cell) => cell.x > 20 && cell.y > 30)).toBe(true)
    expect(() => buildBodyPlan(result.input, { label: '빈 그림' }, null, 'empty-sketch')).not.toThrow()
  })

  it('흐려진 색과 그림 크기와 다른 좌표를 읽고 가까운 마디를 붙인다', () => {
    const parts = spider()
    const image = decodePng(picture(parts))
    for (let i = 0; i < image.data.length; i += 4) {
      if (!image.data[i + 3]) continue
      for (let k = 0; k < 3; k++) image.data[i + k] = Math.round(image.data[i + k] * 0.85 + 255 * 0.15)
    }
    const half = (p: [number, number]): [number, number] => [p[0] / 2, p[1] / 2]
    const structure = { width: 80, height: 64, parts: parts.map((p) => ({ ...p, joint: half(p.joint), tip: half(p.tip) })) }
    const { input, fallback } = sketchToBody(encodePng(image), structure)
    expect(fallback).toEqual([])
    expect(input.skeleton.bones.find((bone) => bone.id === 'leg_near_1_down')?.pivot).toEqual(input.skeleton.tips.leg_near_1_up)
    expect(() => buildBodyPlan(input, { label: '흐린 그림' }, null, 'faded-sketch')).not.toThrow()
  })

  it('빠진 부모·순환·중복 id를 고치고 먼 쪽과 회색의 자손을 함께 제외한다', () => {
    const parts = [
      part('body', null, [30, 30], [60, 30], 0), part('near_arm', 'body', [60, 30], [75, 40], 1),
      part('bad id!', 'missing', [35, 35], [45, 50], 2), part('bad id!', 'body', [40, 35], [50, 50], 3),
      part('loop_a', 'loop_b', [40, 40], [50, 50], 4), part('loop_b', 'loop_a', [50, 50], [60, 60], 5),
      part('leg_far_up', 'body', [40, 30], [20, 60], 6), part('invisible_child', 'leg_far_up', [20, 60], [20, 70], 7),
      { ...part('grey', 'body', [60, 40], [65, 50], 8), color: '#808080' }, part('grey_child', 'grey', [65, 50], [70, 60], 9)
    ]
    const { input } = draft(parts)
    const ids = input.parts.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.every((id) => /^[a-z][a-z0-9_]*$/.test(id))).toBe(true)
    expect(ids).toContain('part_near_arm')
    expect(ids).not.toEqual(expect.arrayContaining(['leg_far_up', 'invisible_child', 'grey', 'grey_child']))
    expect(input.parts.filter((p) => p.parent === null).map((p) => p.id)).toEqual(['body'])
  })

  it('구조 글에서 빠진 부모와 이름을 null과 id로 읽는다', () => {
    const parts = [part('body', null, [30, 40], [65, 40], 0)]
    const { id, color, joint, tip } = parts[0]
    const { input } = sketchToBody(picture(parts), { parts: [{ id, color, joint, tip }] })
    expect(input.parts[0]).toMatchObject({ id: 'body', parent: null, label: 'body' })
  })

  it('far를 밑줄로 나눈 낱말로만 찾아 제외한다', () => {
    const parts = [
      part('body', null, [30, 40], [65, 40], 0),
      part('farmer_arm', 'body', [50, 40], [50, 55], 1),
      part('farmer_hand', 'farmer_arm', [50, 55], [55, 60], 2),
      part('arm_FAR', 'body', [55, 40], [60, 55], 3)
    ]
    expect(draft(parts).input.parts.map((p) => p.id)).toEqual(['body', 'farmer_arm', 'farmer_hand'])
  })

  it('실제 Codex 그림에서 세 쌍 다리와 두 번째 디딤을 읽는다', async () => {
    const png = await readFile(join(__dirname, '../fixtures/body-sketch/run1.png'))
    const structure: BodySketchStructure = JSON.parse(await readFile(join(__dirname, '../fixtures/body-sketch/run1.json'), 'utf8'))
    const { input, fallback } = sketchToBody(png, structure)
    expect(input.parts).toHaveLength(8)
    expect(fallback).toEqual([])
    expect(input.parts.find((p) => p.id === 'leg_near_1_up')?.label).toBe('다리 1 위')
    expect(measureParts(input).parts.find((p) => p.id === 'leg_near_2_down')?.lowest).toBe(true)
    const doc = buildBodyPlan(input, { label: '진짜 그림' }, null, 'real-sketch')
    const plan = readBodyPlan(doc, '진짜 그림')
    expect(plan.chainKinds?.filter((chain) => chain.kind === 'limb')).toHaveLength(6)
    expect(plan.contacts).toEqual(expect.arrayContaining(['leg_l_2_down', 'leg_r_2_down']))
    const root = await mkdtemp(join(tmpdir(), 'aixel-sketch-real-'))
    roots.push(root)
    await createLibrary(root)
    const lib = await openLibrary(root)
    const id = await startBodyPlanFromSketch(lib, '진짜 그림', { sketchId: 'real', candidateId: 'run1' }, png, structure)
    let view = await openBodyPlan(lib, id)
    expect(view.fromSketch?.fit).toMatchObject({ width: input.width, height: input.height, scale: expect.any(Number), rest: expect.any(Object) })
    view = await actBodyPlan(lib, id, { type: 'confirm', hash: view.hash })
    expect(bodyMotionDefaults((await listBodyPlans(lib)).items).some((motion) => motion.id === `${id}-v1-walk`)).toBe(true)
  }, 30_000)

  it('그림 출처와 원본이 편집·되돌리기·다시 하기·확정·후보 재선택을 거쳐 남는다', async () => {
    const parts = spider(), png = picture(parts)
    const root = await mkdtemp(join(tmpdir(), 'aixel-sketch-draft-'))
    roots.push(root)
    const lib = await createLibrary(root)
    const source = { sketchId: 'sketch-1', candidateId: 'candidate-1' }
    const [id, again] = await Promise.all([
      startBodyPlanFromSketch(lib, '거미', source, png, { parts }),
      startBodyPlanFromSketch(lib, '거미', source, png, { parts })
    ])
    expect(again).toBe(id)
    let view = await openBodyPlan(lib, id)
    const origin = view.fromSketch
    expect(origin).toMatchObject({ ...source, fit: { width: 160, height: 128, rest: expect.any(Object), scale: expect.any(Number), ground: expect.any(Object) } })
    expect(await readFile(join(root, 'mannequin', 'bodies', id, 'sketch.png'))).toEqual(png)
    expect(JSON.parse(await readFile(join(root, 'mannequin', 'bodies', id, 'sketch.json'), 'utf8'))).toEqual({ parts })
    view = await actBodyPlan(lib, id, { type: 'edit', hash: view.hash, edit: { type: 'label', label: '고친 거미' } })
    view = await actBodyPlan(lib, id, { type: 'undo', hash: view.hash })
    view = await actBodyPlan(lib, id, { type: 'redo', hash: view.hash })
    view = await actBodyPlan(lib, id, { type: 'confirm', hash: view.hash })
    expect(view.fromSketch).toEqual(origin)
    expect((await listBodyPlans(lib)).items.find((item) => item.id === id)).toMatchObject({ label: '고친 거미', version: 1, problem: null })
    expect(await startBodyPlanFromSketch(lib, '새 이름', source, png, { parts })).toBe(id)
    view = await openBodyPlan(lib, id)
    expect(view.undoReason).toBe('그림에서 다시 짓기')
    view = await actBodyPlan(lib, id, { type: 'undo', hash: view.hash })
    expect(view.document.label).toBe('고친 거미')
    expect(view.fromSketch).toEqual(origin)
  }, 30_000)

  it('납작·넓적 부위는 두께만큼의 상자로, 맨 위 부위는 두께를 폭으로 짓고 단면이 없으면 예전 그대로 짓는다', () => {
    const plain = [
      part('body', null, [30, 50], [110, 50], 0), part('fin_near', 'body', [60, 55], [64, 80], 1),
      part('tail', 'body', [30, 50], [10, 45], 2), part('head', 'body', [110, 50], [125, 50], 3)
    ]
    const shaped = plain.map((p) => ({
      ...p, ...({ body: { section: 'round', depth: 1.8 }, fin_near: { section: 'flat', depth: 0.3 }, tail: { section: 'wide' }, head: { section: 'round', depth: 2 } } as const)[p.id]
    }))
    const shapeOf = (doc: Record<string, unknown>, id: string) =>
      ((doc.parts as { id: string; shapes: Record<string, unknown>[] }[]).find((p) => p.id === id)!.shapes[0]) as { kind: string; r?: number; size?: { x: number; y: number; z: number } }
    const before = draft(plain)
    expect(before.choices).toEqual({})
    const result = sketchToBody(picture(shaped), { parts: shaped })
    expect(result.choices).toEqual({ body: { depth: 1.8 }, fin_l: { shape: 'box', depth: 0.3 }, tail: { shape: 'box' } })
    const after = buildBodyPlan(result.input, { label: '고래', parts: result.choices }, null, 'whale-sketch')
    readBodyPlan(after, '고래')
    expect(shapeOf(before.document, 'fin_l').kind).toBe('capsule')
    const fin = shapeOf(after, 'fin_l')
    expect(fin.kind).toBe('box')
    expect(fin.size!.x).toBeCloseTo(shapeOf(before.document, 'fin_l').r! * 2 * 0.3, 2)
    expect(shapeOf(after, 'tail').kind).toBe('box')
    expect(shapeOf(after, 'head')).toEqual(shapeOf(before.document, 'head'))
    const torso = (doc: Record<string, unknown>) => shapeOf(doc, 'body').size!
    expect(torso(after).x / torso(before.document).x).toBeCloseTo(1.8, 1)
    expect(torso(after).y).toBeCloseTo(torso(before.document).y, 3)
  })

  it('등고선 그림을 초안과 함께 두고 다시 열어 읽으며, 없는 옛 초안은 null로 연다', async () => {
    const parts = spider(), png = picture(parts), volume = picture(parts.slice(0, 1))
    const root = await mkdtemp(join(tmpdir(), 'aixel-sketch-volume-'))
    roots.push(root)
    const lib = await createLibrary(root)
    const withVolume = await startBodyPlanFromSketch(lib, '거미', { sketchId: 's', candidateId: 'c1' }, png, { parts }, volume)
    const without = await startBodyPlanFromSketch(lib, '거미', { sketchId: 's', candidateId: 'c2' }, png, { parts })
    expect(await readFile(join(root, 'mannequin', 'bodies', withVolume, 'sketch-volume.png'))).toEqual(volume)
    const source = await readBodyPlanSketchSource(lib, withVolume)
    expect(source.volume).toBe(`data:image/png;base64,${volume.toString('base64')}`)
    expect(source.png).toBe(`data:image/png;base64,${png.toString('base64')}`)
    expect((await readBodyPlanSketchSource(lib, without)).volume).toBeNull()
  }, 30_000)
})
