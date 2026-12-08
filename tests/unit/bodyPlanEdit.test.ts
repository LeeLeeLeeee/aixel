import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { KeyRing, MANNEQUIN_LIBRARY_KEY } from '../../src/core/ai/keys'
import { callTool, type ToolContext } from '../../src/core/ai/tools'
import { openAsset } from '../../src/core/asset'
import { copyPlanForCharacter, planView, takeNewerPlan } from '../../src/core/bodyPlanCharacter'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { createLibrary, openLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { findRigLayer } from '../../src/core/methods/pixel/rigChanges'
import { blankImage, encodePng, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, createCharacter, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { bodyPlan, builtInBodyPlanSource, readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import { editStructure, testPoses, toParts, type BodyPlanStructureEdit, type NewChain } from '../../src/shared/bodyPlanEdit'
import { MANNEQUIN_STAGE, poseKeys, poseValueProblem, resolvePose, type MannequinFit } from '../../src/shared/mannequin'
import type { BodyPlanEdit } from '../../src/shared/mannequinLibrary'
import { fitWithin, templateGeometry } from '../../src/shared/mannequinModel'
import { cutPose, flipPose, type MotionDoc } from '../../src/shared/mannequinMotion'

type Raw = Record<string, unknown>
const pythonPath = process.env.AIXEL_TEST_PYTHON

/** Every number of the model at these body values, in tree order. */
function numbers(plan: ReturnType<typeof readBodyPlan>, body: Record<string, number>): number[] {
  return templateGeometry(plan, body).flatMap((p) => [
    ...p.joint.toArray(), ...p.tip.toArray(),
    ...p.prims.flatMap((q) => Object.values(q).flatMap((v) => (typeof v === 'number' ? [v] : v && typeof v === 'object' && 'toArray' in v ? (v as { toArray(): number[] }).toArray() : [])))
  ])
}

/** The edits that make a 용 from the app's 네발 (M11f 끝난 상태): wings with a web, two more tail segments, a tail chain, a fold. */
const DRAGON: BodyPlanStructureEdit[] = [
  { type: 'addPart', part: { parent: 'tail_3', id: 'tail_4', label: '꼬리 4', shape: 'capsule', kind: 'spine', length: 0.2, thick: 0.05, way: 'back', attach: 1, pair: false, bind: 'tail' } },
  { type: 'addPart', part: { parent: 'tail_4', id: 'tail_5', label: '꼬리 5', shape: 'capsule', kind: 'spine', length: 0.18, thick: 0.04, way: 'back', attach: 1, pair: false, bind: 'tail' } },
  { type: 'chain', chain: { kind: 'segments', name: 'tail', parts: ['tail_1', 'tail_2', 'tail_3', 'tail_4', 'tail_5'], web: [], spread: 'tip', pair: false } },
  { type: 'addPart', part: { parent: 'chest', id: 'wing_l_1', label: '날개 1', shape: 'capsule', kind: 'wing', length: 0.45, thick: 0.06, way: 'out', attach: 0.6, pair: true, bind: null } },
  { type: 'addPart', part: { parent: 'wing_l_1', id: 'wing_l_2', label: '날개 2', shape: 'capsule', kind: 'bend', length: 0.5, thick: 0.05, way: 'out', attach: 1, pair: true, bind: null } },
  { type: 'addPart', part: { parent: 'wing_l_1', id: 'wing_l_web', label: '날개 막', shape: 'flat', kind: 'fixed', length: 0.8, thick: 0.4, way: 'out', attach: 0.2, pair: true, bind: null } },
  { type: 'chain', chain: { kind: 'wing', name: 'wing_l', parts: ['wing_l_1', 'wing_l_2'], web: ['wing_l_web'], spread: 'even', pair: true } }
]

describe('M11f 몸 틀 편집', () => {
  it('앱 계산 틀을 부위 식으로 펼쳐도 모형의 숫자, 각도, 사슬, 닿는 곳이 같다', () => {
    for (const id of ['humanoid', 'quadruped']) {
      const raw = builtInBodyPlanSource(id, 1)!
      const before = readBodyPlan(raw, id)
      const after = readBodyPlan(toParts(raw), id)
      expect(after.geometry).toBe('parts')
      expect(after.parts.map((p) => [p.id, p.parent, p.side, p.angles, p.move])).toEqual(before.parts.map((p) => [p.id, p.parent, p.side, p.angles, p.move]))
      expect(after.chains).toEqual(before.chains)
      expect(after.contacts).toEqual(before.contacts)
      expect(after.slots).toEqual(before.slots)
      expect(after.sidePairs).toEqual(before.sidePairs)
      for (const body of [{}, Object.fromEntries(before.body.map((b) => [b.id, b.max])), Object.fromEntries(before.body.map((b) => [b.id, b.min]))]) {
        const a = numbers(before, body)
        const b = numbers(after, body)
        expect(b).toHaveLength(a.length)
        b.forEach((n, i) => expect(Math.abs(n - a[i]), `${id} ${i}`).toBeLessThan(1e-9))
      }
    }
  })

  it('네발에서 날개와 꼬리 마디를 더해 용을 만들고, 사슬과 시험 자세가 생긴다', () => {
    let doc = builtInBodyPlanSource('quadruped', 1)!
    for (const e of DRAGON) doc = editStructure(doc, e).document
    const plan = readBodyPlan(doc, '용')
    expect(plan.parts.map((p) => p.id)).toEqual(expect.arrayContaining(['tail_5', 'wing_l_1', 'wing_r_1', 'wing_l_2', 'wing_r_2', 'wing_l_web', 'wing_r_web']))
    expect(plan.parts.find((p) => p.id === 'wing_r_2')!.parent).toBe('wing_r_1')
    expect(plan.chainKinds!.map((c) => c.name)).toEqual(['fl_l', 'fl_r', 'hl_l', 'hl_r', 'tail', 'wing_l', 'wing_r'])
    expect(testPoses(plan).map((t) => t.label)).toEqual(['서기', 'fl_l 끝까지 굽히기', 'fl_r 끝까지 굽히기', 'hl_l 끝까지 굽히기', 'hl_r 끝까지 굽히기', 'tail 끝까지 굽히기', 'wing_l 끝까지 굽히기', 'wing_r 끝까지 굽히기'])
    // The wing starts at the chest's side, the right one mirrored.
    registerBodyPlans([{ ...plan, id: '~t-dragon' }])
    const geo = templateGeometry({ ...plan, id: '~t-dragon' }, {})
    expect(geo.find((p) => p.id === 'wing_l_1')!.joint.x).toBeGreaterThan(0)
    expect(geo.find((p) => p.id === 'wing_r_1')!.joint.x).toBeCloseTo(-geo.find((p) => p.id === 'wing_l_1')!.joint.x, 9)
  })

  it('사슬 종류가 맞지 않거나 빈 사슬, 짝 없는 좌우 사슬은 글로 거절한다', () => {
    const doc = builtInBodyPlanSource('quadruped', 1)!
    const chain = (c: Partial<NewChain>) => () => editStructure(doc, { type: 'chain', chain: { kind: 'limb', name: 'x', parts: [], web: [], spread: 'even', pair: false, ...c } })
    expect(chain({ parts: [] })).toThrow('사슬을 만들 수 없습니다: 두 마디 다리 사슬에 넣을 부위를 골라 주세요')
    expect(chain({ parts: ['chest', 'tail_1'] })).toThrow('사슬을 만들 수 없습니다: 두 마디 다리 x는 부모와 자식인 두 부위입니다')
    expect(chain({ kind: 'segments', parts: ['tail_1'] })).toThrow('여러 마디는 2–8마디입니다')
    expect(chain({ kind: 'segments', parts: ['tail_1', 'tail_3'] })).toThrow('여러 마디 x의 마디는 앞 마디의 자식으로 이어집니다')
    expect(chain({ kind: 'wing', parts: ['fl_l_up', 'fl_l_lo'] })).toThrow('날개 사슬에는 막 부위도 골라 주세요')
    expect(chain({ kind: 'segments', parts: ['tail_1', 'tail_2'], pair: true })).toThrow('좌우 짝 사슬은 왼쪽 부위(_l)로 만듭니다')
    expect(() => editStructure(doc, { type: 'control', id: 'c', label: '빈', pair: false, pose: {} })).toThrow('조절값을 만들 수 없습니다: 자세에서 돌린 각도가 없습니다')
    expect(() => editStructure(doc, { type: 'removePart', part: 'spine', children: true })).toThrow('맨 위 부위는 뺄 수 없습니다')
  })

  it('부위를 빼면 자식, 사슬, 닿는 곳, 조절값을 함께 고친다', () => {
    let doc = builtInBodyPlanSource('quadruped', 1)!
    for (const e of DRAGON) doc = editStructure(doc, e).document
    doc = editStructure(doc, { type: 'control', id: 'tail_curl', label: '꼬리 말기', pair: false, pose: { 'tail_4.bend': 20, 'tail_5.bend': 30 } }).document
    doc = editStructure(doc, { type: 'contact', part: 'wing_l_2', way: 'slide' }).document
    // Only the part: tail_5 hangs on tail_3 where it was, the tail chain keeps its linked segments, the control keeps tail_5.
    const only = editStructure(doc, { type: 'removePart', part: 'tail_4', children: false })
    const onlyPlan = readBodyPlan(only.document, '용')
    expect(onlyPlan.parts.find((p) => p.id === 'tail_5')!.parent).toBe('tail_3')
    expect(onlyPlan.chainKinds!.find((c) => c.name === 'tail')).toMatchObject({ parts: ['tail_1', 'tail_2', 'tail_3', 'tail_5'] })
    expect(onlyPlan.controls![0].at).toEqual({ 'tail_5.bend': 30 })
    expect(only.reason).toBe('부위 빼기: 꼬리 4 · 함께 고침: 사슬 tail, 조절값 꼬리 말기')
    // With its children: the wing chain and the 미끄러짐 go, on both sides.
    const wing = editStructure(doc, { type: 'removePart', part: 'wing_l_1', children: true })
    const wingPlan = readBodyPlan(wing.document, '용')
    expect(wingPlan.parts.some((p) => p.id.startsWith('wing_'))).toBe(false)
    expect(wingPlan.chainKinds!.some((c) => c.kind === 'wing')).toBe(false)
    expect(wingPlan.contactWays).toEqual({ fl_l_foot: 'plant', fl_r_foot: 'plant', hl_l_foot: 'plant', hl_r_foot: 'plant' })
    expect(wing.reason).toBe('부위 빼기: 날개 1 외 자식 2개 · 함께 고침: 사슬 wing_l, 닿는 곳 wing_l_2')
  })

  it('좌우 접기 조절값: 키 검사, 보간, 합치기와 범위 끝, 뒤집기가 한곳의 규칙을 쓴다', () => {
    let doc = builtInBodyPlanSource('quadruped', 1)!
    for (const e of DRAGON) doc = editStructure(doc, e).document
    doc = editStructure(doc, { type: 'control', id: 'wing_fold', label: '날개 접기', pair: true, pose: { 'wing_l_1.sweep': -40, 'wing_l_2.bend': 120, 'chest.twist': 10, 'wing_r_2.bend': 5 } }).document
    const plan = { ...readBodyPlan(doc, '용'), id: '~t-fold' }
    registerBodyPlans([plan])
    const ref = { template: plan.id, templateVersion: plan.version }
    expect(plan.controls!.map((c) => [c.id, c.label, c.mirror])).toEqual([['wing_fold_l', '왼 날개 접기', 'wing_fold_r'], ['wing_fold_r', '오른 날개 접기', 'wing_fold_l']])
    // The right twin: the right parts' angles, the middle part's turn across the body the other way; the right pose value is left out.
    expect(plan.controls![1].at).toEqual({ 'wing_r_1.sweep': -40, 'wing_r_2.bend': 120, 'chest.twist': -10 })
    expect(poseKeys(plan).filter((k) => k.key.startsWith('@')).map((k) => [k.key, k.label, k.min, k.max])).toEqual([['@wing_fold_l', '왼 날개 접기', 0, 1], ['@wing_fold_r', '오른 날개 접기', 0, 1]])
    expect(poseValueProblem(plan, '@wing_fold_l', 0.5)).toBeNull()
    expect(poseValueProblem(plan, '@wing_fold_l', 2)).toBe('조절값 왼 날개 접기는 0–1입니다')
    expect(poseValueProblem(plan, '@nothing', 1)).toContain('값이 없습니다')
    // Angle + value × at, then the range: wing_l_2.bend 100 + 0.5 × 120 = 160 stops at 150.
    expect(resolvePose(plan, { '@wing_fold_l': 0.5, 'wing_l_2.bend': 100, 'wing_l_1.sweep': 10 })).toEqual({ 'wing_l_2.bend': 150, 'wing_l_1.sweep': -10, 'chest.twist': 5 })
    // Interpolated like an angle; a key without the control blends from 0.
    const motion: MotionDoc = {
      kind: 'motion', name: '접기', template: plan.id, templateVersion: 1, loop: false, travel: 0, hit: null,
      cuts: [{ id: 'a', label: '1', ms: 100 }, { id: 'b', label: '2', ms: 100 }, { id: 'c', label: '3', ms: 100 }],
      keys: { a: { pose: {}, ease: 'linear' }, c: { pose: { '@wing_fold_l': 1 }, ease: 'linear' } }
    }
    expect(cutPose(motion, 1)).toEqual({ '@wing_fold_l': 0.5 })
    expect(flipPose(ref, { '@wing_fold_l': 0.7, 'chest.twist': 4 })).toEqual({ '@wing_fold_r': 0.7, 'chest.twist': -4 })
    expect(flipPose(ref, flipPose(ref, { '@wing_fold_l': 0.7 }))).toEqual({ '@wing_fold_l': 0.7 })
  })

  describe('라이브러리에서', () => {
    let lib: Library
    beforeAll(async () => {
      registerBuiltinMethods()
      const root = await mkdtemp(join(tmpdir(), 'aixel-m11f-'))
      await createLibrary(root)
      lib = await openLibrary(root)
    })
    afterAll(async () => {
      if (lib) await rm(lib.root, { recursive: true, force: true })
    })

    const act = async (id: string, edit: BodyPlanEdit) => actBodyPlan(lib, id, { type: 'edit', hash: (await openBodyPlan(lib, id)).hash, edit })

    it('편집 기록: 되돌리기와 다시 하기가 한 걸음씩 가고, 확정한 판 번호는 그대로다', async () => {
      const id = await startBodyPlan(lib, { plan: { id: 'quadruped', version: 1 } }, '기록 시험')
      const start = await openBodyPlan(lib, id)
      expect(start.undoReason).toBeNull()
      await act(id, DRAGON[0])
      const two = await act(id, DRAGON[1])
      expect(two.undoReason).toBe('부위 더하기: 꼬리 5')
      const back = await actBodyPlan(lib, id, { type: 'undo', hash: two.hash })
      expect(back.undoReason).toBe('부위 더하기: 꼬리 4')
      expect(back.redoReason).toBe('부위 더하기: 꼬리 5')
      expect((back.document.parts as Raw[]).some((p) => p.id === 'tail_5')).toBe(false)
      const again = await actBodyPlan(lib, id, { type: 'redo', hash: back.hash })
      expect(again.hash).toBe(two.hash)
      const first = await actBodyPlan(lib, id, { type: 'undo', hash: (await actBodyPlan(lib, id, { type: 'undo', hash: again.hash })).hash })
      // Back to the app's 네발 as written (v1 math), nothing left to take back.
      expect(first.document.geometry).toBe('quadruped-v1')
      expect(first.undoReason).toBeNull()
      await expect(actBodyPlan(lib, id, { type: 'undo', hash: first.hash })).rejects.toThrow('되돌릴 편집이 없습니다.')
      const bad = await act(id, { type: 'chain', chain: { kind: 'limb', name: 'x', parts: ['chest', 'tail_1'], web: [], spread: 'even', pair: false } }).catch((e: Error) => e.message)
      expect(bad).toBe('사슬을 만들 수 없습니다: 두 마디 다리 x는 부모와 자식인 두 부위입니다')
      expect((await openBodyPlan(lib, id)).hash).toBe(first.hash)
    })

    it('조절값을 MCP로 키에 넣고 다시 읽으면 같은 값이고, 뒤집기와 계산 컷도 같은 규칙이다', async () => {
      const id = await startBodyPlan(lib, { plan: { id: 'quadruped', version: 1 } }, '접는 용')
      for (const e of DRAGON) await act(id, e)
      await act(id, { type: 'control', id: 'wing_fold', label: '날개 접기', pair: true, pose: { 'wing_l_1.sweep': -40, 'wing_l_2.bend': 120 } })
      await actBodyPlan(lib, id, { type: 'confirm', hash: (await openBodyPlan(lib, id)).hash })
      const motion: MotionDoc = {
        kind: 'motion', name: '접기', template: id, templateVersion: 1, loop: false, travel: 0, hit: null,
        cuts: [{ id: 'a', label: '1', ms: 100 }, { id: 'b', label: '2', ms: 100 }, { id: 'c', label: '3', ms: 100 }],
        keys: { a: { pose: {}, ease: 'linear' }, c: { pose: {}, ease: 'linear' } }
      }
      const dir = join(lib.root, 'mannequin', 'motions', 'fold')
      await mkdir(join(dir, 'versions'), { recursive: true })
      await writeFile(join(dir, 'draft.json'), JSON.stringify({ schemaVersion: 1, document: motion, done: [], undone: [] }))
      const keys = new KeyRing()
      const key = keys.issue({ runId: 'r1', libraryRoot: lib.root, assets: [], stageId: MANNEQUIN_LIBRARY_KEY, permission: 'edit', mannequinDoc: { kind: 'motion', id: 'fold' } })
      const ctx: ToolContext = { key, isLive: () => keys.isLive(key.token) }
      const read = await callTool(ctx, 'mannequin_read', {})
      expect(read.text).toContain('@wing_fold_l = 왼 날개 접기 0–1: wing_l_1.sweep -40° · wing_l_2.bend 120° · 짝 @wing_fold_r')
      const hash = /문서 해시\(baseHash\): (\S+)/.exec(read.text)![1]
      await expect(callTool(ctx, 'mannequin_pose', { baseHash: hash, cut: 'c', reason: '너무 큼', values: { '@wing_fold_l': { before: 0, after: 1.5 } } })).rejects.toThrow('0–1')
      await callTool(ctx, 'mannequin_pose', { baseHash: hash, cut: 'c', reason: '왼 날개 접기', values: { '@wing_fold_l': { before: 0, after: 0.8 } } })
      const again = await callTool(ctx, 'mannequin_read', {})
      expect(again.text).toContain('@wing_fold_l=0.8')
      // The cut between: 0.4, from 0 at the key without it.
      expect(again.text).toContain('지금 값: @wing_fold_l=0.4')
      const hash2 = /문서 해시\(baseHash\): (\S+)/.exec(again.text)![1]
      await callTool(ctx, 'mannequin_pose_set', { baseHash: hash2, reason: '뒤집기', actions: [{ op: 'flip', cut: 'c' }] })
      expect((await callTool(ctx, 'mannequin_read', {})).text).toContain('@wing_fold_r=0.8')
    })

    it.skipIf(!pythonPath)('용 틀로 캐릭터를 만들어 05 → 06을 확정하고, 새 판 받기와 이 캐릭터용 몸 틀을 쓴다', async () => {
      const root = lib.root
      await import('../../src/core/fsx').then(({ writeJsonAtomic }) => writeJsonAtomic(join(root, 'profiles', 'q.json'), {
        schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
        palette: null, style: null, characters: [], items: []
      }))
      const id = await startBodyPlan(lib, { plan: { id: 'quadruped', version: 1 } }, '용')
      for (const e of DRAGON) await act(id, e)
      const confirmed = await actBodyPlan(lib, id, { type: 'confirm', hash: (await openBodyPlan(lib, id)).hash })
      expect(confirmed.version).toBe(1)
      const ref = { template: id, templateVersion: 1 }
      const plan = bodyPlan(id, 1)!
      const { asset } = await createCharacter(root, { name: '용 시험', request: '용', gameId: 'q', partRig: 'custom', bodyPlan: { id, version: 1 }, mannequin: true, directionSet: 'quarter' })
      const assetId = asset.meta.assetId
      const target = (stageId: string) => ({ root, assetId, stageId })
      const SIZE = 128
      const base = { ...initialFit(ref, { azimuth: 315, elevation: 30 }, blankImage(SIZE, SIZE)), rest: { 'wing_l_1.flap': 60, 'wing_r_1.flap': 60 } }
      const fit: MannequinFit = { ...base, ...fitWithin(base, { left: 10, top: 14, right: SIZE - 11, bottom: SIZE - 9 }) }
      const picture: Rgba = guideImage(fit, fit.rest, SIZE, SIZE, { joints: false })
      const colors = new Set<string>()
      for (let i = 0; i < picture.data.length; i += 4) if (picture.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => picture.data[i + c].toString(16).padStart(2, '0')).join('')}`)
      const touch = new StageStore<PixelDocument>(asset, '04-touch')
      await touch.createDraft(pixelDocument(SIZE, SIZE, [...colors], await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [], startedFrom: null })
      await touch.commitVersion('human')
      const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
      await openStage(target(MANNEQUIN_STAGE))
      const draft = await model.readDraft()
      const found = mannequinLayer(draft.document)!
      await model.saveEdit({ author: 'human', reason: '04 자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
      const confirm = async (stageId: string) => confirmStage(target(stageId), (await openStage(target(stageId))).draft!.documentHash)
      const run = async (stageId: string) => {
        const prepared = await prepareStageRun({ target: target(stageId), worker: { type: 'app', job: 'script', name: '스크립트' }, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
        await acceptPixelStage(prepared, await runPixelStage(prepared, await mkdtemp(join(tmpdir(), `aixel-m11f-${stageId}-`))), `r-${stageId}`)
      }
      await confirm(MANNEQUIN_STAGE)
      await run('05-joints')
      const skeleton = findRigLayer((await new StageStore<PixelDocument>(asset, '05-joints').readDraft()).document)!.skeleton!
      expect(skeleton.bones.map((b) => b.id).sort()).toEqual(plan.parts.map((p) => p.id).sort())
      await confirm('05-joints')
      await run('06-parts')
      await confirm('06-parts')
      expect((await openStage(target('06-parts'))).state).toBe('confirmed')

      // v2 of the plan: offered on the 모형 stage, taken only when asked.
      await act(id, { type: 'contact', part: 'tail_5', way: 'slide' })
      await actBodyPlan(lib, id, { type: 'confirm', hash: (await openBodyPlan(lib, id)).hash })
      const fitNow = mannequinLayer((await model.readDraft()).document)!.layer.mannequin
      expect((await planView(asset, fitNow)).newer).toBe(2)
      await takeNewerPlan(model, documentHash((await model.readDraft()).document))
      const moved = mannequinLayer((await model.readDraft()).document)!.layer.mannequin
      expect([moved.template, moved.templateVersion]).toEqual([id, 2])
      expect(moved.rest).toEqual(fit.rest)
      expect((await openAsset(lib, assetId)).meta.bodyPlan).toEqual({ id, version: 2 })
      expect((await openBodyPlan(lib, id)).users).toEqual([{ assetId, name: '용 시험', version: 2 }])

      // 이 캐릭터용 몸 틀: a copy confirmed as v1, the 모형 moved onto it in one step.
      const fresh = await openAsset(lib, assetId)
      const own = await copyPlanForCharacter(new StageStore<PixelDocument>(fresh, MANNEQUIN_STAGE), documentHash((await model.readDraft()).document))
      const ownFit = mannequinLayer((await model.readDraft()).document)!.layer.mannequin
      expect([ownFit.template, ownFit.templateVersion]).toEqual([own, 1])
      expect((await openBodyPlan(lib, own)).draft.label).toBe('용 시험 몸')
      expect((await openAsset(lib, assetId)).meta.bodyPlan).toEqual({ id: own, version: 1 })
    }, 600_000)
  })
})
