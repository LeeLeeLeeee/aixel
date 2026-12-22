import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { writeExportBundle } from '../../src/core/exportBundle'
import { createLibrary, openLibrary, type Library } from '../../src/core/library'
import { actLibraryDoc } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { modelHeldArm } from '../../src/core/stages/heldArm'
import { setHeldArm } from '../../src/core/stages/motionPick'
import { poseSession, previewDirections } from '../../src/core/stages/motionPose'
import { acceptMotion, completeMotionCli, prepareMotionCli, prepareMotionRun } from '../../src/core/stages/motionRuns'
import { poseHandFields } from '../../src/core/stages/poseHands'
import { OUTSIDE } from '../../src/core/stages/poseMotion'
import { confirmMotion, listMotions, motionStageId, openMotion, readMotion, recordMotionReview } from '../../src/core/stages/motions'
import { stageGraph } from '../../src/core/stages/kinds'
import { savePlannedCuts, readPlanRules } from '../../src/core/stages/plannedMotion'
import { processPicture } from '../../src/core/stages/picturePixels'
import { farSide, type RunPicturePixels } from '../../src/core/stages/plannedRuns'
import type { HeldArm } from '../../src/shared/heldArm'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { motionPictureWords } from '../../src/shared/motions'
import type { RunTask, RunWorker } from '../../src/shared/runs'
import type { PicturePixelsInput } from '../../src/shared/picturePixels'
import { topDownPerson } from '../fixtures/topDownPerson'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON!
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }
const worker: RunWorker = { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } }
/** Where the fake AI finds the hands in every sheet cell, the screen's right one first. */
let foundHands: [number, number][] = [[0.7, 0.6], [0.3, 0.5]]
const pixels: RunPicturePixels = (_asset, _stageId, _choice, input, services, signal) => processPicture(input, services, signal, {
  locate: async (_, reference) => {
    expect(reference).toBe(input.aiReference?.path)
    return new Map(input.cuts.map(({ cutId }) => [cutId, foundHands.map(([x, y], i) => {
      const [a, b, c, d] = [x - 0.03, x + 0.03, y - 0.03, y + 0.03]
      return { id: `${cutId}-${i}`, part: 'hand' as const, box: { x: a, y: c, width: 0.06, height: 0.06 }, outline: [[a, c], [b, c], [b, d], [a, d]] as [number, number][] }
    })]))
  },
  edit: async (_cut, draft) => draft
})

