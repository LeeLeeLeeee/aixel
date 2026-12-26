import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { drawPoseFit, guideImage } from '../../src/core/methods/pixel/mannequin'
import { createLibrary, openLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptMotion, completeMotionCli, prepareMotionCli, prepareMotionRun } from '../../src/core/stages/motionRuns'
import { findMotions, listMotions, motionSourceKind, openMotion, readMotion, rebaseMotion, keepMotionSource } from '../../src/core/stages/motions'
import { createCharacter, PARTS } from '../../src/core/stages/character'
import { pixelDocument } from '../../src/core/stages/pictures'
import { poseSession } from '../../src/core/stages/motionPose'
import { pickInfo } from '../../src/core/stages/motionPick'
import { cutPictureNotes, groundRow, readPlanRules, savePlannedCuts } from '../../src/core/stages/plannedMotion'
import { selectExportPreview } from '../../src/core/exportBundle'
import { readPinned, versionRef } from '../../src/core/stages/state'
import type { AiPlanCut } from '../../src/shared/motionPlan'
import type { RunTask, RunWorker } from '../../src/shared/runs'
import { oldPlan, planCuts } from '../fixtures/oldPlan'
import { quarterBiped } from '../fixtures/quarterBiped'
import { confirmTestFit, confirmTestStage, runTestRigStage, seedTouch } from '../fixtures/rigCharacter'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

// W99 k4 리뷰(review-w99k4.md) 반례: 사람이 칠한 컷·고친 글이 사라지지 않고, AI 요청에 사람이 고른 것이 실린다.
// The AI is faked: the test writes its cuts itself.
const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }
const codex: RunWorker = { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } }
const noop = (): void => {}
type PixelLayer = Extract<PixelDocument['layers'][number], { kind: 'pixel' }>
const pixelLayers = (document: PixelDocument): PixelLayer[] => document.layers.filter((layer): layer is PixelLayer => layer.kind === 'pixel' && layer.visible)

