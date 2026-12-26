import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { finishedPose, stagePose, type PoseRun } from '../../src/core/ai/motionPoseRun'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { hashJson } from '../../src/core/hash'
import { createLibrary, type Library } from '../../src/core/library'
import { copyMotion, openLibraryDoc } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, decodePng, encodePng, pixelAt } from '../../src/core/png'
import { lookOf, poseContext, poseSession } from '../../src/core/stages/motionPose'
import { prepareSketchDraw, prepareSketchRead, saveDrawnSketch, sideSheet, sketchAction } from '../../src/core/stages/motionSketch'
import { sentMiddles } from '../../src/core/stages/poseMotion'
import { prepareStageRun } from '../../src/core/stages/runs'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { motionLength, previewFit, type MotionDoc } from '../../src/shared/mannequinMotion'
import { shareTime, sketchMotion, type MotionSketchAsk } from '../../src/shared/motionSketch'
import { cutBetween } from '../../src/shared/physicsFix'
import { topDownPerson } from '../fixtures/topDownPerson'

const resourceRoot = resolve(__dirname, '../..')
const ask: MotionSketchAsk = { name: '공중제비', request: '뛰어올라 앞으로 한 바퀴 돈다', ms: 800, turn: 'forward' }
const RUN = '20261226101010-0123abcd'
let temp: string
let lib: Library
let asset: AssetHandle
const target = () => ({ root: lib.root, assetId: asset.meta.assetId })
const pose = (action: Parameters<typeof poseSession>[1]) => poseSession(target(), action, { resourceRoot })
const sketches = async () => sketchAction(asset, (await lookOf(asset)).copies, { type: 'list' })

async function draw(id: string, moments?: unknown): Promise<void> {
  const work = join(temp, id)
  await mkdir(join(work, 'out'), { recursive: true })
  const sheet = blankImage(48, 32)
  sheet.data.fill(200)
  for (let i = 3; i < sheet.data.length; i += 4) sheet.data[i] = 255
  await writeFile(join(work, 'out/candidate-1.png'), encodePng(sheet))
  if (moments) await writeFile(join(work, 'out/moments.json'), JSON.stringify(moments))
  await saveDrawnSketch(asset, ask, work, id, () => undefined)
}

beforeAll(async () => {
  registerBuiltinMethods()
  temp = await mkdtemp(join(tmpdir(), 'aixel-w228-'))
  lib = await createLibrary(join(temp, 'lib'), 'W228 시안')
  asset = await openAsset(lib, (await topDownPerson(lib)).assetId)
}, 60_000)
afterAll(() => rm(temp, { recursive: true, force: true }))

