import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Vector3 } from 'three'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { planView, setPartCurl } from '../../src/core/bodyPlanCharacter'
import { listBodyPlans, loadLibraryBodyPlans } from '../../src/core/bodyPlanLibrary'
import { writeExportBundle } from '../../src/core/exportBundle'
import { createLibrary, type Library } from '../../src/core/library'
import { actLibraryDoc, openLibraryDoc, startMotion } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { decodePng } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { poseSession } from '../../src/core/stages/motionPose'
import { prepareSketchDraw } from '../../src/core/stages/motionSketch'
import { curlingNow, poseModelHash } from '../../src/core/stages/taskInputs'
import { basicMotions } from '../../src/shared/basicMotions'
import { motionForBody, motionMatch, onPlanOf, withCurls } from '../../src/shared/bodyMotion'
import { bodyPlan, holdsPoses } from '../../src/shared/bodyPlan'
import { MANNEQUIN_STAGE, partDef, type MannequinFit, type MannequinPose } from '../../src/shared/mannequin'
import { flipPose, cutPose, previewFit, type MotionDoc } from '../../src/shared/mannequinMotion'
import { posedModel } from '../../src/shared/mannequinModel'
import { opaqueBox } from '../../src/shared/mannequinHandles'
import { projectMotion } from '../../src/shared/motionPoseChecks'
import { followsValues, matchedParts, templatesFor } from '../../src/shared/motionTemplates'
import { curlDrag, curlStep } from '../../src/shared/partCurl'
import { confirmTestStage } from '../fixtures/rigCharacter'
import { topDownPerson } from '../fixtures/topDownPerson'

const ref = (templateVersion: number) => ({ template: 'humanoid', templateVersion })
const fitOf = (version: number): MannequinFit => previewFit(ref(version), { azimuth: 270, elevation: 0 })
const roll: MotionDoc = { kind: 'motion', name: '구름', ...ref(2), loop: false, travel: 0, hit: null,
  cuts: ['a', 'b', 'c'].map((id) => ({ id, label: '', ms: 100 })),
  keys: { a: { pose: { 'torso.bend': 10 }, ease: 'linear' }, c: { pose: { 'torso.bend': 10, 'torso.curl': 120, 'torso.curl_side': 20 }, ease: 'step' } } }

describe('말기를 동작으로', () => {
  it('컷 사이를 잇고 좌우로 뒤집는다', () => {
    expect(cutPose(roll, 1)).toMatchObject({ 'torso.curl': 60, 'torso.curl_side': 10 })
    expect(flipPose(ref(2), roll.keys.c.pose)).toMatchObject({ 'torso.curl': 120, 'torso.curl_side': -20 })
  })

  it('말 수 없는 몸에는 말기만 빼고 옮기며 무엇이 빠지는지 알린다', () => {
    expect(motionMatch(roll, fitOf(1))).toMatchObject({ problem: null, omitted: ['몸통 말기'], uncurled: ['몸통 말기'] })
    expect(motionForBody(roll, fitOf(1))).toMatchObject({ templateVersion: 1, keys: { c: { pose: { 'torso.bend': 10 } } } })
    expect(motionForBody(roll, fitOf(1)).keys.c.pose).not.toHaveProperty('torso.curl')
    expect(matchedParts(roll, fitOf(1)).missing).toEqual(['몸통 말기'])
    expect(projectMotion(fitOf(1), roll).map(({ warnings }) => warnings.some((text) => text.includes('몸통 말기 빠짐')))).toEqual([false, true, true])
    expect(projectMotion(fitOf(2), roll).flatMap(({ warnings }) => warnings).filter((text) => text.includes('말기'))).toEqual([])
    expect([holdsPoses(ref(1), ref(2)), holdsPoses(ref(2), ref(1))]).toEqual([true, false])
  })

  it('1판 동작은 말기를 처음 넣을 때만 2판으로 옮긴다', () => {
    const old = { ...onPlanOf(roll, fitOf(1)) }
    expect(withCurls(old, fitOf(2))).toBe(old)
    const curled = { ...old, keys: { ...old.keys, c: roll.keys.c } }
    expect(withCurls(curled, fitOf(2)).templateVersion).toBe(2)
  })

  it('2판에서도 기본 동작이 모두 나오고 값을 따라간다', () => {
    expect(basicMotions(ref(2)).map(({ name }) => name)).toEqual(basicMotions(ref(1)).map(({ name }) => name))
    expect(templatesFor(ref(2))).toEqual(templatesFor(ref(1)))
    const walk = basicMotions(ref(2)).find(({ id }) => id === 'template:humanoid-walk')!.doc
    expect(walk.templateVersion).toBe(2)
    expect(followsValues(walk)).toBe(true)
    expect(basicMotions(ref(1)).every(({ doc }) => doc.templateVersion === 1)).toBe(true)
  })
})