describe('W126 모형을 보고 새로 그리는 동작', () => {
  let temp: string
  let lib: Library
  let assetId: string
  let runs = 0
  const target = () => ({ root: lib.root, assetId })
  const stageOf = async (name: string) => {
    const asset = await openAsset(lib, assetId)
    return new StageStore<PixelDocument>(asset, motionStageId(asset.meta.motions[name]))
  }

  beforeAll(async () => {
    registerBuiltinMethods()
    temp = await mkdtemp(join(tmpdir(), 'aixel-w126-'))
    lib = await createLibrary(join(temp, 'lib'), 'W126')
    assetId = (await topDownPerson(lib)).assetId
  }, 60_000)
  afterAll(() => rm(temp, { recursive: true, force: true }))

  async function run(name: string, task: RunTask) {
    const stage = await stageOf(name)
    const seen = await stage.hasDraft() ? documentHash((await stage.readDraft()).document) : null
    const prepared = await prepareMotionRun({ target: { ...target(), stageId: stage.stageId }, task, worker, seenDraftHash: seen }, options)
    const folder = join(temp, `run-${++runs}`)
    await mkdir(folder, { recursive: true })
    const cli = (await prepareMotionCli(prepared, folder))!
    return { prepared, folder, cli, stage }
  }

  /** The fake AI paints the model sheet itself in the character's colour, one figure a cell. */
  async function drawAndTake(name: string, task: RunTask) {
    const { prepared, folder, cli } = await run(name, task)
    const guide = decodePng(await readFile(join(folder, 'reference-02.png')))
    const sheet = blankImage(guide.width, guide.height)
    for (let y = 0; y < guide.height; y++) for (let x = 0; x < guide.width; x++) if (pixelAt(guide, x, y) !== '#ffffff') setPixel(sheet, x, y, '#e0a458')
    await writeFile(join(folder, 'out', 'candidate-1.png'), encodePng(sheet))
    const result = await completeMotionCli(prepared, folder, '', () => {}, undefined, `w126-${runs}`, pixels)
    await acceptMotion(prepared, result!, `w126-${runs}`)
    return cli
  }

  async function walk(name: string) {
    const made = await poseSession(target(), { type: 'create', name, request: '', template: 'humanoid-walk' }, options)
    return poseSession(target(), { type: 'draw', id: made.view!.id, hash: made.view!.hash }, options)
  }

  it('부위 없이 04와 07 그림만으로 세 방향 동작을 등록한다', async () => {
    const session = await walk('걷기')
    expect(session.directions.map(({ dir, ready, drawable, redrawn }) => [dir, ready, !!drawable, !!redrawn])).toEqual([
      ['s', false, true, true], ['e', false, true, true], ['n', false, true, true], ['w', false, false, false]
    ])
    const { motions } = await listMotions(target())
    expect(motions.map((motion) => [motion.name, motionPictureWords(motion)])).toEqual([['걷기', '자세 정함 · 그림 전'], ['걷기-e', '자세 정함 · 그림 전'], ['걷기-n', '자세 정함 · 그림 전']])
    const doc = session.view!.document as MotionDoc
    const settings = await Promise.all(['걷기', '걷기-e', '걷기-n'].map(async (name) => readMotion(await stageOf(name))))
    expect(settings.map(({ source }) => source.stageId)).toEqual(['04-touch', '07-directions', '07-directions'])
    expect(settings.map(({ dir, of }) => [dir, of])).toEqual([[undefined, undefined], ['e', '걷기'], ['n', '걷기']])
    for (const { aiPlan } of settings) {
      expect(aiPlan!.cuts.map(({ cutId, durationMs }) => [cutId, durationMs])).toEqual(doc.cuts.map(({ id, ms }) => [id, ms]))
      expect(aiPlan!.cuts.map(({ supportFoot }) => supportFoot)).toEqual(['left', 'left', 'left', 'right', 'right', 'right'])
    }
    // The same poses, in each view's own words.
    const [front, side, back] = settings.map(({ aiPlan }) => aiPlan!.cuts[0].poseText)
    expect(front).toContain('화면 오른쪽 발로 디딤')
    expect(side).toContain('먼 쪽 발로 디딤')
    expect(back).toContain('화면 왼쪽 발로 디딤')
  }, 60_000)

  it('공격은 내딛은 발, 때리는 팔의 방향, 몸의 기울기를 그 방향에서 본 말로 적고, 옆은 옆모습으로 요청한다 (W134)', async () => {
    const made = await poseSession(target(), { type: 'create', name: '공격', request: '', template: 'humanoid-attack' }, options)
    await poseSession(target(), { type: 'draw', id: made.view!.id, hash: made.view!.hash }, options)
    const texts = await Promise.all(['공격', '공격-e', '공격-n'].map(async (name) => (await readMotion(await stageOf(name))).aiPlan!.cuts.map(({ poseText }) => poseText)))
    const [front, side, back] = texts
    expect(side[1]).toContain('먼 쪽 발로 디딤, 가까운 쪽 발은 앞에서 들림')
    expect(side[1]).toContain('때리는 팔(가까운 쪽 팔)은 머리 뒤로 젖혀 듦, 몸을 뒤로 젖힘')
    expect(side[2]).toBe('내디뎌 침, 가장 세게 닿는 순간, 가까운 쪽 발을 앞에 두고 두 발로 디딤, 때리는 팔(가까운 쪽 팔)은 앞으로 쭉 뻗음, 몸을 앞으로 숙임')
    expect(front[2]).toContain('화면 왼쪽 발을 앞에 두고 두 발로 디딤, 때리는 팔(화면 왼쪽 팔)은 앞(보는 사람 쪽)으로 쭉 뻗음')
    expect(back[2]).toContain('화면 오른쪽 발을 앞에 두고 두 발로 디딤, 때리는 팔(화면 오른쪽 팔)은 앞(화면 안쪽)으로 쭉 뻗음')
    const { cli } = await run('공격-e', { kind: 'stage' })
    expect(cli.prompt).toContain('이 캐릭터의 옆모습입니다')
    // W132: a far hand is told its colour by the face, or by the near hand where no face is seen.
    expect(cli.prompt).toContain('색은 옮기지 마세요. 먼 쪽 손과 팔도 얼굴과 같은 살색으로 칠하고, 어둡게 할 때는 reference-01.png의 살에 이미 쓰인 그늘색만 쓰세요.')
    const behind = (await run('공격-n', { kind: 'stage' })).cli.prompt
    expect(behind).toContain('색은 옮기지 마세요. 먼 쪽 손과 팔도 가까운 쪽 손과 팔과 같은 색으로 칠하고')
    expect(behind).not.toContain('얼굴과 같은')
    expect(farSide({ template: 'humanoid', templateVersion: 1 }, true)).toBe('얼굴 보임')
    expect(farSide({ template: 'quadruped', templateVersion: 1 }, true)).toBe('다른 몸')
    // What the game puts in the hand swings with that arm; the other hand only holds.
    const settings = await readMotion(await stageOf('공격-e'))
    const frames = settings.aiPlan!.cuts.map(({ cutId }) => ({ id: cutId }))
    const version = { version: 99, document: { width: 128, height: 128, frames } } as never
    const { hand } = await poseHandFields(await openAsset(lib, assetId), await stageOf('공격-e'), settings, version, null)
    expect(hand!.hands.right!.map((grip) => grip!.pose)).toEqual(['held', 'raised', 'swing_a', 'swing_b', 'held'])
    expect(new Set(hand!.hands.left!.map((grip) => grip!.pose))).toEqual(new Set(['held']))
  }, 60_000)

  it('시트 한 장을 기준 그림과 모형 시트만 주고 요청하고, 받은 컷에 발 줄이 남는다', async () => {
    const cli = await drawAndTake('걷기', { kind: 'stage' })
    expect(cli.images!.map((file) => file.split('/').at(-1))).toEqual(['reference-01.png', 'reference-02.png'])
    expect(cli.prompt).toContain('가로 3칸, 세로 2칸')
    expect(cli.prompt).toMatch(/1 화면 오른쪽 발로 디딤, 화면 왼쪽 발은/)
    // W140: the front view drew the wrong foot down when each cut was told alone.
    expect(cli.prompt).toContain('\n1~3컷은 걸음의 한쪽, 4~6컷은 그 좌우를 뒤집은 다른 한쪽입니다. 1, 2, 3컷은 모두 화면 오른쪽 발이 바닥을 딛고 화면 왼쪽 발이 떠 있습니다. 4, 5, 6컷은 모두 화면 왼쪽 발이')
    expect(cli.prompt).not.toMatch(/\{\{|undefined/)
    const stage = await stageOf('걷기')
    const view = await openMotion({ ...target(), stageId: stage.stageId })
    expect(view.frames).toHaveLength(6)
    expect(view.aiPlan!.stale).toEqual([])
    const input = JSON.parse(await readFile(join(temp, `run-${runs}`, 'pixels', 'picture-input.json'), 'utf8')) as PicturePixelsInput
    expect(input.steady).toEqual({})
    expect(input.cuts.every(({ head }) => head && head.y < 0.3 && head.width > 0.1)).toBe(true)
    const n = await run('걷기-n', { kind: 'stage' })
    // Each direction is drawn from its own confirmed picture, not from the front.
    const [front, back] = await Promise.all([runs - 1, runs].map((i) => readFile(join(temp, `run-${i}`, 'reference-01.png'))))
    expect(front.equals(back)).toBe(false)
    expect(n.cli.prompt).toContain('얼굴은 보이지 않습니다')
    expect(n.cli.prompt).not.toContain('걸음의 한쪽')
  }, 60_000)

  it('자세를 고쳐 다시 확정하면 그 컷만 다시 그리기를 기다리고 그림은 남는다', async () => {
    const list = await poseSession(target(), { type: 'list' }, options)
    const id = list.copies.find(({ name }) => name === '걷기')!.id
    const open = await poseSession(target(), { type: 'open', id }, options)
    const doc = open.view!.document as MotionDoc
    const cut = doc.cuts[1].id
    const pose = { ...doc.keys[cut].pose, 'head.nod': 20 }
    const edited = await actLibraryDoc(lib, 'motion', id, { type: 'edit', hash: open.view!.hash, reason: '고개', document: { ...doc, keys: { ...doc.keys, [cut]: { ...doc.keys[cut], pose } } } })
    await poseSession(target(), { type: 'draw', id, hash: edited.hash }, options)
    const stage = await stageOf('걷기')
    const view = await openMotion({ ...target(), stageId: stage.stageId })
    expect(view.aiPlan!.stale).toEqual([cut])
    expect(view.frames).toHaveLength(6)
    const before = (await readMotion(stage)).aiPlan!.hands!
    foundHands = [[0.3, 0.45]]
    const cli = await drawAndTake('걷기', { kind: 'redo', redo: { kind: 'cuts', frameIds: [cut], reason: '고개를 더 숙임' } })
    // Only the redrawn cut's hands are new.
    const after = (await readMotion(stage)).aiPlan!.hands!
    expect(Object.keys(after).sort()).toEqual(doc.cuts.map(({ id: cutId }) => cutId).sort())
    expect(after[cut]).toHaveLength(1)
    expect({ ...after, [cut]: before[cut] }).toEqual(before)
    expect(cli.prompt).toContain('고칠 점: 고개를 더 숙임')
    expect(cli.prompt).not.toContain('걸음의 한쪽')
    // The cut not sent that the others were matched to goes along as the head to keep.
    const input = JSON.parse(await readFile(join(temp, `run-${runs}`, 'pixels', 'picture-input.json'), 'utf8')) as PicturePixelsInput
    expect(input.steady?.first?.path).toContain('first-cut.png')
    expect((await openMotion({ ...target(), stageId: stage.stageId })).aiPlan!.stale).toEqual([])
  }, 60_000)

  it('그림에서 찾은 손 위치와 모형의 앞뒤, 발 줄을 게임에 보낸다', async () => {
    const stage = await stageOf('걷기')
    const at = { ...target(), stageId: stage.stageId }
    const view = await openMotion(at)
    // 그림 검토는 모의: 적어 둔 검토로 확정한다.
    await recordMotionReview(stage, view.draftHash!, (await readMotion(stage)).source, 'codex', '그림 검토', [])
    await confirmMotion(at, view.draftHash!)
    const written = await writeExportBundle(await openLibrary(lib.root), assetId, options)
    const motion = JSON.parse(await readFile(join(written.dir, 'asset.json'), 'utf8')).motions['걷기']
    const { hand } = motion
    expect(motion.directionGroundY).toBe((await readMotion(stage)).aiPlan!.pose!.floor)
    expect(motion.partRig).toBeUndefined()
    expect(hand).toMatchObject({ version: 1, source: 'rig' })
    expect([hand.frames, hand.hands.left, hand.hands.right].map((track) => track.length)).toEqual([6, 6, 6])
    // Seen from the front, the character's own left hand is on the right of the screen.
    hand.hands.left.forEach((grip: { at: number[] }, i: number) => expect(grip.at[0]).toBeGreaterThan(hand.hands.right[i].at[0]))
    const { aiPlan } = await readMotion(stage)
    const cell = ({ x, y }: { x: number; y: number }): number[] => [Math.floor(x), Math.floor(y)]
    aiPlan!.cuts.forEach(({ cutId }, i) => {
      const found = aiPlan!.hands![cutId]
      expect(hand.hands.right[i].at).toEqual(cell(found.at(-1)!))
      if (found.length > 1) expect(hand.hands.left[i].at).toEqual(cell(found[0]))
    })
    // W134: the arm the person set holds what the game puts in the hand, without 부위 too.
    const heldIn = async (arm: HeldArm) => {
      await setHeldArm(target(), arm)
      const { dir } = await writeExportBundle(await openLibrary(lib.root), assetId, options)
      return JSON.parse(await readFile(join(dir, 'asset.json'), 'utf8')).motions['걷기'].hand
    }
    const left = await heldIn('left')
    expect(left.frames).toEqual(left.hands.left)
    const right = await heldIn('right')
    expect(right.frames).toEqual(right.hands.right)
    // A motion taken before the hands were kept goes out with the model's: half a walk later they have changed places.
    const { hands: _hands, ...old } = aiPlan!
    const asset = await openAsset(lib, assetId)
    const version = { ...(await stage.latestVersion())!, version: 99 }
    const model = (await poseHandFields(asset, stage, { ...await readMotion(stage), aiPlan: old }, version, null)).hand!.hands
    const rows = (side: 'left' | 'right') => model[side]!.map((grip) => grip!.at[1])
    expect(rows('left').slice(0, 3)).toEqual(rows('right').slice(3))
    expect(new Set(hand.hands.left.map((grip: { layer: string }) => grip.layer))).toEqual(new Set(['front', 'back']))
  }, 60_000)

  it('확정한 부위에 무기가 있으면 무기 끝도 아래팔을 따라 돌려 보낸다', async () => {
    const asset = await openAsset(lib, assetId)
    const stage = await stageOf('걷기')
    const settings = await readMotion(stage)
    const version = (await stage.latestVersion())!
    const bone = { id: 'weapon', partId: 'weapon', parent: null, pivot: { x: 24, y: 40 }, label: '칼' }
    const layer = {
      id: 'rig', kind: 'rig-part', visible: true, name: '부위', shapes: [], frames: {},
      parts: [{ id: 'weapon', name: '칼', parent: null, anchor: { x: 24, y: 40 }, pivot: { x: 24, y: 40 }, joint: 'weapon', role: 'equip' }],
      skeleton: { body: 'biped', groundY: 59, height: 48, bones: [bone], ik: {}, tips: { weapon: { x: 24, y: 30 } }, rest: null }
    }
    const parts = { version: 1, document: { layers: [layer] } }
    const read = vi.spyOn(StageStore.prototype, 'latestVersion').mockResolvedValueOnce(parts as never)
    asset.meta.partRig = 'biped'
    const { hand, partRig } = await poseHandFields(asset, stage, settings, version, 'right')
    read.mockRestore()
    expect(partRig!.weapon).toEqual({ partId: 'weapon', tipId: 'weapon' })
    partRig!.frames.forEach(({ parts: [weapon] }, i) => {
      const [x, y] = hand!.hands.right![i]!.at
      expect(weapon.pivot).toEqual([x, y])
      const [tipX, tipY] = weapon.tips!.weapon
      expect(Math.abs(Math.hypot(tipX - x, tipY - y) - 10)).toBeLessThan(1.5)
    })
    expect(hand!.frames).toEqual(hand!.hands.right)
  }, 60_000)

  it('앱에서 새로 만든 움직이는 캐릭터도 부위를 확정하기 전에 방향 그림을 손질에서 그린다', async () => {
    const other = await createLibrary(join(temp, 'moving'), 'W126 moving')
    const { assetId: moving } = await topDownPerson(other, { parts: true })
    const asset = await openAsset(other, moving)
    expect(asset.meta.partRig).toBe('biped')
    expect((await stageGraph(asset)).stages.find(({ id }) => id === '07-directions')!.inputs).toEqual(['04-touch'])
    const at = { root: other.root, assetId: moving }
    const made = await poseSession(at, { type: 'create', name: '걷기', request: '', template: 'humanoid-walk' }, options)
    const session = await poseSession(at, { type: 'draw', id: made.view!.id, hash: made.view!.hash }, options)
    expect(session.directions.filter(({ redrawn }) => redrawn).map(({ dir }) => dir)).toEqual(['s', 'e', 'n'])
  }, 60_000)

  it('W133: 캔버스 밖으로 나가는 컷은 AI를 부르기 전에 자세 화면에서 알린다', async () => {
    const list = await poseSession(target(), { type: 'list' }, options)
    const open = await poseSession(target(), { type: 'open', id: list.copies.find(({ name }) => name === '걷기')!.id }, options)
    const doc = open.view!.document as MotionDoc
    const cut = doc.cuts[2].id
    const high = { ...doc, cuts: doc.cuts.map((item) => item.id === cut ? { ...item, support: [] } : item),
      keys: { ...doc.keys, [cut]: { ...doc.keys[cut], pose: { ...doc.keys[cut].pose, 'root.y': 0.6 } } } }
    const asset = await openAsset(lib, assetId)
    const said = async (document: MotionDoc): Promise<number[]> => {
      const [front] = await previewDirections(asset, open, document, options, true)
      return ((front as { warnings?: string[][] }).warnings ?? []).flatMap((lines, i) => lines.includes(OUTSIDE) ? [i + 1] : [])
    }
    expect(await said(doc)).toEqual([])
    expect(await said(high)).toEqual([3])
  }, 30_000)

  it('컷을 더하거나 빼는 일은 자세 화면에서만 한다', async () => {
    const stage = await stageOf('걷기')
    const { aiPlan } = await readMotion(stage)
    await expect(savePlannedCuts({ ...target(), stageId: stage.stageId }, aiPlan!.cuts.slice(1), readPlanRules(options.resourceRoot))).rejects.toThrow('자세 화면에서')
  })

  it('부위가 없어도 잡는 팔을 고르고, 새 공격은 그 팔로 친다. 고르지 않으면 짐작한 값이라고 알린다 (W134)', async () => {
    const attack = async (name: string) => {
      const session = await poseSession(target(), { type: 'create', name, request: '', template: 'humanoid-attack' }, options)
      return { held: session.held, chain: (session.view!.document as MotionDoc).hit!.chain }
    }
    const asset = await openAsset(lib, assetId)
    delete asset.meta.heldArm
    await saveAssetMeta(asset)
    expect(await attack('고르지 않은 공격')).toEqual({ held: { arm: 'none', guessed: true, item: null }, chain: 'arm_r' })
    const path = join(asset.dir, 'character-request.json')
    const spec = JSON.parse(await readFile(path, 'utf8'))
    await writeFile(path, JSON.stringify({ ...spec, request: '칼을 든 기사' }))
    expect(await modelHeldArm(await openAsset(lib, assetId))).toEqual({ arm: 'right', guessed: true, item: '칼' })
    await writeFile(path, JSON.stringify({ ...spec, request: '왼손에 칼을 든 기사' }))
    expect(await attack('짐작한 왼팔 공격')).toEqual({ held: { arm: 'left', guessed: true, item: '칼' }, chain: 'arm_l' })
    // The arm pressed on the 공격 card is this motion's own: what the character holds stays, and the item is in the hand that strikes.
    await setHeldArm(target(), 'none')
    const made = await poseSession(target(), { type: 'create', name: '이번만 왼팔', request: '', template: 'humanoid-attack', arm: 'left' }, options)
    expect([(made.view!.document as MotionDoc).hit!.chain, made.held]).toEqual(['arm_l', { arm: 'none', guessed: false, item: '칼' }])
    await poseSession(target(), { type: 'draw', id: made.view!.id, hash: made.view!.hash }, options)
    const stage = await stageOf('이번만 왼팔')
    const settings = await readMotion(stage)
    const version = { version: 99, document: { width: 128, height: 128, frames: settings.aiPlan!.cuts.map(({ cutId }) => ({ id: cutId })) } } as never
    const sent = async (held: HeldArm) => (await poseHandFields(await openAsset(lib, assetId), stage, settings, version, held)).hand!
    const none = await sent('none')
    expect(none.frames).toEqual(none.hands.left)
    const right = await sent('right')
    expect(right.frames).toEqual(right.hands.right)
    await setHeldArm(target(), 'left')
    expect(await attack('왼손 공격')).toEqual({ held: { arm: 'left', guessed: false, item: '칼' }, chain: 'arm_l' })
  }, 60_000)
})
