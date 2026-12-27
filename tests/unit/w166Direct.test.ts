import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createCharacter } from '../../src/core/stages'
import { seedTouch, confirmTestStage } from '../fixtures/rigCharacter'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { openAsset } from '../../src/core/asset'
import { exists } from '../../src/core/fsx'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { directRequest, writeOutfits, type DirectJob } from '../../src/core/stages/directDraw'
import { readWords } from '../../src/core/stages/drawCode'
import { acceptMotion, completeMotionCli, prepareMotionCli, prepareMotionRun } from '../../src/core/stages/motionRuns'
import { motionStageId, openMotion, readMotion } from '../../src/core/stages/motions'
import { readPoseSheet } from '../../src/core/stages/plannedRuns'
import { poseSession } from '../../src/core/stages/motionPose'
import type { RunTask, RunWorker } from '../../src/shared/runs'
import { topDownPerson } from '../fixtures/topDownPerson'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath: process.env.AIXEL_TEST_PYTHON! }
const worker = (tool: 'claude' | 'codex'): RunWorker => ({ type: 'cli', choice: { tool, model: null, account: null, effort: null } })
interface Job { width: number; height: number; poseZoom: number; palette: string[]; head: number[]; cuts: { number: number; limit: [number, number, number, number]; headTop: number | null }[] }