describe('끌어서 말기', () => {
  const fit = fitOf(2)
  const def = partDef(bodyPlan('humanoid', 2)!, 'torso')!
  const torso = (pose: MannequinPose) => {
    const model = posedModel(fit, pose)
    return { part: model.parts.find(({ id }) => id === 'torso')!, world: model.world.get('torso')! }
  }

  it('끈 쪽으로 말리고, 끄는 도중에 다시 잡아도 같은 값에서 이어진다', () => {
    const { part, world } = torso({})
    const length = part.tip.length()
    expect(curlDrag(def, part, world, {}, new Vector3(0, 0, length / 2))).toEqual({ 'torso.curl': 75 })
    expect(curlDrag(def, part, world, {}, new Vector3(length / 5, 0, -length / 5))).toEqual({ 'torso.curl': -30, 'torso.curl_side': 30 })
    const bent = torso({ 'torso.curl': 90 })
    expect(curlDrag(def, bent.part, bent.world, { 'torso.curl': 90 }, new Vector3(0, 0, length / 5))).toEqual({ 'torso.curl': 120 })
    expect(curlDrag(def, bent.part, bent.world, { 'torso.curl': 90 }, new Vector3(0, 0, 9 * length))).toEqual({ 'torso.curl': 180 })
    expect(curlDrag(def, bent.part, bent.world, { 'torso.curl': 90 }, new Vector3(0, 0, -length * 0.6))).toEqual({})
  })

  it('방향키는 옆모습에서 좌우로 앞뒤 말기, 위아래로 옆 말기를 바꾼다', () => {
    const { part, world } = torso({})
    // The right side of the body toward the camera: its front is on the right of the screen.
    const press = (x: number, y: number) => curlStep(def, part, world, {}, { x, y }, 5, new Vector3(0, 0, 1), new Vector3(0, 1, 0))
    expect([press(1, 0), press(-1, 0), press(0, 1), press(0, -1)])
      .toEqual([{ 'torso.curl': 5 }, { 'torso.curl': -5 }, { 'torso.curl_side': 5 }, { 'torso.curl_side': -5 }])
  })
})