describe.skipIf(!pythonPath)('W99 k4 리뷰 반례', () => {
  let temp: string
  let lib: Library
  let assetId: string
  let runs = 0

  beforeAll(async () => {
    registerBuiltinMethods()
    temp = await mkdtemp(join(tmpdir(), 'aixel-w99k4r-'))
    lib = await createLibrary(join(temp, 'lib'), 'W99 k4 리뷰')
    assetId = (await quarterBiped(lib, pythonPath!, { ne: true })).assetId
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

  /** One run up to its CLI request and result; `painted` fakes which of the sent cuts the AI drew (a standing figure). */
  async function run(stageId: string, stage: StageStore<PixelDocument>, task: RunTask, painted: number[] = []) {
    const runId = `k4r-${++runs}`
    const draft = await draftOf(stage)
    const prepared = await prepareMotionRun({ target: { ...target(), stageId }, task, worker: codex, seenDraftHash: draft ? documentHash(draft) : null }, options)
    const folder = join(temp, runId)
    await mkdir(folder, { recursive: true })
    const cli = await prepareMotionCli(prepared, folder)
    const { width, height } = JSON.parse(await readFile(join(folder, 'job.json'), 'utf8')) as { width: number; height: number }
    for (const n of painted) {
      const image = blankImage(width, height)
      for (let y = 10; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
      // Each run draws a new picture.
      setPixel(image, 20 + runs % 5, 30, '#c0602e')
      await writeFile(join(folder, 'out', `cut-${n}.png`), encodePng(image))
    }
    const result = await completeMotionCli(prepared, folder, '', noop, undefined, runId)
    return { runId, prepared, folder, cli, result, accept: () => acceptMotion(prepared, result!, runId) }
  }

  /** A motion of six cuts, its poses confirmed and drawn once. */
  async function drawn(name: string) {
    const made = await poseSession(target(), { type: 'create', name, request: '', template: 'humanoid-walk' }, options)
    await poseSession(target(), { type: 'draw', id: made.view!.id, hash: made.view!.hash }, options)
    const { stage, asset, stageId } = await stageOf(name)
    await (await run(stageId, stage, { kind: 'stage' }, [1, 2, 3, 4, 5, 6])).accept()
    const ids = (await readMotion(stage)).aiPlan!.cuts.map(({ cutId }) => cutId)
    return { stageId, stage, asset, ids }
  }

  /** A person moves cut `id`'s picture one cell right on layer `index` (a hand edit). */
  async function paint(stage: StageStore<PixelDocument>, id: string, index?: number) {
    const draft = await stage.readDraft()
    const at = index ?? draft.document.layers.findIndex((layer) => layer.kind === 'pixel' && layer.visible)
    const layer = draft.document.layers[at] as PixelLayer
    const cel = layer.cels[id] ?? Object.values(pixelLayers(draft.document)[0].cels)[0]
    const after = { ...cel, x: cel.x + 1 }
    await stage.saveEdit({ author: 'human', reason: '손질', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', at, 'cels', id], before: (layer.cels[id] ?? null) as never, after: after as never }] })
    return after
  }

  it('1·2. 새 기준으로 다시 만들 때 손질한 컷은 묻기 전에 덮지 않고, 기다리는 동안 고친 컷의 그림도 남는다', async () => {
    const { stageId, stage, asset, ids } = await drawn('걷기 손질')
    const painted = await paint(stage, ids[0])
    const parts = new StageStore<PixelDocument>(asset, (await readMotion(stage)).source.stageId)
    const basis = (await parts.readDraft()).document
    await parts.saveEdit({ author: 'human', reason: '새 색과 넓이', baseHash: documentHash(basis), changes: [
      { type: 'value', path: ['palette'], before: basis.palette, after: [...basis.palette, '#abcdef'] },
      { type: 'value', path: ['width'], before: basis.width, after: basis.width + 1 }
    ] })
    await parts.commitVersion('human')
    await rebaseMotion({ ...target(), stageId })
    // 「손질한 컷도」를 켜야 손질한 컷까지 보낸다.
    const all = await prepareMotionRun({ target: { ...target(), stageId }, task: { kind: 'stage', overwriteHand: true }, worker: codex, seenDraftHash: documentHash((await draftOf(stage))!) }, options)
    expect(all.planned).toMatchObject({ send: ids, rebase: true })
    const oldOrigin = (await stage.readDraft()).origin
    const redraw = await run(stageId, stage, { kind: 'stage' }, [1, 2, 3, 4, 5])
    expect(redraw.prepared.planned).toMatchObject({ send: ids.slice(1), rebase: true })
    // 받기 전에 3번 컷의 자세 글을 고친다: 3번은 받지 않고, 원래 그림은 남는다.
    const before = pixelLayers((await draftOf(stage))!)[0].cels[ids[2]]
    const plan = (await readMotion(stage)).aiPlan!.cuts.map((cut, i) => i === 2 ? { ...cut, poseText: '왼발 높이' } : cut)
    await savePlannedCuts({ ...target(), stageId }, plan, readPlanRules(options.resourceRoot))
    expect(await redraw.accept()).toEqual({ changed: [3], empty: [] })
    const after = (await draftOf(stage))!
    expect(after.palette).toContain('#abcdef')
    expect(after.width).toBe(basis.width + 1)
    const cels = pixelLayers(after)[0].cels
    expect(cels[ids[0]]).toEqual(painted)
    expect(cels[ids[2]]).toEqual(before)
    expect(cels[ids[1]]).toBeDefined()
    const view = await openMotion({ ...target(), stageId })
    expect(view.upstreamChanged).toBe(false)
    // 손질한 1번은 다음 다시 그리기에서도 묻고, 글이 바뀐 3번은 다시 그리기를 기다린다.
    expect(view.aiPlan?.handCuts).toEqual([ids[0]])
    expect(view.aiPlan?.stale).toEqual([ids[2]])
    await expect(run(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', reason: '', frameIds: [ids[0]] } })).rejects.toThrow('손질한 컷 1번')
    // W230: 레이어 둘로 나뉜 컷은 「손질한 컷도」를 켜도 못 보내므로 그 까닭을 먼저 알린다.
    const whole = (await stage.readDraft()).document
    const extra = { ...pixelLayers(whole)[0], id: 'piece', name: '조각', cels: { [ids[0]]: painted } }
    await stage.saveEdit({ author: 'human', reason: '떼기', baseHash: documentHash(whole), changes: [{ type: 'value', path: ['layers'], before: whole.layers as never, after: [...whole.layers, extra] as never }] })
    for (const overwriteHand of [undefined, true]) {
      await expect(run(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', reason: '', frameIds: [ids[0]], overwriteHand } })).rejects.toThrow('1번 컷 그림이 레이어 2장에 나뉘어')
    }
    await stage.undoEdit()
    const kept = await readMotion(stage)
    await stage.undoEdit()
    expect((await stage.readDraft()).origin).toEqual(oldOrigin)
    expect((await stage.readDraft()).document.width).toBe(basis.width)
    expect((await stage.readDraft()).document.palette).not.toContain('#abcdef')
    await stage.redo()
    expect((await stage.readDraft()).origin?.inputs[0]).toEqual(kept.source)
    await (await run(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', frameIds: [ids[0]], overwriteHand: true, reason: '' } }, [1])).accept()
    expect((await openMotion({ ...target(), stageId })).aiPlan?.handCuts).toEqual([])
    await stage.undoEdit()
    expect(await readMotion(stage)).toEqual(kept)
    expect((await openMotion({ ...target(), stageId })).aiPlan?.handCuts).toEqual([ids[0]])
    // The other directions in this fixture still use the original canvas.
    await parts.undoEdit()
    await parts.commitVersion('human')
  }, 180_000)

  it('작아진 새 기준에 손질 컷이 잘리면 받기 전에 멈춘다', async () => {
    const { stageId, stage, asset, ids } = await drawn('작은 기준')
    await paint(stage, ids[0])
    await new StageStore<PixelDocument>(asset, (await readMotion(stage)).source.stageId).commitVersion('human')
    await rebaseMotion({ ...target(), stageId })
    const before = await stage.readDraft()
    const redraw = await run(stageId, stage, { kind: 'stage' }, [1])
    await expect(acceptMotion(redraw.prepared, { ...redraw.result!, width: 16 }, redraw.runId)).rejects.toThrow('잘립니다')
    expect(await stage.readDraft()).toEqual(before)
  }, 180_000)

  it('받기의 검사도 함께 되돌리고 다시 한다', async () => {
    const { stageId, stage, ids } = await drawn('검사 복원')
    const redraw = await run(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', frameIds: ids, reason: '' } }, [1, 2])
    const side = (name: string) => join(stage.dir, 'plan-' + name + '.json')
    const values = () => readFile(side('checks'), 'utf8').then((text) => JSON.parse(text) as unknown)
    await writeFile(side('checks'), JSON.stringify({ [ids[0]]: { image: null, items: [{ cutId: ids[0], level: 'block', text: '크기 오류' }] } }))
    const before = await values()
    await redraw.accept()
    const after = await values()
    expect(after).not.toEqual(before)
    await stage.undoEdit()
    expect(await values()).toEqual(before)
    await stage.redo()
    expect(await values()).toEqual(after)
  }, 180_000)

  it('3. 결과를 기다리는 동안 다른 보이는 레이어에 칠한 컷은 받지 않는다', async () => {
    const { stageId, stage, ids } = await drawn('숨쉬기 레이어')
    // A second visible pixel layer, added by a person.
    const draft = await stage.readDraft()
    const first = pixelLayers(draft.document)[0]
    const extra = { ...structuredClone(first), id: 'layer-extra', name: '덧칠', cels: {} }
    await stage.saveEdit({ author: 'human', reason: '레이어 추가', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers'], before: draft.document.layers as never, after: [...draft.document.layers, extra] as never }] })
    expect((await openMotion({ ...target(), stageId })).aiPlan?.handCuts).toEqual([])
    const redo = await run(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', reason: '', frameIds: [ids[0]] } }, [1])
    const index = (await stage.readDraft()).document.layers.findIndex((layer) => layer.id === 'layer-extra')
    const late = await paint(stage, ids[0], index)
    await expect(redo.accept()).rejects.toThrow('받을 컷이 없습니다')
    expect(((await draftOf(stage))!.layers[index] as PixelLayer).cels[ids[0]]).toEqual(late)
  }, 180_000)

  it('4. 빈 재요청 결과는 기존 컷을 지우지 않는다', async () => {
    const { stageId, stage, ids } = await drawn('손 흔들기 빈칸')
    const before = pixelLayers((await draftOf(stage))!)[0].cels
    const redo = await run(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', reason: '', frameIds: ids } }, [1])
    await redo.accept()
    const cels = pixelLayers((await draftOf(stage))!)[0].cels
    expect(cels[ids[0]]).toBeDefined()
    expect(cels[ids[1]]).toEqual(before[ids[1]])
    const view = await openMotion({ ...target(), stageId })
    expect(view.drawnBlocks ?? []).not.toContain('2번 컷 · 누락 · 그려지지 않음')
    // The empty cut was not drawn again: it still waits on its redraw.
    expect(view.planChecks?.some(({ cutId, text }) => cutId === ids[1] && text.includes('새 그림 없음'))).toBe(true)
  }, 180_000)

  it('6. 자세 글 고침도 같은 편집 기록에 남아, 순서 되돌리기가 나중 글을 함께 지우지 않는다', async () => {
    const { stageId, stage } = await oldPlan(lib, assetId, { name: '앉기 순서', cuts: planCuts(3) })
    const ids = planCuts(3).map(({ cutId }) => cutId)
    const limits = readPlanRules(options.resourceRoot)
    const plan = (await readMotion(stage)).aiPlan!.cuts
    const swapped: AiPlanCut[] = [plan[1], plan[0], plan[2]]
    await savePlannedCuts({ ...target(), stageId }, swapped, limits)
    const worded = swapped.map((cut, i) => i === 2 ? { ...cut, poseText: '무릎 굽힘' } : cut)
    await savePlannedCuts({ ...target(), stageId }, worded, limits)
    // The newest step is the words: undoing it keeps the order.
    await stage.undoEdit()
    let now = (await readMotion(stage)).aiPlan!.cuts
    expect(now.map(({ cutId }) => cutId)).toEqual([ids[1], ids[0], ids[2]])
    expect(now[2].poseText).toBe('자세 3')
    await stage.redo()
    now = (await readMotion(stage)).aiPlan!.cuts
    expect(now[2].poseText).toBe('무릎 굽힘')
  }, 180_000)

  it('14. 바닥선은 발 줄: 부위 뼈대의 발 줄이나 모형의 바닥점, 없으면 맨 아래 줄을 쓰고 확인으로 표시한다', async () => {
    const parts = (await new StageStore<PixelDocument>(await openAsset(lib, assetId), PARTS).latestVersion())!.document
    const rig = parts.layers.find((layer) => layer.kind === 'rig-part' && layer.parts.length) as Extract<PixelDocument['layers'][number], { kind: 'rig-part' }>
    const foot = rig.skeleton!.groundY
    // A sword whose tip hangs below the feet.
    const picture = blankImage(64, 64)
    for (let y = 8; y <= foot; y++) setPixel(picture, 30, y, '#c0602e')
    for (let y = foot; y < 64; y++) setPixel(picture, 40, y, '#888888')
    expect(groundRow(parts, picture, null)).toEqual({ row: foot, guessed: false })
    expect(groundRow(parts, picture, { ground: { x: 32, y: foot } })).toEqual({ row: foot, guessed: false })
    const plain = { ...parts, layers: parts.layers.filter((layer) => layer.kind !== 'rig-part') }
    expect(groundRow(plain, picture, { ground: { x: 32, y: foot + 1 } })).toEqual({ row: foot, guessed: false })
    expect(groundRow(plain, picture, null)).toEqual({ row: 63, guessed: true })

    // A grounded cut whose feet stand on the floor while the sword tip is lower: no foot note. An air cut whose feet are
    // up is not 「바닥에 닿음」 because of its sword.
    const rules = readPlanRules(options.resourceRoot)
    const ground = { row: foot, guessed: false }
    expect(cutPictureNotes(picture, { cutId: 'a', durationMs: 100, poseText: '', grounded: true }, picture, ground, rules, foot).map(({ text }) => text)).toEqual([])
    expect(cutPictureNotes(picture, { cutId: 'b', durationMs: 100, poseText: '', grounded: false }, picture, ground, rules, foot - 6).map(({ text }) => text)).toEqual([])
    // Feet not found: the lowest row is used and said.
    expect(cutPictureNotes(picture, { cutId: 'c', durationMs: 100, poseText: '', grounded: true }, picture, ground, rules).map(({ text }) => text)).toContain('발을 찾지 못함 · 맨 아래 줄로 봄')
  }, 180_000)

  it('7. 04에서 시작한 계획 동작은 06을 처음 확정하면 기준 바뀜을 알리고, 새 기준을 고르면 06으로 옮긴다', async () => {
    const { asset: rigged } = await createCharacter(lib.root, { name: '06 늦게', request: '서 있는 사람', gameId: null, partRig: 'biped', mannequin: true })
    const picture = blankImage(64, 64)
    for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(picture, x, y, '#c0602e')
    await seedTouch(rigged, picture)
    const own = assetId
    assetId = rigged.meta.assetId
    try {
      const { stageId, stage } = await oldPlan(lib, assetId, { name: '뛰기', cuts: planCuts(2), loop: true, picture })
      const { asset } = stage
      expect((await openMotion({ ...target(), stageId })).upstreamChanged).toBe(false)
      expect(groundRow((await readPinned(asset, (await readMotion(stage)).source)).document, picture, null)?.guessed).toBe(true)
      expect((await openMotion({ ...target(), stageId })).aiPlan?.groundGuess).toBe(true)

      await stage.commitVersion('human')
      const touch = (await new StageStore<PixelDocument>(asset, '04-touch').latestVersion())!
      const joints = new StageStore<PixelDocument>(asset, '05-joints')
      await joints.createDraft(touch.document, 'human', { inputs: [versionRef(asset, touch)], startedFrom: null })
      await joints.commitVersion('human')
      // 06 confirmed for the first time.
      const parts = new StageStore<PixelDocument>(asset, PARTS)
      if (!(await parts.hasDraft())) await parts.createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [versionRef(asset, (await joints.latestVersion())!)], startedFrom: null })
      await parts.commitVersion('human')
      const preview = await selectExportPreview(asset, (await parts.latestVersion())!)
      expect(preview.motions.find((m) => m.stage.stageId === stageId)).toMatchObject({ olderSource: true, latestSource: { stageId: PARTS } })
      const view = await openMotion({ ...target(), stageId })
      expect(view.upstreamChanged).toBe(true)
      expect(view.needsSourceChoice).toBe(true)
      expect((await listMotions(target(), options)).motions.find((m) => m.stageId === stageId)?.upstreamChanged).toBe(true)
      await rebaseMotion({ ...target(), stageId })
      const settings = await readMotion(stage)
      expect(settings.source.stageId).toBe(PARTS)
      expect(motionSourceKind(settings)).toBe('rig')
    } finally {
      assetId = own
    }
  }, 180_000)

  it('12. 모형만 확정한 캐릭터는 부위를 확정하기 전까지 자세로 만드는 길만 안내한다', async () => {
    const seal = await startBodyPlan(lib, { example: 'seal' }, '')
    await actBodyPlan(lib, seal, { type: 'confirm', hash: (await openBodyPlan(lib, seal)).hash })
    const ref = { template: seal, templateVersion: 1 }
    const { asset } = await createCharacter(lib.root, { name: '모형만', request: '옆에서 보는 물개', gameId: null, bodyPlan: { id: seal, version: 1 }, mannequin: true })
    const box = blankImage(64, 64)
    for (let y = 20; y < 52; y++) for (let x = 8; x < 56; x++) setPixel(box, x, y, '#c0602e')
    const fit = drawPoseFit(ref, { azimuth: 270, elevation: 0 }, box)
    await seedTouch(asset, guideImage(fit, fit.rest, 64, 64, { joints: false }))
    await confirmTestFit(asset, fit)
    const before = await pickInfo(await openAsset(lib, asset.meta.assetId))
    expect(before?.fit).toBeTruthy()
    expect(before?.planOnly).toBe(true)
    const target = { root: lib.root, assetId: asset.meta.assetId }
    for (const stageId of ['05-joints', PARTS]) {
      await runTestRigStage({ ...target, stageId }, pythonPath, stageId)
      await confirmTestStage({ ...target, stageId })
    }
    expect((await pickInfo(await openAsset(lib, asset.meta.assetId)))?.planOnly).toBeUndefined()
  }, 300_000)


  it('편집기 시간 변경 직후 이전 컷 줄에서 글을 저장해도 새 시간이 남는다', async () => {
    const { stageId, stage } = await oldPlan(lib, assetId, { name: '시간 경합', cuts: planCuts(2) })
    const doc = (await stage.readDraft()).document
    const plan = (await readMotion(stage)).aiPlan!.cuts
    await stage.saveEdit({ author: 'human', reason: '시간', baseHash: documentHash(doc), changes: [{ type: 'value', path: ['frames', 0, 'durationMs'], before: 120, after: 220 }] })
    plan[0].poseText = '왼발부터'
    await savePlannedCuts({ ...target(), stageId }, plan, readPlanRules(options.resourceRoot), 'draft')
    expect((await stage.readDraft()).document.frames[0].durationMs).toBe(220)
    expect((await readMotion(stage)).aiPlan!.cuts[0].durationMs).toBe(220)
  }, 180_000)

  it('같은 그림을 다시 받아도 그리기와 기준 선택은 각각 한 걸음씩 되돌린다', async () => {
    const { asset, stageId, stage, ids } = await drawn('기준 선택')
    const here = { ...target(), stageId }
    const plan = (await readMotion(stage)).aiPlan!.cuts
    plan[0].poseText = '높이'
    await savePlannedCuts(here, plan, readPlanRules(options.resourceRoot))
    const edited = await readMotion(stage)
    await (await run(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', frameIds: ids, reason: '' } }, [1, 2, 3, 4, 5, 6])).accept()
    const accepted = await readMotion(stage)
    expect(accepted).not.toEqual(edited)
    await stage.undoEdit()
    expect(await readMotion(stage)).toEqual(edited)
    await stage.redo()
    expect(await readMotion(stage)).toEqual(accepted)
    await new StageStore<PixelDocument>(asset, PARTS).commitVersion('human')
    await keepMotionSource(here)
    const kept = await readMotion(stage)
    await rebaseMotion(here)
    await stage.undoEdit()
    expect(await readMotion(stage)).toEqual(kept)
    await stage.undoEdit()
    expect(await readMotion(stage)).toEqual(accepted)
    await stage.redo()
    expect(await readMotion(stage)).toEqual(kept)
  }, 180_000)

  it('결과 대기 중 디더링 표시만 바뀐 컷과 새 그림이 없는 컷을 구분한다', async () => {
    const { stageId, stage, ids } = await drawn('디더링 보존')
    const redo = await run(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', frameIds: ids, reason: '' } }, [1, 2])
    const doc = (await stage.readDraft()).document
    const layer = pixelLayers(doc)[0]
    const cel = layer.cels[ids[0]]
    const marked = { ...cel, dither: [{ x: 1, y: 1 }] }
    await stage.saveEdit({ author: 'human', reason: '디더링', baseHash: documentHash(doc), changes: [{ type: 'value', path: ['layers', doc.layers.indexOf(layer), 'cels', ids[0]], before: cel as never, after: marked as never }] })
    expect(await redo.accept()).toEqual({ changed: [1], empty: [3, 4, 5, 6] })
    expect(pixelLayers((await stage.readDraft()).document)[0].cels[ids[0]]).toEqual(marked)
  }, 180_000)

})