describe('W166 게임 격자에 바로 그리는 동작', () => {
  let temp: string
  let lib: Library
  let assetId: string
  let runs = 0
  const stageOf = async (name: string, id = assetId) => {
    const asset = await openAsset(lib, id)
    return new StageStore<PixelDocument>(asset, motionStageId(asset.meta.motions[name]))
  }
  const run = async (name: string, task: RunTask, tool: 'claude' | 'codex' = 'codex', assetIdForRun = assetId) => {
    const stage = await stageOf(name, assetIdForRun)
    const seenDraftHash = await stage.hasDraft() ? documentHash((await stage.readDraft()).document) : null
    const prepared = await prepareMotionRun({ target: { root: lib.root, assetId: assetIdForRun, stageId: stage.stageId }, task, worker: worker(tool), seenDraftHash }, options)
    const folder = join(temp, `run-${++runs}`)
    await mkdir(folder)
    const cli = (await prepareMotionCli(prepared, folder))!
    const job = JSON.parse(await readFile(join(folder, 'job.json'), 'utf8')) as Job
    const take = async () => {
      const result = (await completeMotionCli(prepared, folder, '', () => {}, undefined, `w166-${runs}`))!
      return { result, skipped: await acceptMotion(prepared, result, `w166-${runs}`) }
    }
    return { stage, folder, cli, job, take }
  }
  /** The confirmed picture itself in every cut: the right head, clothes and floor. */
  const paint = async (folder: string, job: Job, change?: (image: Rgba, number: number) => void) => {
    const base = await readFile(join(folder, 'base.png'))
    for (const { number } of job.cuts) {
      const image = decodePng(base)
      change?.(image, number)
      await writeFile(join(folder, 'out', `cut-${number}.png`), encodePng(image))
    }
  }

  beforeAll(async () => {
    registerBuiltinMethods()
    temp = await mkdtemp(join(tmpdir(), 'aixel-w166-'))
    lib = await createLibrary(join(temp, 'lib'), 'W166')
    assetId = (await topDownPerson(lib)).assetId
    const at = { root: lib.root, assetId }
    const made = await poseSession(at, { type: 'create', name: '걷기', request: '', template: 'humanoid-walk' }, options)
    await poseSession(at, { type: 'draw', id: made.view!.id, hash: made.view!.hash }, options)
  }, 60_000)
  afterAll(() => rm(temp, { recursive: true, force: true }))

  it('다리가 짧은 옆모습은 먼 발을 어둡게 요청하고 디딤발이 바뀐 두 컷의 발이 같을 때만 알린다', async () => {
    const { asset } = await createCharacter(lib.root, { name: '동글', request: '동글', gameId: null, partRig: 'biped', mannequin: true })
    const at = { root: lib.root, assetId: asset.meta.assetId }
    const picture = blankImage(64, 64)
    for (let y = 8; y <= 55; y++) for (let x = 11; x <= 51; x++) {
      const feet = Math.abs(x - 24) <= 4 || Math.abs(x - 39) <= 4
      if (y < 34 || (y < 53 ? Math.abs(x - 31) <= 15 : feet)) setPixel(picture, x, y, '#e0a458')
    }
    await seedTouch(asset, picture, ['#e0a458', '#914827'])
    await confirmTestStage({ ...at, stageId: MANNEQUIN_STAGE })
    const made = await poseSession(at, { type: 'create', name: '걷기', request: '', template: 'humanoid-walk' }, options)
    await poseSession(at, { type: 'draw', id: made.view!.id, hash: made.view!.hash }, options)
    const frameIds = (await readMotion(await stageOf('걷기', at.assetId))).aiPlan!.cuts.map(({ cutId }) => cutId)
    for (const shade of [false, true]) {
      const task: RunTask = shade ? { kind: 'redo', redo: { kind: 'cuts', frameIds, reason: '먼 발 어둡게' } } : { kind: 'stage' }
      const { cli, folder, stage, job, take } = await run('걷기', task, 'codex', at.assetId)
      expect(cli.prompt).toContain('먼 쪽 발을 한 단계 어둡게')
      await paint(folder, job, (image, number) => {
        if (!shade || number !== 4) return
        for (let y = 53; y <= 55; y++) for (let x = 20; x <= 28; x++) setPixel(image, x, y, '#914827')
      })
      await take()
      const view = await openMotion({ ...at, stageId: stage.stageId })
      const notes = view.planChecks!.filter(({ text }) => text.includes('1컷과 4컷'))
      expect(notes).toHaveLength(shade ? 0 : 2)
      expect(notes.every(({ level }) => level === 'note')).toBe(true)
    }
  }, 60_000)

  it('큰 그림에서 낮은 발의 색만 달라도 두 발을 구별한 것으로 본다', async () => {
    const { asset } = await createCharacter(lib.root, { name: '큰 동글', request: '동글', gameId: null, partRig: 'biped', mannequin: true })
    const at = { root: lib.root, assetId: asset.meta.assetId }
    const picture = blankImage(160, 160)
    const feet = [[62, 77], [83, 98]]
    for (let y = 24; y <= 151; y++) for (let x = 26; x <= 134; x++) {
      if (y < 93 || (y < 150 ? Math.abs(x - 80) <= 38 : feet.some(([a, b]) => x >= a && x <= b))) setPixel(picture, x, y, '#e0a458')
    }
    await seedTouch(asset, picture, ['#e0a458', '#914827'])
    await confirmTestStage({ ...at, stageId: MANNEQUIN_STAGE })
    const made = await poseSession(at, { type: 'create', name: '걷기', request: '', template: 'humanoid-walk' }, options)
    await poseSession(at, { type: 'draw', id: made.view!.id, hash: made.view!.hash }, options)
    const { folder, stage, job, take } = await run('걷기', { kind: 'stage' }, 'codex', at.assetId)
    await paint(folder, job, (image, number) => {
      const [left, right] = feet[number <= 3 ? 0 : 1]
      for (let y = 150; y <= 151; y++) for (let x = left; x <= right; x++) setPixel(image, x, y, '#914827')
    })
    await take()
    const view = await openMotion({ ...at, stageId: stage.stageId })
    expect(view.planChecks!.filter(({ text }) => text.includes('발이 거의'))).toEqual([])
  }, 60_000)

  it('실행 폴더에 베이스, 자세, 팔레트, 컷마다의 영역을 넣고 보기 명령 하나만 준다', async () => {
    const { cli, folder, job } = await run('걷기', { kind: 'stage' })
    expect(cli).toMatchObject({ direct: true, write: true, command: [join(options.resourceRoot, 'resources/stages/look.sh'), options.pythonPath, folder, 'direct_look', 'codex'] })
    expect(cli.images).toEqual([join(folder, 'base-big.png')])
    expect((await run('걷기', { kind: 'stage' }, 'claude')).cli.command).toHaveLength(4)
    expect(cli.prompt).not.toMatch(/\{\{|undefined|NaN/)
    expect(cli.prompt).toContain(cli.command!.map((word) => `"${word}"`).join(' '))
    expect(cli.prompt).toContain('옷차림 목록')
    expect(cli.prompt).toContain('생김새와 색은 견본을 따르고, 자세는 모형을 따라 격자에 새로 그리세요')
    expect(cli.prompt).toContain('키가 40칸 이상이면 최종 격자에서 폭이 3칸 이하인 부위만 1칸 굵게 그립니다.')
    expect(cli.prompt).toContain('키가 40칸 미만이면 줄인 폭을 가장 가까운 정수 칸으로 반올림합니다.')
    expect(cli.prompt).toContain('팔은 다리보다 굵지 않게 그립니다.')
    expect(cli.prompt).toContain('허벅지 4칸, 무릎 아래 3~4칸')
    expect(cli.prompt).not.toContain('옮기거나 돌려 쓰세요')
    expect(cli.prompt).toContain('out/layers/N-순서-부위.png')
    expect(cli.prompt).not.toContain('still.png')
    expect(cli.prompt).toContain('1, 2, 3컷은 모두 화면 오른쪽 발이 바닥을 딛고')
    expect(job).toMatchObject({ width: 64, height: 64 })
    expect(job.cuts.map(({ number }) => number)).toEqual([1, 2, 3, 4, 5, 6])
    const base = decodePng(await readFile(join(folder, 'base.png')))
    for (const { number, limit: [left, top, right, bottom], headTop } of job.cuts) {
      // Each model lies in its own area, which ends at the floor row.
      const pose = decodePng(await readFile(join(folder, `pose-${number}.png`)))
      expect(pose.width).toBe(64 * job.poseZoom)
      for (let y = 0; y < pose.height; y++) for (let x = 0; x < pose.width; x++) if (pixelAt(pose, x, y)) {
        const [cx, cy] = [x, y].map((at) => Math.floor(at / job.poseZoom))
        if (cx < left || cx > right || cy < top || cy > bottom) throw new Error(`${number}: ${cx},${cy}`)
      }
      expect(headTop).toBeGreaterThanOrEqual(top)
    }
    // What trails may still be where the cuts before and after have it, round the loop.
    const spans = [...cli.prompt.matchAll(/^\d컷: 목표 x (\d+)~(\d+).* 한계 x (\d+)~(\d+)/gm)].map((found) => found.slice(1).map(Number))
    expect(spans).toHaveLength(6)
    for (const [i, [, , low, high]] of spans.entries()) for (const [left, right] of [spans[(i + 5) % 6], spans[(i + 1) % 6]]) {
      expect(low).toBeLessThanOrEqual(left)
      expect(high).toBeGreaterThanOrEqual(right)
    }
    // base.txt is the same picture in letters.
    const [head, rows] = (await readFile(join(folder, 'base.txt'), 'utf8')).split('\n\n')
    const colors = new Map(head.split('\n').slice(1).map((line) => [line[0], line.slice(2)]))
    const left = Number(head.match(/x=(\d+)/)![1])
    for (const line of rows.trimEnd().split('\n')) {
      const [, y, cells] = line.match(/^ *(\d+) (.+)$/)!
      for (const [i, cell] of [...cells].entries()) expect(colors.get(cell) ?? null).toBe(pixelAt(base, left + i, Number(y)))
    }
  }, 60_000)

  it('먼 쪽 다리가 가려진 컷만 요청문에 적고, 걷기의 규칙에는 아무것도 붙지 않는다', async () => {
    // Both legs of a walk show, though its far arm goes behind the body.
    const { cli, folder } = await run('걷기-e', { kind: 'stage' })
    expect(cli.prompt).not.toContain('가려진 컷')
    expect(cli.prompt).toContain('뺄 수 있습니다. 목록에 없는')
    expect(cli.prompt).toContain('안쪽 선과 그림자는 남기세요. 디딘 발의')

    const edges = { left: 0, right: 63, top: 0, bottom: 63 }
    const hidden = [{ arms: true, legs: false }, { arms: true, legs: true }, { arms: false, legs: true }, { arms: true, legs: true }]
    const job: DirectJob = { base: decodePng(await readFile(join(folder, 'base.png'))), palette: null, head: null, poseZoom: 8,
      cuts: hidden.map((of, i) => ({ cutId: `c${i + 1}`, number: i + 1, area: { aim: edges, limit: edges, headTop: null }, hidden: of })) }
    const told = { given: [], name: '', view: '', face: '', carried: '', halves: '', motion: '', poseGiven: '', poseRule: '', floor: '62', cuts: '4 몸을 접는다' }
    const { prompt } = await directRequest({ ...options, worker: worker('codex') }, folder, job, await readWords(options.resourceRoot, 'motion-direct.md'), told, [])
    expect(prompt).not.toMatch(/\{\{|undefined|NaN/)
    expect(prompt).toContain('4 몸을 접는다\n먼 쪽이 가려진 컷: 2, 4컷 팔과 다리 / 3컷 다리. ')
    expect(prompt).toContain('몸에 가려진 것만 뺄 수 있습니다. 다만 [컷]의 「먼 쪽이 가려진 컷」에 적힌 컷에서는')
    expect(prompt).toContain('안쪽 선과 그림자는 남기세요. 「먼 쪽이 가려진 컷」에 적힌 컷에서만')
    expect(prompt).toContain('여기에 없는 컷은 두 다리와 두 발을 모두 보이게 그립니다.')
  }, 60_000)

  it('agy로는 동작을 그릴 수 없다고 까닭을 말한다', async () => {
    const stage = await stageOf('걷기')
    const agy: RunWorker = { type: 'cli', choice: { tool: 'agy', model: null, account: null, effort: null } }
    await expect(prepareMotionRun({ target: { root: lib.root, assetId, stageId: stage.stageId }, task: { kind: 'stage' }, worker: agy, seenDraftHash: null }, { ...options, agyDraw: true }))
      .rejects.toThrow('agy는 큰 그림만 만들 수 있어 쓰지 않습니다. Codex나 Claude를 골라 주세요.')
  })

  it('영역, 팔레트, 머리 크기, 빠진 컷을 재어 어긋난 컷만 돌려보내고, 맞으면 돌려보내지 않는다', async () => {
    const { cli, folder, job } = await run('걷기', { kind: 'stage' })
    // The still picture is right but for the cuts whose model's head rises or falls more than two rows.
    const moved = job.cuts.filter(({ headTop }) => Math.abs(headTop! - job.head[1]) > 2).map(({ number }) => number)
    expect(moved.length).toBeGreaterThan(0)
    await paint(folder, job)
    const still = (await cli.followUp!())!
    expect([...still.matchAll(/^(\d)컷: (.+)$/gm)].map(([, number, words]) => [Number(number), words])).toEqual(moved.map((number) => [number, expect.stringMatching(/^머리끝[^·]*$/)]))
    // Moved to the model's rows without its feet, nothing is off.
    await paint(folder, job, (image, number) => {
      const by = job.cuts[number - 1].headTop! - job.head[1]
      const old = { ...image, data: image.data.slice() }
      for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) setPixel(image, x, y, y <= job.cuts[number - 1].limit[3] && y - by >= 0 && y - by < 64 ? pixelAt(old, x, y - by) : null)
    })
    expect(await cli.followUp!()).toBeNull()
    const [left, top, right, bottom] = job.head
    await paint(folder, job, (image, number) => {
      if (number === 1) setPixel(image, job.cuts[0].limit[2] + 3, 30, '#e0a458')
      if (number === 2) setPixel(image, 32, 40, '#12ab34')
      if (number === 3) {
        // The head a third larger, over the old one.
        const base = { ...image, data: image.data.slice() }
        const [cx, low] = [(left + right) / 2, bottom]
        for (let y = 0; y < bottom; y++) for (let x = 0; x < 64; x++) {
          const [sx, sy] = [Math.round(cx + (x - cx) / 1.33), Math.round(low + (y - low) / 1.33)]
          setPixel(image, x, y, sy >= top && sy < bottom && sx >= left && sx < right ? pixelAt(base, sx, sy) : null)
        }
      }
    })
    await rm(join(folder, 'out', 'cut-4.png'))
    await rm(join(folder, 'out', 'cut-5.png'))
    await symlink(join(folder, 'base.png'), join(folder, 'out', 'cut-5.png'))
    const wrong = (await cli.followUp!())!
    expect(wrong).toMatch(/1컷: 그릴 영역을 넘음 · 오른쪽 3칸/)
    expect(wrong).toMatch(/2컷: .*등록 밖 색 1칸/)
    expect(wrong).toMatch(/3컷: .*머리 크기 1[1-4]\d%/)
    expect(wrong).toMatch(/4컷: out\/cut-4\.png가 없음/)
    expect(wrong).toMatch(/5컷: out\/cut-5\.png가 없음/)
    expect(wrong).toContain('줄이거나 늘리거나 자르거나')
  }, 60_000)

  it('그린 컷을 작업본에 받고, 어긋난 점은 그 컷에 남기고, 큰 그림의 축척은 만들지 않는다', async () => {
    const { stage, folder, job, take } = await run('걷기', { kind: 'stage' })
    await paint(folder, job, (image, number) => { if (number === 2) setPixel(image, job.cuts[1].limit[0] - 2, 30, '#e0a458') })
    await writeFile(join(folder, 'out', 'hands.json'), JSON.stringify({ 1: [[20, 40], [44, 40]], 2: [[21, 41]], 3: [[900, 2]] }))
    const { skipped } = await take()
    expect(skipped).toEqual({ changed: [], empty: [] })
    const { document } = await stage.readDraft()
    const { aiPlan } = await readMotion(stage)
    const ids = aiPlan!.cuts.map(({ cutId }) => cutId)
    expect(document.frames.map(({ id }) => id)).toEqual(ids)
    expect(Object.keys(aiPlan!.drawn!)).toEqual(ids)
    expect(aiPlan!.hands).toEqual({ [ids[0]]: [{ x: 20, y: 40 }, { x: 44, y: 40 }], [ids[1]]: [{ x: 21, y: 41 }] })
    expect(await exists(join(stage.dir, 'plan-scale.json'))).toBe(false)
    const view = await openMotion({ root: lib.root, assetId, stageId: stage.stageId })
    const notes = view.planChecks!.filter(({ text }) => text.startsWith('그릴 영역을 넘음'))
    expect(notes).toEqual([{ cutId: ids[1], level: 'note', text: '그릴 영역을 넘음 · 왼쪽 2칸' }])
    const shown = (await readPoseSheet(folder))!
    expect(shown.picture).toBeUndefined()
    expect(shown.cutIds).toEqual(ids)
    expect(shown.notes![ids[1]]).toContain('그릴 영역을 넘음 · 왼쪽 2칸')
  }, 60_000)

  it('한 컷만 다시 그리면 그 컷만 바뀌고, 못 그린 컷은 전 그림을 지킨다', async () => {
    const stage = await stageOf('걷기')
    const ids = (await readMotion(stage)).aiPlan!.cuts.map(({ cutId }) => cutId)
    const cels = async () => ((await stage.readDraft()).document.layers.find((layer) => layer.kind === 'pixel') as { cels: Record<string, { image: { hash: string } }> }).cels
    const before = await cels()
    const { cli, folder, job, take } = await run('걷기', { kind: 'redo', redo: { kind: 'cuts', frameIds: [ids[2], ids[4]], reason: '발을 더 높이' } })
    expect(job.cuts.map(({ number }) => number)).toEqual([1, 2])
    expect(cli.prompt).toContain('고칠 점: 발을 더 높이')
    expect(cli.prompt).toContain('target-3.png, target-5.png')
    expect(cli.prompt).toContain('neighbor-2.png, neighbor-4.png, neighbor-6.png')
    await paint(folder, job, (image) => setPixel(image, 32, 40, '#e0a458'))
    await rm(join(folder, 'out', 'cut-2.png'))
    expect((await take()).skipped).toEqual({ changed: [], empty: [5] })
    const after = await cels()
    expect(ids.filter((id) => before[id].image.hash !== after[id].image.hash)).toEqual([ids[2]])
  }, 60_000)

  it('보기 명령은 레이어를 숫자 순서로 합쳐 비교하고, 레이어가 달라도 컷을 받는다', async () => {
    const at = { root: lib.root, assetId }
    const name = '레이어 걷기'
    const made = await poseSession(at, { type: 'create', name, request: '', template: 'humanoid-walk' }, options)
    await poseSession(at, { type: 'draw', id: made.view!.id, hash: made.view!.hash }, options)
    const { cli, folder, job, take } = await run(name, { kind: 'stage' })
    await paint(folder, job)
    await writeFile(join(folder, 'draw.py'), 'pass\n')
    const layers = join(folder, 'out', 'layers')
    await mkdir(layers)
    const base = await readFile(join(folder, 'base.png'))
    const image = decodePng(base)
    const pixel = image.data.findIndex((value, index) => index % 4 === 3 && value === 255) >> 2
    const x = pixel % image.width
    const y = Math.floor(pixel / image.width)
    setPixel(image, x, y, job.palette.find((color) => color !== pixelAt(image, x, y))!)
    await writeFile(join(layers, '1-2-body.png'), encodePng(image))
    await writeFile(join(layers, '1-10-fixed.png'), base)
    await writeFile(join(layers, '2-1-body.png'), encodePng(image))
    const [command, ...args] = cli.command!
    const { stdout } = await promisify(execFile)(command, args)
    expect(stdout).toContain('레이어 합성 일치: 2장')
    expect(stdout).toContain('레이어 합성 다름: 1칸')
    expect(stdout).toContain('레이어 없음')
    expect((await take()).skipped).toEqual({ changed: [], empty: [] })
  }, 60_000)

  it('대기는 기준 그림에서 시작해 숨 쉬는 곳만 고치라고 하고, 바뀐 칸이 어디인지 잰다', async () => {
    const at = { root: lib.root, assetId }
    const made = await poseSession(at, { type: 'create', name: '대기', request: '', template: 'humanoid-idle' }, options)
    await poseSession(at, { type: 'draw', id: made.view!.id, hash: made.view!.hash }, options)
    const { cli, folder, job } = await run('대기', { kind: 'stage' })
    const { still } = job as Job & { still: { picture: boolean; feet: number; most: number } }
    expect(still.picture).toBe(true)
    expect(await readFile(join(folder, 'still.png'))).toEqual(await readFile(join(folder, 'base.png')))
    expect(cli.prompt).not.toMatch(/\{\{|undefined|NaN/)
    expect(cli.prompt).toContain('모든 컷을 still.png에서 시작하세요')
    expect(cli.prompt).toContain(`${still.feet}줄부터 아래의 발은 모든 컷에서 같습니다`)

    // Only the chest moves: nothing to mend.
    const chest = job.head[3] + 4
    const color = job.palette.at(-1)!
    await paint(folder, job, (image, number) => { if (number > 1) setPixel(image, 32, chest, color) })
    expect(await cli.followUp!()).toBeNull()
    // The look the AI runs counts the same cells.
    await writeFile(join(folder, 'draw.py'), 'pass\n')
    const [command, ...args] = cli.command!
    const { stdout } = await promisify(execFile)(command, args)
    expect(stdout).toContain(`바뀐 칸 1개(몸의 0%) · ${chest}~${chest}줄`)
    // A foot, an eye and a whole body drawn again.
    await paint(folder, job, (image, number) => {
      if (number === 2) for (let x = 0; x < 64; x++) if (pixelAt(image, x, still.feet + 1)) setPixel(image, x, still.feet + 1, color)
      if (number === 3) setPixel(image, 32, job.head[1] + 4, color)
      if (number === 4) for (let y = job.head[3]; y < still.feet; y++) for (let x = 0; x < 64; x++) if (pixelAt(image, x, y)) setPixel(image, x, y, color)
    })
    const wrong = (await cli.followUp!())!
    expect([...wrong.matchAll(/^(\d)컷: (.+)$/gm)].map(([, number, words]) => [Number(number), words])).toEqual([
      [2, expect.stringMatching(/^발이 \d+칸 바뀜/)], [3, expect.stringContaining('머리와 얼굴이 1칸 바뀜')], [4, expect.stringContaining('숨 쉬는 곳만 다시 칠해야 함')]
    ])
  }, 60_000)

  it('옷차림을 볼 그림은 베이스와 두 컷씩 나란히 놓고, 세 가지만 묻는다', async () => {
    const folder = await mkdtemp(join(temp, 'outfit-'))
    const figure = (color: string): Rgba => {
      const image = blankImage(20, 20)
      for (let y = 4; y < 18; y++) for (let x = 8; x < 12; x++) setPixel(image, x, y, color)
      return image
    }
    const { files, words } = await writeOutfits(folder, figure('#ff0000'), ['#00ff00', '#0000ff', '#ffff00'].map(figure))
    expect(files.map((file) => file.split('/').at(-1))).toEqual(['outfit-1.png', 'outfit-2.png'])
    const colors = async (file: string) => {
      const image = decodePng(await readFile(file))
      return [...new Set(Array.from({ length: image.width }, (_, x) => pixelAt(image, x, image.height >> 1)))].filter((color) => color !== '#c8c8d0')
    }
    expect(await colors(files[0])).toEqual(['#ff0000', '#00ff00', '#0000ff'])
    expect(await colors(files[1])).toEqual(['#ff0000', '#ffff00'])
    expect(words).toContain('outfit-2.png: 왼쪽부터 기준 그림, 3번 컷')
    expect(words).toContain('requested와 natural을 false로 하지 않습니다')
  })
})