describe('8컷 시안', () => {
  it('시간 비율을 나눠도 전체 시간이 맞는다', () => {
    for (const total of [800, 777, 200]) {
      const times = shareTime([90, 130, 70, 70, 90, 70, 140, 1], total)
      expect(times.reduce((a, b) => a + b, 0)).toBe(total)
      expect(Math.min(...times)).toBeGreaterThanOrEqual(20)
    }
  })

  it('그림 요청에는 몸과 칸 그림, 고른 방향과 한 장 제한이 들어간다', async () => {
    const run = await prepareSketchDraw((await poseContext(asset)).fit, ask, resourceRoot, join(temp, 'ask'))
    expect(run).toMatchObject({ draws: 1, design: true, write: true })
    expect(run.prompt).toContain('시계 방향')
    expect(run.prompt).toContain('총 1장까지만')
    const [body, grid] = await Promise.all(run.images.map(async (file) => decodePng(await readFile(file))))
    expect([grid.width, grid.height]).toEqual([1536, 1024])
    // The standing body is in the picture, above the floor.
    expect(new Set(Array.from({ length: 512 }, (_, y) => pixelAt(body, 192, y))).size).toBeGreaterThan(3)
    expect(pixelAt(body, 192, 500)).toBe('#ffffff')
  })

  it('시안을 받고 버리는 동안 동작 사본이 생기지 않는다', async () => {
    await draw(RUN)
    const [sketch] = await sketches()
    expect(sketch).toMatchObject({ id: RUN, name: '공중제비', turn: 'forward' })
    expect(sketch.cuts.map(({ ms }) => ms)).toEqual(Array(8).fill(100))
    expect(await sketchAction(asset, [], { type: 'discard', id: RUN })).toEqual([])
    expect((await lookOf(asset)).copies).toEqual([])
    await expect(sketchAction(asset, [], { type: 'discard', id: '../stages' })).rejects.toThrow('시안 id')
  })

  it('사이 컷으로 바꿔도 전체 시간이 같고, 그 칸은 가려서 읽히며, 시안을 지워도 동작이 열린다', async () => {
    await draw(RUN, [90, 130, 70, 70, 90, 70, 140, 120].map((time, i) => ({ label: `${i + 1}째`, time, air: i > 1 && i < 6 })))
    const [sketch] = await sketches()
    const total = motionLength(sketch.cuts)
    const cuts = sketch.cuts.map((cut, i) => i === 3 ? { ...cut, between: true as const } : i === 4 ? { ...cut, star: true as const } : i === 7 ? { ...cut, between: true as const } : cut)
    const [marked] = await sketchAction(asset, [], { type: 'save', id: RUN, sketch: { name: sketch.name, turn: sketch.turn, cuts } })
    expect(marked.cuts.map(({ between }) => !!between)).toEqual([false, false, false, true, false, false, false, false])

    const session = await pose({ type: 'create', name: marked.name, request: marked.request, sketch: RUN })
    const { id, document } = session.view!
    const doc = document as MotionDoc
    expect(motionLength(doc.cuts)).toBe(total)
    expect(total).toBe(800)
    expect(Object.keys(doc.keys)).toEqual(['c1', 'c2', 'c3', 'c5', 'c6', 'c7', 'c8'])
    expect(doc).toMatchObject({ loop: false, travel: 0, hit: null, turn: 'forward' })
    expect(doc.cuts.map(({ air }) => !!air)).toEqual([false, false, true, true, true, true, false, false])
    expect((await sketches())[0].poseId).toBe(id)

    // W232: a turning cut is lined up on the lengths this character is sent with.
    const middlesOf = (await sentMiddles(asset, await poseContext(asset, id)))!
    const shifted = (z: number): MotionDoc => ({ ...doc, keys: { ...doc.keys, c5: { pose: { 'root.pitch': 180, 'root.y': 0.4, 'root.z': z }, ease: 'linear' } } })
    expect(middlesOf(doc)).toHaveLength(8)
    expect(middlesOf(shifted(0.5))[4]).toBeGreaterThan(middlesOf(shifted(0))[4] + 1)

    const work = join(temp, 'read')
    await mkdir(work, { recursive: true })
    const read = (await prepareSketchRead(asset, RUN, doc, '손목을 세운다', resourceRoot, work))!
    expect(read.prompt).toMatch(/별표 컷: 5[\s\S]*사이 컷: 4/)
    expect(read.prompt).toContain('손목을 세운다')
    const image = decodePng(await readFile(read.images[0]))
    expect([pixelAt(image, 30, 8), pixelAt(image, 40, 8), pixelAt(image, 6, 24)]).toEqual(['#c8c8c8', '#808080', '#c8c8c8'])

    // W233: a cut added on the pose screen is not in the sketch.
    const nine = cutBetween(doc, 1)!
    const again = (await prepareSketchRead(asset, RUN, nine, '', resourceRoot, work))!
    expect(again.prompt).toMatch(/컷 2=2번 칸, 컷 3=시안에 없음[^,]*, 컷 4=3번 칸[\s\S]*컷 9=8번 칸[\s\S]*별표 칸: 5/)
    const [eightRows, nineRows] = [doc, nine].map((motion) => sideSheet(previewFit(motion, { azimuth: 270, elevation: 0 }), motion))
    expect([nineRows.width, nineRows.height / 3]).toEqual([eightRows.width, eightRows.height / 2])

    const request = { target: { ...target(), stageId: MANNEQUIN_STAGE }, worker: { type: 'cli' as const, choice: { tool: 'codex' as const, model: null, account: null, effort: null } }, seenDraftHash: null,
      task: { kind: 'motionDraft' as const, name: marked.name, request: '', cuts: 8, loop: false, poseId: id } }
    expect((await prepareStageRun({ ...request, task: { ...request.task, request: marked.request } }, { resourceRoot })).poseRun?.sketch).toBe(RUN)
    await sketchAction(asset, [], { type: 'discard', id: RUN })
    expect((await pose({ type: 'open', id })).view!.document).toEqual(doc)
    expect((await prepareStageRun({ ...request, task: { ...request.task, request: marked.request } }, { resourceRoot })).poseRun?.sketch).toBeUndefined()
  })

  it('저장한 내 동작은 도는 방향과 사이 컷을 지키고, 다른 캐릭터에서 사본이 된다', async () => {
    const [copy] = (await lookOf(asset)).copies
    const kept = await copyMotion(lib, copy.id, '공중제비 저장')
    const other = await openAsset(lib, (await topDownPerson(lib)).assetId)
    const session = await poseSession({ root: lib.root, assetId: other.meta.assetId }, { type: 'create', name: '돌기', request: '', source: { id: kept, version: 0 } }, { resourceRoot })
    const saved = (await openLibraryDoc(lib, 'motion', kept)).document as MotionDoc
    const doc = session.view!.document as MotionDoc
    expect(doc.turn).toBe('forward')
    expect(Object.keys(doc.keys)).toEqual(Object.keys(saved.keys))
    expect(session.copies[0].sketch).toBeUndefined()
  })

  it('Codex가 아닌 AI로는 그림을 요청하지 않는다', async () => {
    await expect(prepareStageRun({ target: { ...target(), stageId: MANNEQUIN_STAGE }, worker: { type: 'cli', choice: { tool: 'claude', model: null, account: null, effort: null } }, seenDraftHash: null,
      task: { kind: 'motionSketch', ...ask } }, { resourceRoot })).rejects.toThrow('Codex')
  })
})

