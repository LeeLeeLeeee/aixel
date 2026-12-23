import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { exists } from '../../src/core/fsx'
import { createLibrary, openLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptMotion, completeMotionCli, prepareMotionCli, prepareMotionRun, serializeMotionRun } from '../../src/core/stages/motionRuns'
import { findMotions, motionSourceKind, openMotion, readMotion, rebaseMotion } from '../../src/core/stages/motions'
import { pickInfo } from '../../src/core/stages/motionPick'
import { characterGoal } from '../../src/shared/characterSteps'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { createCharacter } from '../../src/core/stages/character'
import { PARTS } from '../../src/core/stages/character'
import { redrawTargets } from '../../src/core/stages/redrawFit'
import { celKey, createPlannedMotion, planChecks, planGround, readPlanChecks, readPlanRules, savePlannedCuts } from '../../src/core/stages/plannedMotion'
import { runRecordPath } from '../../src/core/stages/plannedFill'
import { recordPlannedNotes, type RunPicturePixels } from '../../src/core/stages/plannedRuns'
import { readPinned } from '../../src/core/stages/state'
import { processPicture } from '../../src/core/stages/picturePixels'
import type { AiPlanCut } from '../../src/shared/motionPlan'
import type { PicturePixelsInput } from '../../src/shared/picturePixels'
import type { RunTask, RunWorker } from '../../src/shared/runs'
import { quarterBiped } from '../fixtures/quarterBiped'
import { seedTouch } from '../fixtures/rigCharacter'
import { writeExportBundle } from '../../src/core/exportBundle'
import { bundleStage } from '../../src/core/stages/kinds'
import { confirmMotion, listMotions, recordMotionReview } from '../../src/core/stages/motions'
import { EditorSession } from '../../src/main/editorService'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

// W99 k4 ②안 (pxdesign 「동작 ②안과 작업 화면」, 검증 목록 k4): the AI plans first, a person edits the plan, one sheet
// is drawn from it and goes through the shared pixel step. The AI and its sheet are faked; the pixel step is the
// stand-in with px-core's call shape.
const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }
const codex: RunWorker = { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } }
const noop = (): void => {}

const walkAnswer = JSON.stringify({
  cuts: [
    { durationMs: 100, poseText: '왼발 뒤꿈치 디딤', grounded: true, supportFoot: 'left' },
    { durationMs: 100, poseText: '왼발로 체중 받음', grounded: true, supportFoot: 'left' },
    { durationMs: 100, poseText: '왼발 지나감', grounded: true, supportFoot: 'left' },
    { durationMs: 100, poseText: '오른발 앞으로', grounded: true, supportFoot: 'left' },
    { durationMs: 100, poseText: '오른발 뒤꿈치 디딤', grounded: true, supportFoot: 'right' },
    { durationMs: 100, poseText: '오른발로 체중 받음', grounded: true, supportFoot: 'right' },
    { durationMs: 100, poseText: '오른발 지나감', grounded: true, supportFoot: 'right' },
    { durationMs: 100, poseText: '왼발 앞으로', grounded: true, supportFoot: 'right' }
  ],
  loopText: '왼발 뒤꿈치 디딤으로 이어짐'
})

