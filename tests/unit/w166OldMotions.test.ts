import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { exists } from '../../src/core/fsx'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { renderFrame } from '../../src/core/methods/pixel/render'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages/character'
import { poseSession } from '../../src/core/stages/motionPose'
import { importMotion } from '../../src/core/stages/motionImport'
import { acceptMotion, completeMotionCli, prepareMotionCli, prepareMotionRun } from '../../src/core/stages/motionRuns'
import { listMotions, motionStageId, openMotion, readMotion } from '../../src/core/stages/motions'
import { runRecordPath } from '../../src/core/stages/planRecord'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { POSE_FIRST } from '../../src/shared/motionPlan'
import type { RunTask, RunWorker } from '../../src/shared/runs'
import { oldPlan, planCuts } from '../fixtures/oldPlan'
import { seedTouch } from '../fixtures/rigCharacter'
import { topDownPerson } from '../fixtures/topDownPerson'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath: process.env.AIXEL_TEST_PYTHON! }
const worker = (tool: 'claude' | 'codex' | 'agy'): RunWorker => ({ type: 'cli', choice: { tool, model: null, account: null, effort: null } })

let temp: string
let lib: Library
beforeAll(async () => {
  registerBuiltinMethods()
  temp = await mkdtemp(join(tmpdir(), 'aixel-w166old-'))
  lib = await createLibrary(join(temp, 'lib'), 'W166 옛 동작')
}, 60_000)
afterAll(() => rm(temp, { recursive: true, force: true }))

describe('자세를 정하지 않고 그린 옛 동작', () => {
  let assetId: string
  const target = () => ({ root: lib.root, assetId })
  const stageOf = async (name: string) => {
    const asset = await openAsset(lib, assetId)
    return new StageStore<PixelDocument>(asset, motionStageId(asset.meta.motions[name]))
  }
  const prepare = async (stage: StageStore<PixelDocument>, task: RunTask) => prepareMotionRun({
    target: { ...target(), stageId: stage.stageId }, task, worker: worker('codex'), seenDraftHash: await stage.hasDraft() ? documentHash((await stage.readDraft()).document) : null
  }, options)

  beforeAll(async () => {
    assetId = (await topDownPerson(lib)).assetId
    const cuts = planCuts(3)
    cuts[1] = { ...cuts[1], durationMs: 170, poseText: '두 발 모음' }
    await oldPlan(lib, assetId, { name: '걷기', cuts, loop: true })
    await oldPlan(lib, assetId, { name: '걷기-e', cuts, loop: true, dir: 'e', of: '걷기' })
    await oldPlan(lib, assetId, { name: '걷기-n', cuts, loop: true, dir: 'n', of: '걷기' })
    await oldPlan(lib, assetId, { name: '뛰기', cuts: [] })
  }, 60_000)

  it('그림은 그대로 보이고, 새로 그리는 요청은 모두 자세를 먼저 정하라고 막는다', async () => {
    const { motions } = await listMotions(target(), options)
    expect(motions.map(({ name, poseFirst }) => [name, poseFirst])).toEqual([['걷기', true], ['걷기-e', true], ['걷기-n', true], ['뛰기', true]])
    const stage = await stageOf('걷기')
    const view = await openMotion({ ...target(), stageId: stage.stageId })
    expect(view.frames).toHaveLength(3)
    expect(view.aiPlan).toMatchObject({ state: 'ready', stale: [] })
    const before = await stage.readDraft()
    for (const task of [{ kind: 'stage' }, { kind: 'motionPlan' }, { kind: 'redo', redo: { kind: 'cuts', reason: '팔', frameIds: [planCuts(1)[0].cutId] } }] satisfies RunTask[]) {
      await expect(prepare(stage, task)).rejects.toThrow(POSE_FIRST)
    }
    await expect(prepare(await stageOf('뛰기'), { kind: 'stage' })).rejects.toThrow(POSE_FIRST)
    expect(await stage.readDraft()).toEqual(before)
  }, 60_000)

  it('자세 정하기는 컷의 시간과 글을 이어받고, 다시 눌러도 같은 자세를 연다. 확정하면 옛 그림의 단계는 남는다', async () => {
    const old = await stageOf('걷기')
    const [oldSide, oldBack] = [await stageOf('걷기-e'), await stageOf('걷기-n')]
    const opened = await poseSession(target(), { type: 'migrate', name: '걷기' }, options)
    const doc = opened.view!.document as MotionDoc
    expect(doc.cuts.map(({ label, ms }) => [label, ms])).toEqual([['자세 1', 120], ['두 발 모음', 170], ['자세 3', 120]])
    expect(doc.loop).toBe(true)
    // The other directions keep their pictures until they are asked for.
    expect(opened.directions.map(({ dir, kept }) => [dir, !!kept]).slice(0, 3)).toEqual([['s', false], ['e', true], ['n', true]])
    const again = await poseSession(target(), { type: 'migrate', name: '걷기', dir: 'e' }, options)
    expect(again.view!.id).toBe(opened.view!.id)
    expect(again.directions.map(({ dir, kept }) => [dir, !!kept]).slice(0, 3)).toEqual([['s', false], ['e', false], ['n', true]])

    await poseSession(target(), { type: 'draw', id: again.view!.id, hash: again.view!.hash }, options)
    const [made, side, back] = [await stageOf('걷기'), await stageOf('걷기-e'), await stageOf('걷기-n')]
    expect([made.stageId === old.stageId, side.stageId === oldSide.stageId, back.stageId === oldBack.stageId]).toEqual([false, false, true])
    expect((await readMotion(made)).aiPlan?.pose).toBeTruthy()
    expect((await readMotion(side)).aiPlan?.pose).toBeTruthy()
    expect((await old.readDraft()).document.frames).toHaveLength(3)
    expect((await oldSide.readDraft()).document.frames).toHaveLength(3)
    expect((await listMotions(target(), options)).motions.map(({ name, poseFirst }) => [name, !!poseFirst])).toEqual(
      expect.arrayContaining([['걷기', false], ['걷기-e', false], ['걷기-n', true]]))
    expect((await prepare(made, { kind: 'stage' })).planned?.send).toHaveLength(3)
  }, 60_000)

  it('답을 받지 못한 계획은 같은 이름의 기본 동작에서 자세를 시작한다', async () => {
    const { view } = await poseSession(target(), { type: 'migrate', name: '뛰기' }, options)
    const doc = view!.document as MotionDoc
    expect(doc.cuts.length).toBeGreaterThan(2)
    expect(Object.values(doc.keys).some(({ pose }) => Object.keys(pose).length > 0)).toBe(true)
  }, 60_000)

  it('redraws가 없는 전의 자세 목록도 그대로 열고, 열기만 해서는 쓰지 않는다', async () => {
    const file = join((await openAsset(lib, assetId)).dir, 'motion-look.json')
    const look = JSON.parse(await readFile(file, 'utf8')) as { copies: { redraws?: string[] }[] }
    for (const copy of look.copies) delete copy.redraws
    await writeFile(file, JSON.stringify(look))
    const { copies } = await poseSession(target(), { type: 'list' }, options)
    expect(copies.map(({ name }) => name)).toEqual(['걷기', '뛰기'])
    expect(await readFile(file, 'utf8')).toBe(JSON.stringify(look))
  }, 60_000)
})