describe('캐릭터의 모형에서', () => {
  let temp: string, lib: Library, asset: AssetHandle
  const stage = () => new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  const fit = async () => mannequinLayer((await stage().readDraft()).document)!.layer.mannequin
  const turn = async (part: string, on: boolean) => setPartCurl(stage(), documentHash((await stage().readDraft()).document), part, on)
  beforeAll(async () => {
    registerBuiltinMethods()
    temp = await mkdtemp(join(tmpdir(), 'aixel-w232-'))
    lib = await createLibrary(join(temp, 'lib'), 'W232 말기')
    asset = await openAsset(lib, (await topDownPerson(lib)).assetId)
  }, 60_000)
  afterAll(() => rm(temp, { recursive: true, force: true }))

  it('몸통을 끄고 켜면 있던 판을 오가고, 되돌리기 한 번에 말린 값도 돌아온다', async () => {
    const start = await fit()
    if (start.templateVersion === 1) await turn('torso', true)
    const on = await fit()
    expect(on).toMatchObject(ref(2))
    const { document } = await stage().readDraft()
    const { index } = mannequinLayer(document)!
    await stage().applyEdit({ author: 'human', reason: '말기', baseHash: documentHash(document), changes: [{ type: 'value', path: ['layers', index, 'mannequin', 'rest', 'torso.curl'], before: null, after: 40 }] })
    const note = await turn('torso', false)
    // 「새 판 받기」 does not offer the app's 2판, which only curls more.
    expect((await planView(asset, await fit())).newer).toBeNull()
    expect(note).toContain('모형에 있던 말기 값은 뺐습니다')
    expect(await fit()).toMatchObject(ref(1))
    expect((await fit()).rest['torso.curl']).toBeUndefined()
    const { history, document: off } = await stage().readDraft()
    await stage().undoEdit({ id: history.done.at(-1)!, baseHash: documentHash(off), author: 'human' })
    expect(await fit()).toMatchObject({ ...ref(2), rest: { 'torso.curl': 40 } })
  })

  it('다른 부위는 이 캐릭터의 몸 틀을 만들어 켜고, 다음부터는 그 틀에 판을 더한다', async () => {
    const note = await turn('arm_l_up', true)
    expect(note).toContain('이 캐릭터용 몸 틀')
    const own = await fit()
    await loadLibraryBodyPlans(lib)
    expect(bodyPlan(own.template, own.templateVersion)!.parts.filter(({ curl }) => curl).map(({ id }) => id)).toEqual(['torso', 'arm_l_up', 'arm_r_up'])
    expect(own.rest['torso.curl']).toBe(40)
    expect(templatesFor(own).length).toBeGreaterThan(0)
    expect(holdsPoses(ref(1), own)).toBe(true)
    expect((await listBodyPlans(lib)).items.filter(({ builtIn }) => !builtIn)).toHaveLength(1)
  })

  it('켜고 끄는 것은 모양이 아니다: 관절과 부위는 그대로 두고, 확정한 모형의 자세에는 바로 쓰인다', async () => {
    const at = (template: string, templateVersion: number, body = {}) => async () => {
      const { document } = await stage().readDraft()
      const { layer, index } = mannequinLayer(document)!
      const mannequin = { ...layer.mannequin, template, templateVersion, rest: {}, body: { ...layer.mannequin.body, ...body } }
      return poseModelHash({ ...document, layers: document.layers.map((old, i) => i === index ? { ...layer, mannequin } : old) })
    }
    const own = await fit()
    const shape = await at('humanoid', 1)()
    expect(await at('humanoid', 2)()).toBe(shape)
    expect(await at(own.template, own.templateVersion)()).toBe(shape)
    expect(await at('humanoid', 2, { head: 0.2 })()).not.toBe(shape)
    const confirmed = { ...own, ...ref(2), rest: { 'torso.curl': 40 } }
    expect(await curlingNow(asset, confirmed)).toMatchObject({ template: own.template, templateVersion: own.templateVersion, rest: { 'torso.curl': 40 } })
    const quadruped = { ...own, template: 'quadruped', templateVersion: 1 }
    expect(await curlingNow(asset, quadruped)).toBe(quadruped)
  })

  it('새 사본은 켠 몸으로 만들어지고, 켜기 전의 문서도 말면 그 몸으로 저장된다', async () => {
    const session = await poseSession({ root: lib.root, assetId: asset.meta.assetId }, { type: 'create', name: '웅크리기', request: '' }, { resourceRoot: resolve(__dirname, '../..') })
    const view = session.view!
    const doc = view.document as MotionDoc
    expect(session.fit.template).toBe((await fit()).template)
    expect(doc.template).toBe(session.fit.template)
    const curled = { ...doc, ...ref(2), keys: { ...doc.keys, c1: { ...doc.keys.c1, pose: { 'arm_l_up.curl': 30, 'torso.curl': 90 } } } }
    const saved = await actLibraryDoc(lib, 'motion', view.id, { type: 'edit', hash: view.hash, reason: '말기', document: withCurls(curled, session.fit) })
    expect((saved.document as MotionDoc).keys.c1.pose).toEqual({ 'arm_l_up.curl': 30, 'torso.curl': 90 })
  })

  it('라이브러리의 새 사람 동작은 말 수 있는 몸으로 시작한다', async () => {
    expect((await openLibraryDoc(lib, 'motion', await startMotion(lib, 'humanoid-walk'))).document.templateVersion).toBe(2)
  })

  it('게임으로 보내는 모형 동작: 펴진 몸은 켜기 전과 바이트가 같고, 말린 몸은 휜 채로 간다', async () => {
    const { assetId } = await topDownPerson(lib)
    const other = await openAsset(lib, assetId)
    const where = { root: lib.root, assetId }
    const model = new StageStore<PixelDocument>(other, MANNEQUIN_STAGE)
    const toggle = async (on: boolean) => {
      await setPartCurl(model, documentHash((await model.readDraft()).document), 'torso', on)
      await confirmTestStage({ ...where, stageId: MANNEQUIN_STAGE })
    }
    const send = async (id: string, hash: string) => {
      const sent = await writeExportBundle(lib, assetId, { exportGameId: 't', modelPose: { id, hash } })
      return decodePng(await readFile(join(sent.dir, '공격-e.png')))
    }
    const fitNow = async () => mannequinLayer((await model.readDraft()).document)!.layer.mannequin
    if (holdsPoses(ref(2), await fitNow())) await toggle(false)
    const made = await poseSession(where, { type: 'create', name: '공격', request: '', template: 'humanoid-attack' }, { resourceRoot: resolve(__dirname, '../..') })
    const { id, hash } = made.view!
    const flat = await send(id, hash)
    await toggle(true)
    expect(Buffer.compare(Buffer.from((await send(id, hash)).data), Buffer.from(flat.data))).toBe(0)
    const doc = made.view!.document as MotionDoc
    const keys = Object.fromEntries(Object.entries(doc.keys).map(([cut, key]) => [cut, { ...key, pose: { ...key.pose, 'torso.curl': 120 } }]))
    const curled = await actLibraryDoc(lib, 'motion', id, { type: 'edit', hash, reason: '말기', document: withCurls({ ...doc, keys }, await fitNow()) })
    const bent = await send(id, curled.hash)
    // The curled trunk brings the head down: the top row of the sheet is lower.
    expect(opaqueBox(bent)!.top).toBeGreaterThan(opaqueBox(flat)!.top + 4)
  }, 30_000)

  it('시안 요청은 말 수 있는 몸에만 말린 참조와 말을 더한다', async () => {
    const root = resolve(__dirname, '../..')
    const ask = { name: '공중제비', request: '앞으로 돈다', ms: 800, turn: 'forward' as const }
    await mkdir(join(temp, 'plain'), { recursive: true })
    const plain = await prepareSketchDraw(fitOf(1), ask, root, join(temp, 'plain'))
    expect(plain.images).toHaveLength(2)
    expect(plain.prompt).not.toContain('첨부 3')
    const curled = await prepareSketchDraw(fitOf(2), ask, root, join(temp, 'curled'))
    expect(curled.images).toHaveLength(3)
    expect(curled.prompt).toContain('첨부 3처럼 등을')
    expect(decodePng(await readFile(curled.images[2])).width).toBe(1152)
  })
})
