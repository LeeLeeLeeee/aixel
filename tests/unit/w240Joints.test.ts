import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { BODY_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { blankImage, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { keepCutLayers } from '../../src/core/stages/cutLayers'
import { jointNotes, parseJoints, readVerdicts, type LookAt } from '../../src/core/stages/jointCheck'
import { acceptMotion, completeMotionCli, prepareMotionCli, prepareMotionRun } from '../../src/core/stages/motionRuns'
import { widenPlan } from '../../src/core/stages/planCanvas'
import { motionStageId, openMotion } from '../../src/core/stages/motions'
import { poseSession } from '../../src/core/stages/motionPose'
import { judgeJoints, jointRequest, movedLines, type JointReads, type LimbModel } from '../../src/shared/drawnJoints'
import { unverifiedFeature, unverifiedWords, type AiPlanCut } from '../../src/shared/motionPlan'
import { REDRAW_LIMIT } from '../../src/shared/characterLayers'
import { arrangeChecks, planNoteChecks } from '../../src/renderer/workspace/checkList'
import { topDownPerson } from '../fixtures/topDownPerson'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const at = (x: number, y: number) => ({ x, y })
const line = { near_arm: [at(10, 10), at(10, 15), at(10, 20)], far_arm: [at(10, 10), at(10, 15), at(10, 20)],
  near_leg: [at(10, 20), at(10, 30), at(10, 40)], far_leg: [at(10, 20), at(10, 30), at(10, 40)] } satisfies JointReads
/** One arm hanging down whose elbow goes left. */
const arm = (limb: LimbModel['limb'], x = 10, side: LimbModel['side'] = 1): LimbModel => ({ limb, side, points: [at(x, 10), at(x - 1, 15), at(x, 20)] })
const judged = (read: JointReads['near_arm'], model = arm('near_arm')) => judgeJoints([model], { ...line, near_arm: read }, 47)[0]

describe('W240 그린 관절 판정', () => {
  it('옛 웅크림의 두 팔은 어긋남, 두 다리는 맞음이다', async () => {
    const { models, reads } = JSON.parse(await readFile(join(__dirname, '../fixtures/w240-crouch/joints.json'), 'utf8')) as { models: LimbModel[]; reads: JointReads }
    const verdicts = judgeJoints(models, reads, 47.4)
    expect(Object.fromEntries(verdicts.map(({ limb, result }) => [limb, result]))).toEqual({ near_arm: 'off', far_arm: 'off', near_leg: 'right', far_leg: 'right' })
    // The far shoulder is behind the body: it is put beside the near one.
    expect(reads.far_arm[0]).toBeNull()
    for (const one of verdicts) if (one.result === 'off') {
      expect(one.why).toBe('반대로 꺾임')
      expect(one.lines.model[0].x).toBeCloseTo(one.lines.read[0]!.x)
      expect(jointRequest(one.lines).length).toBeLessThanOrEqual(REDRAW_LIMIT)
    }
  })

  it('바른 쪽은 맞음, 두 칸 넘게 반대면 어긋남, 그 사이는 확인 필요다', () => {
    expect(judged([at(10, 10), at(8, 15), at(10, 20)]).result).toBe('right')
    expect(judged([at(10, 10), at(12, 15), at(10, 20)])).toMatchObject({ result: 'off', why: '반대로 꺾임' })
    expect(judged([at(10, 10), at(11, 15), at(10, 20)])).toMatchObject({ limb: 'near_arm', result: 'unsure', why: '거의 펴짐' })
    expect(judged([at(10, 10), null, at(10, 20)])).toMatchObject({ result: 'unsure', why: '가려짐' })
    expect(judged([at(10, 10), at(12, 15), at(10, 20)], arm('near_arm', 10, 0))).toMatchObject({ result: 'unsure', why: '비스듬함' })
    expect(judged([at(10, 10), at(15, 9), at(20, 10)])).toMatchObject({ result: 'off', why: '뻗은 방향이 다름' })
  })

  it('가려진 어깨는 다른 쪽 어깨에서 짐작하고 한 칸 더 봐준다', () => {
    const models = [arm('near_arm'), arm('far_arm', 13)]
    const far = (elbow: number) => judgeJoints(models, { ...line, far_arm: [null, at(elbow, 15), at(13, 20)] }, 47)[1]
    expect(far(15.5).result).toBe('unsure')
    expect(far(16)).toMatchObject({ result: 'off', lines: { read: [at(13, 10), at(16, 15), at(13, 20)] } })
    expect(judgeJoints(models, { ...line, near_arm: [null, at(9, 15), at(10, 20)], far_arm: [null, at(16, 15), at(13, 20)] }, 47).map(({ result }) => result)).toEqual(['unsure', 'unsure'])
  })

  it('가려졌다고 한 관절의 숫자는 쓰지 않고, 빠진 답은 거절한다', () => {
    const j = (see: string, x: number | null = 1) => ({ see, x, y: x })
    const three = (a: string, b: string, c: string) => ({ [a]: j('seen'), [b]: j('hidden', 5), [c]: j('hidden', null) })
    const [arms, legs] = [three('shoulder', 'elbow', 'wrist'), three('hip', 'knee', 'ankle')]
    const text = JSON.stringify({ near_arm: arms, far_arm: arms, near_leg: legs, far_leg: legs })
    expect(parseJoints('```json\n' + text + '\n```').far_leg).toEqual([at(1, 1), null, null])
    expect(() => parseJoints('{"near_arm": {}}')).toThrow()
    expect(() => parseJoints('모르겠습니다')).toThrow()
  })

  it('어긋남은 그 부위를 다시 그리는 알림이 되고, 확인 필요는 세지 않는 줄로 묶인다', () => {
    const cuts = ['a', 'b'].map((cutId): AiPlanCut => ({ cutId, durationMs: 100, poseText: '', grounded: true }))
    const joints = { limb: 'far_arm' as const, side: 1 as const, model: arm('far_arm').points, read: line.far_arm }
    const onLimb = vi.fn()
    const rows = arrangeChecks(planNoteChecks([{ cutId: 'a', level: 'note', text: '관절 미확인 · 먼 팔 가려짐' }, { cutId: 'b', level: 'note', text: '관절 미확인 · 먼 팔 가려짐' },
      { cutId: 'b', level: 'note', text: '먼 팔 · 반대로 꺾임', joints }], cuts, undefined, onLimb))
    expect(rows.map(({ level, label, where }) => [level, label, where])).toEqual([['warn', '먼 팔 · 반대로 꺾임', '컷 2'], ['unverified', '관절 · 먼 팔 가려짐', '컷 1, 2']])
    // What the folded line says: the limbs, told apart from the other features.
    expect(rows[1].limbs).toBe(2)
    expect(unverifiedWords([rows[1], {}])).toBe('관절 확인 필요 · 팔다리 2개 / 앱이 확인하지 못한 특징 1곳')
    expect(unverifiedFeature({ cutId: 'a', level: 'note', text: '관절 미확인 · AI가 읽지 못함' })?.limbs).toBe(4)
    rows[0].redraw!()
    expect(onLimb).toHaveBeenCalledWith('b', joints)
  })
})

describe('W240 그리기 요청과 그린 뒤 검사', () => {
  const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath: process.env.AIXEL_TEST_PYTHON! }
  let temp: string, lib: Library, assetId: string
  beforeAll(async () => {
    registerBuiltinMethods()
    temp = await mkdtemp(join(tmpdir(), 'aixel-w240-'))
    lib = await createLibrary(join(temp, 'lib'), 'W240')
    assetId = (await topDownPerson(lib)).assetId
    const target = { root: lib.root, assetId }
    const made = await poseSession(target, { type: 'create', name: '걷기', request: '', template: 'humanoid-walk' }, options)
    await poseSession(target, { type: 'draw', id: made.view!.id, hash: made.view!.hash }, options)
  }, 60_000)
  afterAll(() => rm(temp, { recursive: true, force: true }))

  const drawn = async (name: string) => {
    const asset = await openAsset(lib, assetId)
    const stage = new StageStore<PixelDocument>(asset, motionStageId(asset.meta.motions[name]))
    const target = { root: lib.root, assetId, stageId: stage.stageId }
    const prepared = await prepareMotionRun({ target, task: { kind: 'stage' }, worker: { type: 'cli', choice: { tool: 'claude', model: null, account: null, effort: null } }, seenDraftHash: null }, options)
    const folder = join(temp, name)
    await mkdir(folder)
    const { prompt } = (await prepareMotionCli(prepared, folder))!
    const { cuts } = JSON.parse(await readFile(join(folder, 'job.json'), 'utf8')) as { cuts: { number: number }[] }
    const base = await readFile(join(folder, 'base.png'))
    for (const { number } of cuts) await writeFile(join(folder, 'out', `cut-${number}.png`), base)
    return { target, prepared, folder, prompt, cuts, take: async (look: LookAt) =>
      acceptMotion(prepared, (await completeMotionCli(prepared, folder, '', () => {}, undefined, 'w240', { look }))!, 'w240') }
  }

  it('옆모습은 컷마다 네 팔다리의 관절을 적고, 새 실행에 그림만 주어 읽힌 뒤 어긋난 팔만 알린다', async () => {
    const { target, folder, prompt, cuts, take } = await drawn('걷기-e')
    const told = [...prompt.matchAll(/^(\d+)컷 (가까운|먼) (팔|다리): \S+ \((-?\d+), (-?\d+)\), \S+ \((-?\d+), (-?\d+)\), \S+ \((-?\d+), (-?\d+)\), .+이은 선의 \S+/gm)]
    expect(told).toHaveLength(cuts.length * 4)
    expect(prompt).not.toMatch(/\{\{|undefined|NaN/)
    // As the 모형 has them, but for the near elbow of cut 2 put on the line's other side.
    const look = vi.fn(async (at: string, { prompt: asked, images }: Parameters<LookAt>[1]) => {
      expect(images.map((file) => file.slice(at.length + 1))).toEqual(['big.png', 'grid.png'])
      expect(asked).not.toMatch(/모형|인형|어깨 \(/)
      const number = at.split('/').at(-2)!
      const limb = (side: string, kind: string, names: string[]) => {
        const p = told.find((row) => row[1] === number && row[2] === side && row[3] === kind)!.slice(4).map(Number)
        const [x, y] = [p[4] - p[0], p[5] - p[1]], size = Math.hypot(x, y)
        // Elbows of a body facing right go left of a hanging arm, knees right of a leg.
        const way = (kind === '팔' ? 1 : -1) * (number === '2' && side === '가까운' && kind === '팔' ? -4 : 3) / size
        const points = [[p[0], p[1]], [p[0] + x / 2 - y * way, p[1] + y / 2 + x * way], [p[4], p[5]]]
        return Object.fromEntries(names.map((name, i) => [name, { see: 'seen', x: points[i][0], y: points[i][1] }]))
      }
      const [arms, legs] = [['shoulder', 'elbow', 'wrist'], ['hip', 'knee', 'ankle']]
      return JSON.stringify({ near_arm: limb('가까운', '팔', arms), far_arm: limb('먼', '팔', arms), near_leg: limb('가까운', '다리', legs), far_leg: limb('먼', '다리', legs) })
    })
    await take(look)
    // Only the cut that is off is read twice, each time in a folder of its own.
    expect(look.mock.calls.map(([at]) => at.slice(folder.length)).sort()).toEqual([...cuts.map(({ number }) => `/joints/${number}/1`), '/joints/2/2'].sort())
    const { planChecks = [], aiPlan } = await openMotion(target)
    expect(planChecks.filter(({ text }) => /관절|팔|다리/.test(text)).map(({ cutId, text }) => [cutId, text])).toEqual([[aiPlan!.cuts[1].cutId, '가까운 팔 · 반대로 꺾임']])
    expect(planChecks.find(({ joints }) => joints)!.joints).toMatchObject({ limb: 'near_arm', side: 1 })
  }, 60_000)

  it('캔버스를 넓히면 저장한 관절선도 그림과 함께 옮긴다', async () => {
    const asset = await openAsset(lib, assetId)
    const stage = new StageStore<PixelDocument>(asset, motionStageId(asset.meta.motions['걷기-e']))
    const target = { root: lib.root, assetId, stageId: stage.stageId }
    const lines = async () => (await openMotion(target)).planChecks!.find(({ joints }) => joints)!.joints!
    const before = await lines()
    await widenPlan(target, { wide: 6, tall: 0 })
    expect(await lines()).toEqual(movedLines(before, 6, 0))
    expect((await lines()).read[0]!.x).toBe(before.read[0]!.x + 6)
    await stage.undoEdit()
    expect(await lines()).toEqual(before)
  }, 60_000)

  it('어긋난 팔을 다시 그리면 그 컷만 다시 읽고, 결과는 받은 뒤에도 알림으로 남는다', async () => {
    const asset = await openAsset(lib, assetId)
    const stage = new StageStore<PixelDocument>(asset, motionStageId(asset.meta.motions['걷기-e']))
    const target = { root: lib.root, assetId, stageId: stage.stageId }
    const { document } = await stage.readDraft()
    const cutId = document.frames[1].id
    const picture = await renderFrame(document, { blobs: asset.blobs }, cutId, BODY_KINDS)
    // The arm: the topmost cells of the picture, over the whole of it.
    const sleeve = blankImage(picture.width, picture.height)
    for (let y = 0, left = 9; y < picture.height && left; y++) for (let x = 0; x < picture.width && left; x++) {
      const color = pixelAt(picture, x, y)
      if (color) { setPixel(sleeve, x, y, color); left-- }
    }
    await keepCutLayers(asset, stage, [{ id: 'body', name: '몸', image: picture }, { id: 'near_arm', name: '가까운 팔', image: sleeve }])
    const redraw = async (name: string, limb: 'near_arm' | undefined, look: LookAt) => {
      const now = (await stage.readDraft()).document
      const prepared = await prepareMotionRun({ target, task: { kind: 'stage', cutLayers: { job: 'redraw', cutIds: [cutId], layerId: 'near_arm', request: '팔꿈치', sample: null, ...(limb && { limb }) } },
        worker: { type: 'cli', choice: { tool: 'claude', model: null, account: null, effort: null } }, seenDraftHash: documentHash(now) }, options)
      const folder = join(temp, name)
      await mkdir(join(folder, 'out'), { recursive: true })
      await prepareMotionCli(prepared, folder)
      await writeFile(join(folder, 'out', 'new-2.png'), encodePng(sleeve))
      return { prepared, folder, done: (await completeMotionCli(prepared, folder, '', () => {}, undefined, name, { look }))! }
    }
    const never = vi.fn<LookAt>()
    await redraw('w240-hat', undefined, never)
    expect(never).not.toHaveBeenCalled()

    const failed = await redraw('w240-unread', 'near_arm', async () => { throw new Error('응답 없음') })
    await acceptMotion(failed.prepared, failed.done, 'w240-unread')
    const texts = async () => (await openMotion(target)).planChecks!.filter((one) => one.cutId === cutId && /관절|팔|다리/.test(one.text)).map(({ text }) => text)
    expect(await texts()).toContain('관절 미확인 · AI가 읽지 못함')
  }, 60_000)

  it('두 번째 읽기가 다르면 확인 필요이고, 읽지 못한 답은 그림을 막지 않는다', async () => {
    const { models, reads } = JSON.parse(await readFile(join(__dirname, '../fixtures/w240-crouch/joints.json'), 'utf8')) as { models: LimbModel[]; reads: JointReads }
    const png = await readFile(join(__dirname, '../fixtures/w240-crouch/crouch.png'))
    const told = (own: JointReads) => JSON.stringify(Object.fromEntries(Object.entries(own).map(([limb, points]) => [limb,
      Object.fromEntries((limb.endsWith('arm') ? ['shoulder', 'elbow', 'wrist'] : ['hip', 'knee', 'ankle']).map((name, i) => [name, points[i] ? { see: 'seen', ...points[i] } : { see: 'hidden', x: null, y: null }]))])))
    const near = models.find(({ limb }) => limb === 'near_arm')!
    const look = vi.fn<LookAt>().mockResolvedValueOnce(told(reads)).mockResolvedValueOnce(told({ ...reads, near_arm: near.points }))
    const items = jointNotes('c1', await readVerdicts(options, join(temp, 'twice'), png, models, 47.4, look))
    expect(items.map(({ text }) => text).sort()).toEqual(['관절 미확인 · 가까운 팔 읽을 때마다 다름', '먼 팔 · 반대로 꺾임'])
    expect(jointNotes('c1', await readVerdicts(options, join(temp, 'unread'), png, models, 47.4, async () => { throw new Error('응답 없음') })))
      .toEqual([{ cutId: 'c1', level: 'note', text: '관절 미확인 · AI가 읽지 못함' }])
  }, 60_000)

  it('정면은 AI를 부르지 않는다', async () => {
    const front = await drawn('걷기')
    expect(front.prompt).not.toContain('이은 선의')
    const never = vi.fn<LookAt>()
    await front.take(never)
    expect(never).not.toHaveBeenCalled()
    const { planChecks = [] } = await openMotion(front.target)
    expect(planChecks.filter(({ text }) => text === '관절 미확인 · 앞뒤가 겹치는 방향')).toHaveLength(front.cuts.length)
  }, 60_000)
})