describe('시안에서 자세 읽기', () => {
  const base = (): MotionDoc => sketchMotion({ ...ask, cuts: Array.from({ length: 8 }, (_, i) => ({
    id: `c${i + 1}`, label: '', ms: 100, ...(i > 1 && i < 6 && { air: true as const }), ...(i === 3 && { between: true as const }) })) }, { template: 'humanoid', templateVersion: 1 })
  const runOn = (document: MotionDoc): PoseRun => ({ assetId: 'a', resourceRoot, edits: [], sketch: RUN,
    base: { kind: 'motion', id: 'motion-pose-1', document, hash: hashJson(document), version: null, undoReason: null, redoReason: null, confirmWhy: null } })
  const posed = (doc: MotionDoc, values: Record<string, number>): MotionDoc => ({ ...doc, keys: { ...doc.keys,
    ...Object.fromEntries(Object.entries(values).map(([id, pitch]) => [id, { pose: { 'root.pitch': pitch, 'root.y': 0.4 }, ease: 'linear' as const }])) } })

  it('사람이 정한 컷 시간, 사이 컷, 도는 방향과 잠근 컷은 다시 읽어도 그대로다', () => {
    const doc = base()
    doc.cuts[4].held = 'person'
    const run = runOn(doc)
    const { hash } = run.base
    const next = (change: Partial<MotionDoc>) => () => stagePose(run, hash, { ...doc, ...change }, '시험')
    expect(next({ cuts: doc.cuts.map((cut, i) => i ? cut : { ...cut, ms: 200 }) })).toThrow('사람이 정했습니다')
    expect(next({ keys: { ...doc.keys, c4: { pose: {}, ease: 'linear' } } })).toThrow('사람이 정했습니다')
    expect(next({ turn: 'back' })).toThrow('사람이 정했습니다')
    expect(next({ keys: { ...doc.keys, c5: { pose: { 'torso.bend': 20 }, ease: 'linear' } } })).toThrow('사람이 고친 컷')
    expect(next({ cuts: doc.cuts.map((cut) => cut.id === 'c3' ? { ...cut, support: ['foot_l'] } : cut) })).toThrow('뜬 컷')
    expect(next({ keys: { ...doc.keys, c8: { pose: { 'neck.y': 0.03 }, ease: 'linear' } } })).toThrow('c8 neck.y: 부위 위치는 옮기지 않습니다')
    expect(run.edits).toEqual([])
    stagePose(run, hash, { ...doc, keys: { ...doc.keys, c2: { pose: { 'torso.bend': 20 }, ease: 'linear' } } }, '시험')
    expect(run.edits).toHaveLength(1)
  })

  it('컷 이름은 읽은 모형에 맞춰 고칠 수 있고, 잠근 컷의 이름은 그대로다', () => {
    const doc = base()
    doc.cuts[4].held = 'person'
    const run = runOn(doc)
    const named = (id: string): MotionDoc => ({ ...doc, cuts: doc.cuts.map((cut) => cut.id === id ? { ...cut, label: '무릎을 굽혀 발을 내린다' } : cut) })
    expect(() => stagePose(run, run.base.hash, named('c5'), '시험')).toThrow('사람이 고친 컷')
    stagePose(run, run.base.hash, named('c6'), '시험')
    expect(finishedPose(run)!.document.cuts[5].label).toBe('무릎을 굽혀 발을 내린다')
  })

  it('잠근 사이 컷의 계산 결과를 바꾸는 읽기를 거절한다', () => {
    const doc = base()
    doc.cuts[3].held = 'person'
    const run = runOn(doc)
    expect(() => stagePose(run, run.base.hash, posed(doc, { c5: 180 }), '시험')).toThrow('c4은 사람이 고친 컷')
  })

  it('AI가 반대로 돌면 고른 방향으로 바꾸고, 사람이 잠근 컷이 바뀌면 그대로 둔다', () => {
    const doc = base()
    const run = runOn(doc)
    stagePose(run, run.base.hash, posed(doc, { c3: -45, c5: 180, c6: 90 }), '시험')
    const done = finishedPose(run)!
    expect(done.notice).toContain('고른 방향으로 바꿨습니다')
    expect(['c3', 'c5', 'c6'].map((id) => done.document.keys[id].pose['root.pitch'])).toEqual([45, -180, -90])

    const locked = posed(doc, { c6: 90 })
    locked.cuts[5].held = 'person'
    const again = runOn(locked)
    stagePose(again, again.base.hash, posed(locked, { c3: -45, c5: 180 }), '시험')
    expect(finishedPose(again)!.notice).toBeUndefined()
    expect(finishedPose(again)!.document.keys.c6.pose['root.pitch']).toBe(90)
  })
})