describe.skipIf(!pythonPath)('W99 k4 AI 계획 동작', () => {
  let temp: string
  let lib: Library
  let assetId: string
  let runs = 0
  const asked: PicturePixelsInput[] = []
  const located: string[][] = []
  // px-core's own processing (grid, size and place, palette, checks) on the saved sheet; only the AI's answers are faked:
  // every drawn cut gets a hand region, and the hand touch-up hands the draft back as it was.
  const pixels: RunPicturePixels = (_asset, _stageId, _choice, input, services, signal) => {
    asked.push(input)
    return processPicture(input, services, signal, {
      locate: async (_, reference) => {
        expect(reference).toBe(input.aiReference?.path)
        located.push(input.cuts.map(({ cutId }) => cutId))
        return new Map(input.cuts.map(({ cutId }) => [cutId, [{ id: 'hand', part: 'hand' as const, box: { x: 0.4, y: 0.4, width: 0.2, height: 0.2 }, outline: [[0.42, 0.42], [0.58, 0.42], [0.58, 0.58], [0.42, 0.58]] as [number, number][] }]]))
      },
      edit: async (_cut, draft, _colors, images) => {
        expect(images[0]).toBe(input.aiReference?.path)
        return draft
      }
    })
  }

  beforeAll(async () => {
    registerBuiltinMethods()
    temp = await mkdtemp(join(tmpdir(), 'aixel-w99k4-'))
    lib = await createLibrary(join(temp, 'lib'), 'W99 k4')
    const made = await quarterBiped(lib, pythonPath!, { ne: false })
    assetId = made.assetId
    lib = await openLibrary(lib.root)
  }, 600_000)
  afterAll(async () => { if (temp) await rm(temp, { recursive: true, force: true }) })

  const target = () => ({ root: lib.root, assetId })
  const stageOf = async (name: string) => {
    const asset = await openAsset(lib, assetId)
    const { stage } = (await findMotions(asset)).find(({ settings }) => settings.request.name === name)!
    return { asset, stageId: stage.stageId, stage }
  }
  const draftOf = async (stage: StageStore<PixelDocument>) => await stage.hasDraft() ? (await stage.readDraft()).document : null

  /** One run up to its CLI request and result. `sheet` fakes the AI's sheet: which cells it painted. */
  async function run(stageId: string, stage: StageStore<PixelDocument>, task: RunTask, message: string | null = null, sheet?: { columns: number; rows: number; painted: number[]; cell: number; color: string; size: { width: number; height: number } }, processSheet = pixels) {
    const runId = `k4-${++runs}`
    const draft = await draftOf(stage)
    const prepared = await prepareMotionRun({ target: { ...target(), stageId }, task, worker: codex, seenDraftHash: draft ? documentHash(draft) : null }, options)
    const folder = join(temp, runId)
    await mkdir(folder, { recursive: true })
    const cli = await prepareMotionCli(prepared, folder)
    const first = sheet && cli?.images?.[0] ? await readFile(cli.images[0]) : null
    if (sheet) {
      const { columns, rows, cell, size } = sheet
      const image = blankImage(columns * cell, rows * cell)
      const k = cell / size.width
      for (const n of sheet.painted) {
        const x0 = ((n - 1) % columns) * cell
        const y0 = Math.floor((n - 1) / columns) * cell
        // A standing figure: the fixture's box (x 26–37, y 8–59) drawn big.
        for (let y = Math.round(8 * k); y < Math.round(60 * k); y++) for (let x = Math.round(26 * k); x < Math.round(38 * k); x++) setPixel(image, x0 + x, y0 + y, sheet.color)
      }
      await writeFile(join(folder, 'out', 'candidate-1.png'), encodePng(image))
    }
    const result = await completeMotionCli(prepared, folder, message, noop, undefined, runId, processSheet)
    return { runId, prepared, folder, cli, first, result, accept: () => acceptMotion(prepared, result!, runId) }
  }

  it('계획 요청은 그림을 요청하지 않고, 받은 계획은 고친 대로 남고 한 시트로 그린다', async () => {
    const stageId = await createPlannedMotion(target(), { name: '걷기', description: '', loop: true, reference: { name: '걷기(기본 동작)' } })
    const { stage, asset } = await stageOf('걷기')
    expect((await openMotion({ ...target(), stageId })).aiPlan).toMatchObject({ state: 'planning', cuts: [] })
    // 06을 확정한 부위 캐릭터는 그대로 06에서 계획하고 보낸다.
    expect(await bundleStage(asset)).toBe('06-parts')
    expect((await readMotion(stage)).source.stageId).toBe('06-parts')

    // 「계획 요청」: words only (base picture attached), nothing drawn.
    const plan = await run(stageId, stage, { kind: 'motionPlan' }, walkAnswer)
    expect(plan.cli).toMatchObject({ imagesOnly: true })
    expect(plan.cli?.write).toBeUndefined()
    // The confirmed 모형 goes along as a proportions reference only.
    expect(plan.cli?.images?.map((file) => file.split('/').at(-1))).toEqual(['base.png', 'model.png'])
    expect(plan.cli?.prompt).toContain('모형 그림(model.png)')
    expect(plan.result).toBeNull()
    expect(asked).toHaveLength(0)
    let view = await openMotion({ ...target(), stageId })
    expect(view.aiPlan?.state).toBe('ready')
    expect(view.aiPlan?.cuts).toHaveLength(8)
    expect(view.hasDraft).toBe(false)
    const ids = view.aiPlan!.cuts.map(({ cutId }) => cutId)
    // The plan's rows are the motion's plan (frame count, words, times).
    expect((await readMotion(stage)).request.frameCount).toBe(8)

    // 8 → 6 cuts in the cut row, one bad time: kept as written (opened again), but nothing is drawn from it.
    const six: AiPlanCut[] = view.aiPlan!.cuts.filter((_, i) => i !== 2 && i !== 6).map((cut, i) => i === 2 ? { ...cut, durationMs: 5 } : cut)
    const limits = readPlanRules(options.resourceRoot)
    await savePlannedCuts({ ...target(), stageId }, six, limits)
    view = await openMotion({ ...target(), stageId })
    expect(view.aiPlan?.cuts.map(({ cutId }) => cutId)).toEqual(six.map(({ cutId }) => cutId))
    await expect(run(stageId, stage, { kind: 'stage' })).rejects.toThrow('3번 컷 · 시간은 20–2000ms 정수')
    const fixed = six.map((cut, i) => i === 2 ? { ...cut, durationMs: 140 } : cut)
    await savePlannedCuts({ ...target(), stageId }, fixed, limits)

    // 「그림 만들기」: one sheet of the six cuts; cell 4 left empty by the AI stays empty under its own id.
    const source = (await readPinned(asset, (await readMotion(stage)).source)).document
    const color = source.palette.find((c) => c.toLowerCase().startsWith('#c0602e')) ?? source.palette[1]
    const draw = await run(stageId, stage, { kind: 'stage' }, '', { columns: 3, rows: 2, painted: [1, 2, 3, 5, 6], cell: 256, color, size: source })
    // The real processing asked where each cut's hand is (faked answer) before its touch-up.
    expect(located.at(-1)).toHaveLength(6)
    expect(draw.cli).toMatchObject({ write: true, generationLimit: 1 })
    expect(draw.cli?.prompt).toContain('3열 × 2행 시트, 칸 6개.')
    expect(draw.cli?.prompt).not.toContain('자세 그림')
    expect(asked).toHaveLength(1)
    expect(draw.cli?.prompt).toContain(source.palette.join(', '))
    expect(draw.cli?.prompt).toContain('부분 그림판')
    expect(draw.cli?.prompt).toContain('요청 하나에 그림 생성 1번')
    expect(draw.cli?.prompt).not.toContain('feature-board')
    expect(draw.cli?.images).toEqual([join(draw.folder, 'reference-01.png')])
    const board = decodePng(draw.first!)
    expect([board.width, board.height]).toEqual([768, 640])
    expect(draw.first!.equals(await readFile(draw.cli!.images![0]))).toBe(true)
    expect(asked[0].aiReference).toEqual({ path: join(draw.folder, 'pixel-reference.png'), scale: 8 })
    const small = decodePng(await readFile(asked[0].source.path))
    const large = decodePng(await readFile(asked[0].aiReference!.path))
    expect([small.width, small.height, large.width, large.height]).toEqual([64, 64, 512, 512])
    const nearest = blankImage(512, 512)
    for (let i = 0; i < 512 * 512; i++) {
      const at = 4 * (Math.floor(i / (512 * 8)) * 64 + Math.floor((i % 512) / 8))
      nearest.data.set(small.data.subarray(at, at + 4), i * 4)
    }
    expect(Buffer.from(large.data).equals(nearest.data)).toBe(true)
    expect(asked[0].cuts.map(({ cutId, cell }) => [cutId, cell])).toEqual(fixed.map(({ cutId }, i) => [cutId, i + 1]))
    await draw.accept()
    const drawn = (await draftOf(stage))!
    expect(drawn.frames.map(({ id, durationMs }) => [id, durationMs])).toEqual(fixed.map(({ cutId, durationMs }) => [cutId, durationMs]))
    const cels = (drawn.layers.find((layer) => layer.kind === 'pixel' && layer.visible) as Extract<PixelDocument['layers'][number], { kind: 'pixel' }>).cels
    expect(fixed.map(({ cutId }) => !!cels[cutId])).toEqual([true, true, true, false, true, true])
    view = await openMotion({ ...target(), stageId })
    expect(view.planChecks).toContainEqual({ cutId: fixed[0].cutId, level: 'note', text: expect.stringContaining('위아래 흔들림') })
    expect(view.drawnBlocks).toContain('4번 컷 · 누락 · 그려지지 않음')
    expect(view.canConfirm).toBe(false)
    expect(ids).toContain(fixed[0].cutId)

    // Times only: the draft's times follow, nothing waits on a drawing.
    const timed = fixed.map((cut) => ({ ...cut, durationMs: cut.durationMs + 20 }))
    await savePlannedCuts({ ...target(), stageId }, timed, limits)
    view = await openMotion({ ...target(), stageId })
    expect(view.aiPlan?.stale).toEqual([fixed[3].cutId])
    expect((await draftOf(stage))!.frames.map(({ durationMs }) => durationMs)).toEqual(timed.map(({ durationMs }) => durationMs))

    // Words of cut 2 changed: it waits on 「다시 그리기」 and stops confirming.
    const worded = timed.map((cut, i) => i === 1 ? { ...cut, poseText: '왼발로 체중 받으며 무릎 굽힘' } : cut)
    await savePlannedCuts({ ...target(), stageId }, worded, limits)
    view = await openMotion({ ...target(), stageId })
    expect(view.aiPlan?.stale).toEqual([worded[1].cutId, worded[3].cutId])
    expect(view.drawnBlocks).toContain('2번 컷 · 계획이 바뀜 · 다시 그리기 필요')

    // 「다시 그리기」 of cuts 2 and 4: the neighbours go along read only, the earlier scale is kept. While it runs cut 4's
    // words change again and every time changes: only cut 2 is taken, with the newest times.
    const redo = await run(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', reason: '', frameIds: [worded[1].cutId, worded[3].cutId] } }, '',
      { columns: 2, rows: 1, painted: [1, 2], cell: 256, color, size: source })
    expect(redo.cli?.images?.map((file) => file.split('/').at(-1))).toEqual(['reference-01.png', 'target-2.png', 'neighbor-1.png', 'neighbor-3.png', 'neighbor-5.png'])
    expect(asked[1].previousScale).toEqual({ step: asked[0].previousScale?.step ?? expect.any(Number), cellStep: expect.any(Number) })
    const latest = worded.map((cut, i) => ({ ...cut, durationMs: 200 + i, ...(i === 3 && { poseText: '오른발 높이 들기' }) }))
    await savePlannedCuts({ ...target(), stageId }, latest, limits)
    await redo.accept()
    const after = (await draftOf(stage))!
    const afterCels = (after.layers.find((layer) => layer.kind === 'pixel' && layer.visible) as Extract<PixelDocument['layers'][number], { kind: 'pixel' }>).cels
    expect(after.frames.map(({ durationMs }) => durationMs)).toEqual(latest.map(({ durationMs }) => durationMs))
    expect(afterCels[latest[1].cutId]).toBeDefined()
    expect(afterCels[latest[3].cutId]).toBeUndefined()
    view = await openMotion({ ...target(), stageId })
    expect(view.aiPlan?.stale).toEqual([latest[3].cutId])
    // The other cuts' pictures did not change.
    for (const i of [0, 2, 4, 5]) expect(afterCels[latest[i].cutId]).toEqual(cels[latest[i].cutId])
    expect(await exists(join(stage.dir, 'plan-checks.json'))).toBe(true)
  }, 120_000)

  it('직접 칠한 컷은 「손질한 컷도」 없이 다시 그리지 않는다', async () => {
    const stageId = await createPlannedMotion(target(), { name: '손 흔들기', description: '', loop: false, reference: { name: '없음' } })
    const { stage, asset } = await stageOf('손 흔들기')
    await run(stageId, stage, { kind: 'motionPlan' }, JSON.stringify({ cuts: [{ durationMs: 120, poseText: '손 듦', grounded: true }, { durationMs: 120, poseText: '손 내림', grounded: true }] }))
    const source = (await readPinned(asset, (await readMotion(stage)).source)).document
    const draw = await run(stageId, stage, { kind: 'stage' }, '', { columns: 2, rows: 1, painted: [1, 2], cell: 128, color: source.palette[1], size: source })
    await draw.accept()
    const draft = await stage.readDraft()
    const first = draft.document.frames[0].id
    const index = draft.document.layers.findIndex((layer) => layer.kind === 'pixel' && layer.visible)
    const cel = (draft.document.layers[index] as Extract<PixelDocument['layers'][number], { kind: 'pixel' }>).cels[first]
    const warnings = async () => (await openMotion({ ...target(), stageId })).planChecks?.filter(({ cutId }) => cutId === first).map(({ text }) => text).join()
    expect(await warnings()).toContain('특징 미확인 · 기준 그림의 작은 특징 1곳')
    const changed = decodePng(await asset.blobs.get(cel.image))
    setPixel(changed, 30, 30, source.palette[0])
    const painted = { ...cel, image: await asset.blobs.put(encodePng(changed), 'png') }
    await stage.saveEdit({ author: 'human', reason: '손질', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', index, 'cels', first], before: cel as never, after: painted as never }] })
    expect(await warnings()).toContain('특징 미확인')
    await recordPlannedNotes(asset, stage, readPlanRules(options.resourceRoot))
    expect(await warnings()).toContain('특징 미확인')
    await expect(run(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', reason: '', frameIds: [first] } })).rejects.toThrow('손질한 컷 1번')
    await expect(run(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', reason: '', frameIds: [first], overwriteHand: true } }, '',
      { columns: 1, rows: 1, painted: [1], cell: 128, color: source.palette[1], size: source })).resolves.toBeTruthy()
  }, 120_000)

  it('새 기준을 고르면 모든 컷을 새 기준 그림으로 시트 한 장에 다시 그린다', async () => {
    const stageId = await createPlannedMotion(target(), { name: '숨쉬기', description: '', loop: true, reference: { name: '없음' } })
    const { stage, asset } = await stageOf('숨쉬기')
    await run(stageId, stage, { kind: 'motionPlan' }, JSON.stringify({ cuts: [{ durationMs: 200, poseText: '숨 들이쉼', grounded: true }, { durationMs: 200, poseText: '숨 내쉼', grounded: true }] }))
    const source = (await readPinned(asset, (await readMotion(stage)).source)).document
    const sheet = { columns: 2, rows: 1, painted: [1, 2], cell: 128, color: source.palette[1], size: source }
    await (await run(stageId, stage, { kind: 'stage' }, '', sheet)).accept()
    const old = (await readMotion(stage)).source
    // 이미 그린 동작은 같은 기준으로 다시 「그림 만들기」를 보내지 않는다.
    await expect(run(stageId, stage, { kind: 'stage' })).rejects.toThrow('이미 그린 동작입니다')
    await new StageStore<PixelDocument>(asset, PARTS).commitVersion('human')
    await rebaseMotion({ ...target(), stageId })
    const fresh = (await readMotion(stage)).source
    expect(fresh).not.toEqual(old)
    const redraw = await run(stageId, stage, { kind: 'stage' }, '', sheet)
    expect(redraw.prepared.planned).toMatchObject({ send: (await readMotion(stage)).aiPlan!.cuts.map(({ cutId }) => cutId), rebase: true })
    await redraw.accept()
    const draft = await stage.readDraft()
    expect(draft.origin?.inputs[0]).toEqual(fresh)
    expect(draft.history.done).toHaveLength(2)
    await stage.undoEdit()
    expect((await stage.readDraft()).origin?.inputs[0]).toEqual(old)
    await stage.redo()
    expect((await openMotion({ ...target(), stageId })).aiPlan).toMatchObject({ stale: [], handCuts: [] })
  }, 120_000)

  it('부분 그림판을 채울 수 없으면 빈 칸 이름을 알리고 시트 요청을 멈춘다', async () => {
    const { asset } = await createCharacter(lib.root, { name: '허리가 빈 사람', request: '서 있는 사람', gameId: null })
    const picture = blankImage(64, 64)
    setPixel(picture, 32, 4, '#c0602e')
    setPixel(picture, 32, 59, '#c0602e')
    await seedTouch(asset, picture)
    const own = assetId
    assetId = asset.meta.assetId
    try {
      const stageId = await createPlannedMotion(target(), { name: '걷기', description: '', loop: true, reference: { name: '걷기' } })
      const { stage } = await stageOf('걷기')
      await run(stageId, stage, { kind: 'motionPlan' }, walkAnswer)
      await expect(run(stageId, stage, { kind: 'stage' })).rejects.toThrow(/^부분 그림판의 「허리」 칸이 비었습니다/)
    } finally {
      assetId = own
    }
  })

  it('모형이 없는 캐릭터도 확정한 손질 그림으로 계획을 받고 한 시트로 그린다', async () => {
    // A character with only a confirmed 손질 판: no 몸 구조, no 모형, no 부위.
    const { asset: bare } = await createCharacter(lib.root, { name: '모형 없는 사람', request: '서 있는 사람', gameId: null })
    const picture = blankImage(64, 64)
    for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(picture, x, y, '#c0602e')
    await seedTouch(bare, picture)
    const own = assetId
    assetId = bare.meta.assetId
    try {
      // 동작 고르기 opens with the AI plan only: every 기본 동작 name as a reference, no body kind; the 모형 ways say why.
      const info = await pickInfo(await openAsset(lib, assetId))
      expect(info?.planOnly?.body).toBeNull()
      expect(info?.planOnly?.names.map(({ name }) => name)).toContain('걷기')
      expect(info?.why).toBe('모형을 먼저 맞춰 주세요')
      expect(info?.directions).toEqual([])

      const stageId = await createPlannedMotion(target(), { name: '걷기', description: '', loop: true, reference: { name: '걷기' } })
      const { stage, asset } = await stageOf('걷기')
      expect(motionSourceKind(await readMotion(stage))).toBe('draw')
      const plan = await run(stageId, stage, { kind: 'motionPlan' }, walkAnswer)
      expect(plan.cli?.images?.map((file) => file.split('/').at(-1))).toEqual(['base.png'])
      expect(plan.cli?.prompt).not.toContain('모형 그림')
      expect(plan.cli?.prompt).not.toContain('몸 종류')
      const cuts = (await openMotion({ ...target(), stageId })).aiPlan!.cuts
      expect(cuts).toHaveLength(8)

      const source = (await readPinned(asset, (await readMotion(stage)).source)).document
      const draw = await run(stageId, stage, { kind: 'stage' }, '', { columns: 3, rows: 3, painted: [1, 2, 3, 4, 5, 6, 7, 8], cell: 256, color: '#c0602e', size: source })
      expect(draw.cli?.prompt).toContain('3열 × 3행 시트, 칸 8개.')
      await draw.accept()
      const draft = await stage.readDraft()
      const drawn = draft.document
      expect(drawn.frames.map(({ id }) => id)).toEqual(cuts.map(({ cutId }) => cutId))
      const cels = (drawn.layers.find((layer) => layer.kind === 'pixel' && layer.visible) as Extract<PixelDocument['layers'][number], { kind: 'pixel' }>).cels
      expect(cuts.every(({ cutId }) => !!cels[cutId])).toBe(true)
      // W166: the editor's floor line is the row the checks use, not the lowest row painted in the cut shown.
      const { row } = (await planGround(asset, source))!
      expect((await (await EditorSession.open(lib.root, assetId, stageId)).view()).footRow).toBe(row)
      expect((await (await EditorSession.open(lib.root, assetId, '04-touch')).view()).footRow).toBeUndefined()

      // One pixel above the first head only changes the rendered height at alpha >= 128.
      const settings = await readMotion(stage)
      const image = await asset.blobs.put(encodePng(picture), 'png')
      for (const { cutId } of cuts) cels[cutId] = { ...cels[cutId], image, x: 0, y: 0 }
      setPixel(picture, 30, 0, '#c0602e')
      for (const alpha of [127, 128]) {
        picture.data[30 * 4 + 3] = alpha
        cels[cuts[0].cutId].image = await asset.blobs.put(encodePng(picture), 'png')
        const checks = await planChecks(asset, stage, settings, draft, [])
        expect(checks.some(({ text }) => text.includes('키 차이 0px'))).toBe(alpha === 127)
      }
    } finally {
      assetId = own
    }
  }, 120_000)

  it('처음부터 부위 리그를 고른 캐릭터가 04만 확정했으면 계획·그리기·다시 열기·보내기가 모두 04 판을 쓴다', async () => {
    // 부위 리그와 모형을 고르고 만들었지만 06은 아직 확정하지 않은 캐릭터: 04 손질만 확정.
    const { asset: rigged } = await createCharacter(lib.root, { name: '04만 확정', request: '서 있는 사람', gameId: null, partRig: 'biped', mannequin: true })
    const picture = blankImage(64, 64)
    for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(picture, x, y, '#c0602e')
    await seedTouch(rigged, picture)
    const own = assetId
    assetId = rigged.meta.assetId
    try {
      const touch = (await new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch').latestVersion())!
      expect(await bundleStage(await openAsset(lib, assetId))).toBe('04-touch')
      expect((await listMotions(target(), options)).sourceVersion).toBe(touch.version)

      const stageId = await createPlannedMotion(target(), { name: '뛰기', description: '', loop: true, reference: { name: '뛰기' } })
      const goal = async () => characterGoal(await readCharacterTasks(target()), (await listMotions(target(), options)).motions)
      expect(await goal()).toBe('stand')
      const { stage, asset } = await stageOf('뛰기')
      expect((await readMotion(stage)).source).toMatchObject({ stageId: '04-touch', version: touch.version })
      await run(stageId, stage, { kind: 'motionPlan' }, JSON.stringify({ cuts: [
        { durationMs: 100, poseText: '왼발 디딤', grounded: true, supportFoot: 'left' },
        { durationMs: 100, poseText: '두 발 뜸', grounded: false },
        { durationMs: 100, poseText: '오른발 디딤', grounded: true, supportFoot: 'right' }
      ] }))
      const source = (await readPinned(asset, (await readMotion(stage)).source)).document
      const draw = await run(stageId, stage, { kind: 'stage' }, '', { columns: 2, rows: 2, painted: [1, 2, 3], cell: 256, color: '#c0602e', size: source })
      await draw.accept()
      const view = await openMotion({ ...target(), stageId })
      expect(view.upstreamChanged).toBe(false)
      // 그림 검토는 모의: 적어 둔 검토로 확정한다.
      await recordMotionReview(stage, view.draftHash!, (await readMotion(stage)).source, 'codex', '그림 검토', [])
      expect((await openMotion({ ...target(), stageId })).drawnBlocks ?? []).toEqual([])
      await confirmMotion({ ...target(), stageId }, view.draftHash!)
      expect(await goal()).toBe('move')

      // 보내기: 04 판에서 나가고, 새 계획 동작은 그린 판의 바닥선만 싣는다(손·부위 좌표는 확인된 것이 없어 싣지 않음).
      const written = await writeExportBundle(await openLibrary(lib.root), assetId, options)
      const motion = JSON.parse(await readFile(join(written.dir, 'asset.json'), 'utf8')).motions['뛰기']
      expect(motion).toMatchObject({ frameCount: 3, frameWidth: 64, frameHeight: 64, directionGroundY: 59 })
      expect(motion.hand).toBeUndefined()
      expect(motion.partRig).toBeUndefined()
    } finally {
      assetId = own
    }
  }, 120_000)

  it('계획 답이 형식에 맞지 않으면 계획을 쓰지 않는다', async () => {
    const stageId = await createPlannedMotion(target(), { name: '점프', description: '', loop: false, reference: { name: '없음' } })
    const { stage } = await stageOf('점프')
    await expect(run(stageId, stage, { kind: 'motionPlan' }, '{"cuts":[{"durationMs":5,"poseText":"웅크림","grounded":true}]}')).rejects.toThrow('1번 컷 · 시간은')
    expect((await openMotion({ ...target(), stageId })).aiPlan).toMatchObject({ state: 'planning', cuts: [] })
    await expect(createPlannedMotion(target(), { name: '점프', description: '', loop: false, reference: { name: '없음' } })).rejects.toThrow('같은 이름')
  }, 60_000)

  async function savedWalk(name: string) {
    const stageId = await createPlannedMotion(target(), { name, description: '', loop: true, reference: { name: '없음' } })
    const { stage, asset } = await stageOf(name)
    const motion = { ...target(), stageId }
    await run(stageId, stage, { kind: 'motionPlan' }, walkAnswer)
    const source = (await readPinned(asset, (await readMotion(stage)).source)).document
    const sheet = { columns: 3, rows: 3, painted: [1, 2, 3, 4, 5, 6, 7, 8], cell: 128, color: source.palette[1], size: source }
    const draw = await run(stageId, stage, { kind: 'stage' }, '', sheet, async (...args) => {
      const result = await pixels(...args)
      // The feet stop above a prop. Cell 3 fails during touch-up.
      for (const cut of result.cuts) cut.footY = 54
      result.cuts[2].drawn = false
      return result
    })
    await draw.accept()
    const dir = join(asset.dir, 'runs', draw.runId)
    await cp(draw.folder, join(dir, 'work'), { recursive: true })
    await writeFile(join(dir, 'prepared.json'), JSON.stringify(serializeMotionRun(draw.prepared)))
    await writeFile(join(dir, 'run.json'), JSON.stringify({ view: { target: motion, runId: draw.runId, state: 'done', decision: 'accepted' } }))
    const fill = async () => (await openMotion(motion)).aiPlan?.fill
    const file = join(dir, 'work/pixels/picture-input.json')
    const cuts = (await readMotion(stage)).aiPlan!.cuts
    const task: RunTask = { kind: 'redo', fillFrom: draw.runId, redo: { kind: 'cuts', reason: '', frameIds: [cuts[2].cutId] } }
    return { stageId, stage, motion, draw, dir, fill, file, cuts, task }
  }

  it('반대 발이 더 낮은 이웃은 키만 쓰고 정상 이웃의 발 행에 맞춘다', async () => {
    const { stage, cuts } = await savedWalk('걷기 반대 접점')
    const asset = await openAsset(lib, assetId)
    const settings = await readMotion(stage)
    const draft = await stage.readDraft()
    const { document } = draft
    const layer = document.layers.find(item => item.kind === 'pixel')
    if (!layer || layer.kind !== 'pixel') throw new Error('그림 레이어 없음')
    const [left, target, , right] = cuts.map(cut => cut.cutId)
    const checks = await readPlanChecks(stage)
    for (const id of [left, right]) {
      const image = blankImage(64, 64)
      const floor = id === left ? 59 : 58
      for (let y = id === left ? 8 : 15; y <= floor; y++) {
        for (let x = 26; x < 38; x++) {
          if (y < 40 || x < 31 || (x >= 33 && (id === right || y <= 55))) setPixel(image, x, y, '#223344')
        }
      }
      layer.cels[id] = { image: await asset.blobs.put(encodePng(image), 'png'), x: 0, y: 0, z: 0 }
      checks[id] = { image: celKey(document, id), items: [], footY: floor, feet: [{ x: 28, y: floor }, { x: 35, y: id === right ? floor : 55 }] }
    }
    const targets = (dir: 's' | 'se') => redrawTargets(asset, draft, { ...settings, dir }, checks, [target], readPlanRules(options.resourceRoot).footTolerance)
    expect((await targets('se'))[target]).toEqual({ height: 48, floor: 59 })
    expect((await targets('s'))[target]).toEqual({ height: 48, floor: 58 })
  })

  it.each(['계획', '그림'])('받기 전에 이웃 %s이 바뀌어 목표가 달라지면 해당 컷만 보류한다', async change => {
    const { stageId, stage, cuts, motion } = await savedWalk('걷기 이웃 ' + change)
    const asset = await openAsset(lib, assetId)
    const source = (await readPinned(asset, (await readMotion(stage)).source)).document
    const [neighbor, first, , , , second] = cuts.map(cut => cut.cutId)
    const moveNeighbor = async () => {
      const doc = (await stage.readDraft()).document
      const index = doc.layers.findIndex(item => item.kind === 'pixel')
      const layer = doc.layers[index]
      if (layer.kind !== 'pixel') throw new Error('그림 레이어 없음')
      const y = layer.cels[neighbor].y
      await stage.saveEdit({ author: 'human', reason: '이웃 키 바꾸기', baseHash: documentHash(doc),
        changes: [{ type: 'value', path: ['layers', index, 'cels', neighbor, 'y'], before: y, after: y + 12 }] })
    }
    if (change === '계획') await moveNeighbor()
    const frameIds = change === '계획' ? [first] : [first, second]
    const redo = await run(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', frameIds, reason: '' } }, '',
      { columns: frameIds.length, rows: 1, painted: frameIds.map((_, i) => i + 1), cell: 128, color: source.palette[0], size: source })
    expect(redo.prepared.planned?.redrawTargets?.[first]?.height).toBe(change === '계획' ? 48 : 52)
    if (change === '그림') await moveNeighbor()
    else await savePlannedCuts(motion, cuts.map((c, i) => i ? c : { ...c, poseText: '무릎을 더 높이' }), readPlanRules(options.resourceRoot))
    const before = (await stage.readDraft()).document
    expect(await redo.accept()).toEqual({ changed: [2], empty: [] })
    const after = (await stage.readDraft()).document
    expect(celKey(after, first)).toEqual(celKey(before, first))
    expect(celKey(after, neighbor)).toEqual(celKey(before, neighbor))
    if (frameIds.includes(second)) expect(celKey(after, second)).not.toEqual(celKey(before, second))
    else expect(after).toEqual(before)
    const notes = async () => (await openMotion(motion)).planChecks?.filter(item => item.text.includes('이웃 컷이 바뀌어'))
    expect(await notes()).toEqual([{ cutId: first, level: 'note', text: expect.stringContaining('보정 보류') }])
    await stage.undoEdit()
    expect(await notes()).toEqual([])
    await stage.redo()
    expect(await notes()).toHaveLength(1)
  }, 60_000)

  it('일부 다시 그린 시트의 빈 컷은 그때의 배수와 바닥을 재사용하고 바뀐 기록을 거른다', async () => {
    const { stageId, stage, cuts, fill, dir, draw: first } = await savedWalk('걷기 부분 보정')
    expect(first.prepared.planned?.redrawTargets).toBeUndefined()
    const asset = await openAsset(lib, assetId)
    const source = (await readPinned(asset, (await readMotion(stage)).source)).document
    const frameIds = [cuts[1].cutId, cuts[2].cutId]
    const sheet = { columns: 2, rows: 1, painted: [1, 2], cell: 128, color: source.palette[1], size: source }
    const draw = await run(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', frameIds: [...frameIds].reverse(), reason: '' } }, '', sheet,
      async (_asset, _stage, _choice, input, services, signal) => {
        const path = await services.picture(signal)
        const small = decodePng(await readFile(path))
        small.data.fill(0, 0, 4 * small.width * 40)
        await writeFile(path, encodePng(small))
        const result = await processPicture(input, services, signal, {
          locate: async () => new Map(input.cuts.map(c => [c.cutId, [
            { id: 'sole', part: 'foot', box: { x: .35, y: .8, width: .3, height: .18 } },
            { id: 'hand', part: 'hand', box: { x: .4, y: .4, width: .2, height: .2 },
              outline: [[.42, .42], [.58, .42], [.58, .58], [.42, .58]] }
          ]])),
          edit: async (cut, image) => {
            if (cut.cell === 2) throw new Error('손질 중단')
            return image
          }
        })
        expect(result.cuts[1].redrawFit).toMatchObject({ height: 52, floor: 59, groundY: 59 })
        expect(result.cuts[1].redrawFit?.step).toBeLessThan(result.step)
        expect(result.cuts[1].drawn).toBe(false)
        return result
      })
    await draw.accept()
    const saved = join(dir, '..', draw.runId)
    await cp(draw.folder, join(saved, 'work'), { recursive: true })
    await writeFile(join(saved, 'prepared.json'), JSON.stringify(serializeMotionRun(draw.prepared)))
    await writeFile(join(saved, 'run.json'), JSON.stringify({ view: { target: draw.prepared.target, runId: draw.runId, state: 'done', decision: 'accepted' } }))
    expect(await fill()).toMatchObject({ runId: draw.runId, kept: 7 })
    const task: RunTask = { kind: 'redo', fillFrom: draw.runId, redo: { kind: 'cuts', reason: '', frameIds: [frameIds[1]] } }
    const job = await run(stageId, stage, task)
    const draft = (folder: string) => readFile(join(folder, 'pixels/draft-2.png'))
    expect(await draft(job.folder)).toEqual(await draft(draw.folder))
    const path = join(saved, 'work/pixels/picture-output.json')
    const original = await readFile(path, 'utf8')
    const out = JSON.parse(original)
    out.cuts[1].redrawFit.step *= 2
    await writeFile(path, JSON.stringify(out))
    expect(await fill()).toMatchObject({ reason: '저장한 컷의 보정 배수가 다릅니다.' })
    await writeFile(path, original)
    await job.accept()
    expect(await fill()).toBeUndefined()
    await stage.undoEdit()
    expect(await fill()).toMatchObject({ runId: draw.runId })
    await stage.undoEdit()
    expect(await fill()).toMatchObject({ runId: first.runId })
    await stage.redo()
    expect(await fill()).toMatchObject({ runId: draw.runId })
  }, 60_000)

  it.each(['base.png', 'reference-01.png'])('복사한 실행의 %s 원본만 읽고, 빈 컷 손질에는 확대본을 보낸다', async (name) => {
    const { stageId, stage, draw, dir, fill, file, task } = await savedWalk('걷기 ' + (name === 'base.png' ? '새 기록' : '옛 기록'))
    const work = join(dir, 'work')
    const base = join(work, 'base.png')
    const ai = join(work, 'pixel-reference.png')
    const small = await readFile(base)
    const large = await readFile(ai)
    expect([decodePng(small).width, decodePng(large).width]).toEqual([64, 512])
    if (name === 'reference-01.png') {
      const input = JSON.parse(await readFile(file, 'utf8'))
      input.source.path = join(work, name)
      delete input.aiReference
      await writeFile(file, JSON.stringify(input))
      const path = runRecordPath(stage, draw.runId)
      const record = JSON.parse(await readFile(path, 'utf8'))
      delete record.inputHash
      await writeFile(path, JSON.stringify(record))
      await rm(base)
      await writeFile(join(work, name), small)
    }
    expect(await fill()).toMatchObject({ runId: draw.runId, kept: 7 })
    const calls = located.length
    const job = await run(stageId, stage, task)
    const input = asked.at(-1)!
    expect(located).toHaveLength(calls)
    expect(input.source.path).toBe(join(job.folder, 'base.png'))
    expect(input.aiReference).toEqual({ path: join(job.folder, 'pixel-reference.png'), scale: 8 })
    expect((await readFile(input.source.path)).equals(small)).toBe(true)
    expect((await readFile(input.aiReference!.path)).equals(large)).toBe(true)

    // A stale absolute path still points to the intact original outside this copy.
    await writeFile(join(work, name), large)
    if (name === 'base.png') await writeFile(ai, small)
    expect(await fill()).toMatchObject({ reason: '저장한 시트의 기준 그림이 다릅니다.' })
  }, 60_000)

  it('저장한 부위와 발 위치를 대조하고, 받기 직전 기준 컷 편집과 계획 다시 실행을 보호한다', async () => {
    const { stageId, stage, motion, draw, fill, file, cuts, task } = await savedWalk('천천히 걷기')
    const original = await readFile(file, 'utf8')
    const changed = JSON.parse(original)
    changed.cuts[2].regions[0].box.x = 0.3
    await writeFile(file, JSON.stringify(changed))
    expect(await fill()).toMatchObject({ reason: '저장한 부위 정보가 실행 기록과 다릅니다.' })
    await writeFile(file, original)
    const path = runRecordPath(stage, draw.runId)
    const record = JSON.parse(await readFile(path, 'utf8'))
    const legacy = { ...record }
    delete legacy.inputHash
    await writeFile(path, JSON.stringify(legacy))
    expect(await fill()).toMatchObject({ unverifiedRegions: true })
    await writeFile(path, JSON.stringify(record))

    const job = await run(stageId, stage, task)
    expect(job.prepared.planned!.fill!.floor).toBe(54)
    const preview = JSON.parse(await readFile(runRecordPath(stage, job.runId), 'utf8'))
    expect(preview.floorWarnings?.join(' ')).toContain('발 위치')
    const before = (await stage.readDraft()).document
    const index = before.layers.findIndex((item) => item.kind === 'pixel')
    const layer = before.layers[index]
    if (layer.kind !== 'pixel') throw new Error('그림 레이어 없음')
    const changes = Object.entries(layer.cels).map(([id, cel]) => ({
      type: 'value' as const, path: ['layers', index, 'cels', id, 'y'], before: cel.y, after: cel.y - 2
    }))
    await stage.saveEdit({ author: 'human', reason: '받은 컷 올리기', baseHash: documentHash(before), changes })
    await expect(job.accept()).rejects.toThrow('받은 컷')
    await stage.undo()

    const edited = cuts.map((cut, i) => i ? cut : { ...cut, poseText: '바뀐 자세' })
    await savePlannedCuts(motion, edited, readPlanRules(options.resourceRoot))
    await stage.undo()
    const store = job.prepared.stage
    const save = store.saveEdit.bind(store)
    vi.spyOn(store, 'saveEdit').mockImplementationOnce(async (input) => {
      await stage.redo()
      expect(documentHash((await stage.readDraft()).document)).toBe(documentHash(before))
      return save(input)
    })
    await expect(job.accept()).rejects.toThrow('계획')
    expect((await readMotion(stage)).aiPlan!.cuts[0].poseText).toBe('바뀐 자세')
    expect((await stage.readDraft()).document).toEqual(before)
  }, 60_000)
})