describe('가져온 동작에서 고른 컷 다시 그리기', () => {
  let assetId: string
  let stageId: string
  let runs = 0
  const target = () => ({ root: lib.root, assetId, stageId })
  const stageOf = async () => new StageStore<PixelDocument>(await openAsset(lib, assetId), stageId)

  /** A body 10 wide and 40 high, moved `x` to the side; its floor row is 44. */
  const body = (x: number): Rgba => {
    const image = blankImage(48, 48)
    for (let y = 5; y <= 44; y++) for (let i = 0; i < 10; i++) setPixel(image, 19 + x + i, y, y < 15 ? '#e0a458' : '#c0602e')
    return image
  }

  beforeAll(async () => {
    const { asset } = await createCharacter(lib.root, { name: '가져온 사람', request: '서 있는 사람', gameId: null })
    const picture = blankImage(64, 64)
    for (let y = 20; y < 60; y++) for (let x = 27; x < 37; x++) setPixel(picture, x, y, '#c0602e')
    await seedTouch(asset, picture)
    assetId = asset.meta.assetId
    const files = [0, 3, -3, 1].map((x, i) => ({ name: `move-0${i + 1}.png`, bytes: new Uint8Array(encodePng(body(x))).buffer }))
    const set = { anchor: { x: 24, y: 44 }, loop: true, directions: [{ id: 'single', frames: files.map(({ name }) => ({ file: name, durationMs: 90 })) }] }
    stageId = await importMotion({ root: lib.root, assetId }, { files: [...files, { name: 'set.json', bytes: new Uint8Array(Buffer.from(JSON.stringify(set))).buffer }], reordered: false, smooth: false })
  }, 60_000)

  async function run(cuts: number[], tool: 'claude' | 'codex' | 'agy' = 'codex') {
    const stage = await stageOf()
    const view = await openMotion(target())
    const frameIds = cuts.map((n) => view.frames[n - 1].id)
    const prepared = await prepareMotionRun({ target: target(), task: { kind: 'redo', redo: { kind: 'cuts', reason: '앞발을 더 높이', frameIds } }, worker: worker(tool), seenDraftHash: view.draftHash }, { ...options, agyDraw: true })
    const folder = join(temp, `import-${++runs}`)
    await mkdir(folder)
    const cli = (await prepareMotionCli(prepared, folder))!
    const job = JSON.parse(await readFile(join(folder, 'job.json'), 'utf8')) as { width: number; height: number; poseZoom: number; head: unknown; cuts: { limit: [number, number, number, number]; headTop: unknown }[] }
    return { stage, view, prepared, folder, cli, job, runId: `import-${runs}` }
  }

  it('그 컷의 지금 그림을 자세로 주고, 몸 둘레 15%를 영역으로, 앞뒤 컷과 기준 그림을 함께 붙인다', async () => {
    const { folder, cli, job } = await run([2])
    expect(cli).toMatchObject({ direct: true, write: true })
    expect(cli.prompt).not.toMatch(/\{\{|undefined|NaN/)
    expect(cli.prompt).toContain('고칠 점: 앞발을 더 높이')
    expect(cli.prompt).toContain('neighbor-1.png, neighbor-3.png')
    expect(cli.prompt).toContain('target-2.png')
    expect(cli.prompt).toContain('이 동작에는 인형이 없어 지금 그림이 자세를 알려 줍니다')
    expect(cli.prompt).not.toContain('인형입니다')
    const frame = decodePng(await readFile(join(folder, 'target-2.png')))
    const [left, right] = [Math.min(...columns(frame)), Math.max(...columns(frame))]
    expect(job.cuts[0].limit).toEqual([left - 2, expect.any(Number), right + 2, expect.any(Number)])
    expect(job.cuts[0].headTop).toBeNull()
    expect(job.head).toBeNull()
    const [pose, base] = await Promise.all(['pose-1.png', 'base.png'].map(async (name) => decodePng(await readFile(join(folder, name)))))
    expect([pose.width, pose.height]).toEqual([job.width * job.poseZoom, job.height * job.poseZoom])
    // The confirmed picture stands on the motion's own floor.
    expect(Math.max(...rows(base))).toBe(Math.max(...rows(frame)))
    expect(Math.max(...rows(base)) - Math.min(...rows(base))).toBe(39)
  }, 60_000)

  it('받으면 고른 컷만 바뀌고, 모형이 없어 재지 못한 것을 알린다', async () => {
    const { stage, prepared, folder, job, view, runId } = await run([2, 4])
    const before = (await stage.hasDraft() ? await stage.readDraft() : (await stage.latestVersion())!).document
    for (const n of [1, 2]) {
      const image = decodePng(await readFile(join(folder, `target-${n === 1 ? 2 : 4}.png`)))
      setPixel(image, 0, 0, null)
      const [x] = columns(image)
      setPixel(image, x, Math.max(...rows(image)) - 1, '#e0a458')
      expect(image.width).toBe(job.width)
      await writeFile(join(folder, 'out', `cut-${n}.png`), encodePng(image))
    }
    const result = (await completeMotionCli(prepared, folder, '', () => {}, undefined, runId))!
    await acceptMotion(prepared, result, runId)
    const { document } = await stage.readDraft()
    const blobs = (await openAsset(lib, assetId)).blobs
    const same = await Promise.all(document.frames.map(async ({ id }) => {
      const [a, b] = await Promise.all([before, document].map((doc) => renderFrame(doc, { blobs }, id, ['pixel'])))
      return Buffer.from(a.data).equals(Buffer.from(b.data))
    }))
    expect(same).toEqual([true, false, true, false])
    expect(document.frames).toEqual(before.frames)
    const record = JSON.parse(await readFile(runRecordPath(stage, runId), 'utf8')) as { warnings: string[] }
    expect(record.warnings).toEqual([expect.stringContaining('모형이 없는 동작이라 머리 크기와 머리끝 높이는 재지 않았습니다')])
    expect((await openMotion(target())).frames).toHaveLength(view.frames.length)
    expect(await exists(join(stage.dir, 'plan-checks.json'))).toBe(false)
  }, 60_000)

  it('agy와 부드러운 그림으로 가져온 동작은 까닭을 말하고 그리지 않는다', async () => {
    await expect(run([1], 'agy')).rejects.toThrow('Codex나 Claude를 골라 주세요')
    const files = [0, 2].map((x, i) => ({ name: `soft-0${i + 1}.png`, bytes: new Uint8Array(encodePng(body(x))).buffer }))
    const soft = await importMotion({ root: lib.root, assetId }, { files, reordered: false, smooth: true })
    const view = await openMotion({ root: lib.root, assetId, stageId: soft })
    await expect(prepareMotionRun({ target: { root: lib.root, assetId, stageId: soft }, task: { kind: 'redo', redo: { kind: 'cuts', reason: '팔', frameIds: [view.frames[0].id] } }, worker: worker('codex'), seenDraftHash: view.draftHash }, options))
      .rejects.toThrow('부드러운 그림으로 가져온 동작은 도트로 다시 그리지 않습니다')
  }, 60_000)
})

const painted = (image: Rgba): [number, number][] =>
  Array.from({ length: image.width * image.height }, (_, i): [number, number] => [i % image.width, Math.floor(i / image.width)]).filter(([x, y]) => pixelAt(image, x, y))
const columns = (image: Rgba): number[] => painted(image).map(([x]) => x).sort((a, b) => a - b)
const rows = (image: Rgba): number[] => painted(image).map(([, y]) => y)
