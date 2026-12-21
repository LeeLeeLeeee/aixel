import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { exists, readJson, writeJsonAtomic } from '../../src/core/fsx'
import type { JsonValue } from '../../src/core/json'
import { createLibrary, openLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { findRigLayer } from '../../src/core/methods/pixel/rigChanges'
import { decodePng, encodePng } from '../../src/core/png'
import { documentHash, type StageStore } from '../../src/core/stage'
import {
  celHash, cutStatus, DRAWN_LAYER_ID, drawnAfterDocument, drawnFitWarnings, drawnLayer, fillBaseCuts, fitNotes, posePicture, poseHash, readDrawn, readDrawnResult
} from '../../src/core/stages/drawnCuts'
import { readPick, startPick } from '../../src/core/stages/motionPick'
import { acceptMotion, completeMotionCli, prepareMotionCli, prepareMotionRun, runHoldMotion } from '../../src/core/stages/motionRuns'
import { confirmMotion, createMotion, findMotions, openMotion, readMotion, recordMotionReview, recordRigMotionChecks, settingsPath, switchMotionPicture } from '../../src/core/stages/motions'
import { takeModelVersion } from '../../src/core/stages/modelMotion'
import { exportRigFields } from '../../src/core/exportRig'
import { cutCleanupSource, PREVIEW_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { actLibraryDoc, openLibraryDoc } from '../../src/core/mannequinLibrary'
import { readPinned } from '../../src/core/stages/state'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { drawnCutsToSend, TEMPLATE_BUILD } from '../../src/shared/motions'
import type { RunTask, RunWorker } from '../../src/shared/runs'
import { quarterBiped } from '../fixtures/quarterBiped'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

// W71 (design _lead/w71/design.md 8절 묶음 A): a new motion's cuts are drawn anew by an AI from their pose pictures. The AI
// is faked: the test writes out/candidate-1.png itself (the app's pose sheet as it is, or with a cell cleared).
const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }
const codex: RunWorker = { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } }
const noop = (): void => {}

describe.skipIf(!pythonPath)('W71 새로 그리기 동작', () => {
  let temp: string
  let lib: Library
  let assetId: string
  let walk: MotionDoc
  let runs = 0

  beforeAll(async () => {
    registerBuiltinMethods()
    temp = await mkdtemp(join(tmpdir(), 'aixel-w71a-'))
    lib = await createLibrary(join(temp, 'lib'), 'W71 새로 그리기')
    const made = await quarterBiped(lib, pythonPath!, { ne: false })
    assetId = made.assetId
    const template = templateById('humanoid-walk')!
    walk = templateMotion(template, defaultValues(template), basisOf(made.fit))
    lib = await openLibrary(lib.root)
  }, 600_000)
  afterAll(async () => { if (temp) await rm(temp, { recursive: true, force: true }) })

  const target = () => ({ root: lib.root, assetId })
  const stageOf = async (name: string) => {
    const asset = await openAsset(lib, assetId)
    const { stage } = (await findMotions(asset)).find(({ settings }) => settings.request.name === name)!
    return { asset, stageId: stage.stageId, stage }
  }
  const draftOf = async (stage: StageStore<PixelDocument>) => (await stage.readDraft()).document

  /** 「이 캐릭터에 짓기」's pose build (the app), taken as the press takes it. */
  async function buildPoses(name: string) {
    await startPick(target(), { name, motion: { kind: 'template', doc: walk } }, options)
    const { stageId, stage, asset } = await stageOf(name)
    const prepared = await prepareMotionRun({ target: { ...target(), stageId }, task: { kind: 'stage' }, worker: TEMPLATE_BUILD, seenDraftHash: null }, options)
    const { document } = await runHoldMotion(prepared, join(temp, `build-${name}`), {})
    await acceptMotion(prepared, document, `build-${name}`)
    return { stageId, stage, asset }
  }

  /** One drawing run up to its result; `ai` writes the AI's sheet from the app's pose sheet. */
  async function drawRun(stageId: string, stage: StageStore<PixelDocument>, task: RunTask, ai: (folder: string) => Promise<void> = copyPoseSheet) {
    const runId = `draw-${++runs}`
    const prepared = await prepareMotionRun({ target: { ...target(), stageId }, task, worker: codex, seenDraftHash: documentHash(await draftOf(stage)) }, options)
    const folder = join(temp, runId)
    await mkdir(folder, { recursive: true })
    const cli = await prepareMotionCli(prepared, folder)
    await ai(folder)
    return {
      runId, prepared, folder, cli,
      result: () => completeMotionCli(prepared, folder, '', noop, undefined, runId),
      accept: async () => {
        const document = await completeMotionCli(prepared, folder, '', noop, undefined, runId)
        await acceptMotion(prepared, document!, runId)
      }
    }
  }
  const copyPoseSheet = (folder: string) => copyFile(join(folder, 'reference-02-pose.png'), join(folder, 'out', 'candidate-1.png'))

  it('오래된 오프셋이 들어 있어도 캔버스보다 큰 그림은 컷에 넣지 않는다', async () => {
    const { asset, stageId, stage } = await buildPoses('넘치는 컷')
    const doc = await draftOf(stage)
    const id = doc.frames[0].id
    const run = await drawRun(stageId, stage, { kind: 'stage', drawCuts: { cuts: [id] } })
    const { width, height } = doc
    await writeFile(join(run.folder, 'frame-1.png'), encodePng({ width: width + 1, height, data: new Uint8Array((width + 1) * height * 4) }))
    await writeFile(join(run.folder, 'import.json'), JSON.stringify({ cuts: [{ number: 1, drawn: true, clipped: 1, celAt: [-1, 0] }] }))
    await expect(readDrawnResult(asset, stage, { cuts: [id], sent: {}, reason: null }, run.folder, run.runId))
      .rejects.toThrow('1번 칸이 캔버스 크기와 다릅니다.')
  }, 60_000)

  it('받기 전에 캔버스 밖으로 잘리는 칸 수를 알린다', () => {
    expect(fitNotes({ number: 1, drawn: true, clipped: 24 })).toEqual(['24칸이 캔버스 밖으로 잘립니다'])
  })

  it('그림이 바닥 위에 다 들어가지 않는 컷은 받기 전후에 까닭을 알린다', async () => {
    const { asset, stageId, stage } = await buildPoses('바닥 위에 들어가지 않는 컷')
    const doc = await draftOf(stage)
    const id = doc.frames[2].id
    const run = await drawRun(stageId, stage, { kind: 'stage', drawCuts: { cuts: [id] } })
    const spec = await readJson(join(run.folder, 'motion.json'))
    expect(spec).toMatchObject({ groundY: findRigLayer(doc)!.skeleton!.groundY })
    const png = await readFile(join(run.folder, 'pose-1.png'))
    await writeFile(join(run.folder, 'frame-1.png'), png)
    await writeFile(join(run.folder, 'import.json'), JSON.stringify({ cuts: [{ number: 1, drawn: true, belowFloor: 2 }] }))
    const result = await readDrawnResult(asset, stage, run.prepared.drawn!, run.folder, run.runId)
    const note = '그림이 높아 캔버스 안에 넣으면 맨 아래가 바닥보다 2칸 내려갑니다'
    expect(await drawnFitWarnings(stage, run.runId)).toEqual([`3번 컷 · ${note}`])

    await acceptMotion(run.prepared, result, run.runId)
    const view = await openMotion({ ...target(), stageId })
    expect(view.rigFailures).toContainEqual({ frameId: id, text: `3번: ${note}`, check: 'drawn', rule: 'fit', notice: true })
    const retry = await prepareMotionRun({
      target: { ...target(), stageId }, task: { kind: 'redo', redo: { kind: 'cuts', reason: note, frameIds: [id] } },
      worker: codex, seenDraftHash: view.draftHash
    }, options)
    expect(retry.drawn?.cuts).toEqual([id])
  }, 600_000)

  /** A person paints one cell of a cut's 「그린 컷」 picture. */
  async function paint(stage: StageStore<PixelDocument>, cutId: string) {
    const asset = stage.asset
    const doc = await draftOf(stage)
    const layer = drawnLayer(doc)!
    const cel = layer.cels[cutId]!
    const image = decodePng(await asset.blobs.get(cel.image))
    const at = image.data.findIndex((v, i) => i % 4 === 3 && v > 0) - 3
    image.data[at] = image.data[at] === 0 ? 1 : 0
    const next = structuredClone(doc.layers)
    const drawn = next.find((item) => item.id === DRAWN_LAYER_ID)
    if (drawn?.kind !== 'pixel') throw new Error('no drawn layer')
    drawn.cels[cutId] = { ...cel, image: await asset.blobs.put(encodePng(image), 'png') }
    await stage.saveEdit({ author: 'human', reason: '칠하기', baseHash: documentHash(doc), changes: [{ type: 'value', path: ['layers'], before: doc.layers as unknown as JsonValue, after: next as unknown as JsonValue }] })
  }

  it('자세 그림을 지으면 리그는 숨고 컷은 「아직 안 그림」, 그린 시트를 받으면 컷이 자세 그림과 칸까지 같다', async () => {
    const { stageId, stage, asset } = await buildPoses('걷기')
    expect((await readMotion(stage)).picture).toBe('drawn')
    const posed = await draftOf(stage)
    expect(findRigLayer(posed)!.visible).toBe(false)
    expect(drawnLayer(posed)).toBeTruthy()
    let view = await openMotion({ ...target(), stageId })
    expect(view.picture).toBe('drawn')
    const left = drawnCutsToSend(view.frames, 'left')
    expect(left.cuts.length).toBeGreaterThan(0)
    expect(view.drawnBlocks?.[0]).toContain('아직 안 그린 컷')
    expect(view.canConfirm).toBe(false)
    expect((await readPick(target(), '걷기'))!.steps[0]).toMatchObject({ state: 'stopped', retry: true, text: '자세 그림만 지음' })

    const run = await drawRun(stageId, stage, { kind: 'stage', drawCuts: { cuts: left.cuts } })
    expect(run.cli?.images?.map((path) => path.split('/').at(-1))).toEqual(expect.arrayContaining(['reference-01-base.png', 'reference-02-pose.png', 'reference-03-model.png']))
    expect(run.cli?.prompt).toContain('자세 그림을 베끼지 않습니다')
    expect(run.cli).toMatchObject({ draws: 1, prompt: expect.stringContaining('총 1장까지만') })
    await run.accept()

    const drawn = await draftOf(stage)
    for (const { id } of drawn.frames) {
      const cel = drawnLayer(drawn)!.cels[id]!
      expect(Buffer.from(decodePng(await asset.blobs.get(cel.image)).data).equals(Buffer.from((await posePicture(asset, drawn, id)).data))).toBe(true)
    }
    view = await openMotion({ ...target(), stageId })
    expect(view.frames.every(({ drawn: cut }) => cut && cut.state !== 'missing' && !cut.handEdited && !cut.poseChanged)).toBe(true)
    expect(view.drawnBlocks).toBeUndefined()
    expect((await readPick(target(), '걷기'))!.steps[0]).toMatchObject({ state: 'built' })
    // The previous 「그린 컷」 was empty: no 「이전 그림」 reference yet.
    expect(drawn.layers.some(({ id }) => id.startsWith('previous-cut-'))).toBe(false)
    // The sheet shows the drawn cuts only (the rig is hidden), and the hand and part places still go out with it.
    const cut = drawn.frames[0].id
    const sheetCut = await renderFrame(drawn, { blobs: asset.blobs }, cut, PREVIEW_KINDS)
    expect(Buffer.from(sheetCut.data).equals(Buffer.from(decodePng(await asset.blobs.get(drawnLayer(drawn)!.cels[cut]!.image)).data))).toBe(true)
    const ids = drawn.frames.map(({ id }) => id)
    expect(await exportRigFields(drawn, ids, asset.blobs)).toEqual({})
    // 리뷰 8: the hidden rig sends the same hand grips and part places as the same rig shown would, cut by cut.
    const shown: PixelDocument = { ...drawn, layers: drawn.layers.map((item) => item.kind === 'rig-part' ? { ...item, visible: true } : item) }
    const expected = await exportRigFields(shown, ids, asset.blobs)
    const sent = await exportRigFields(drawn, ids, asset.blobs, null, true)
    expect(sent).toEqual(expected)
    const [{ id }] = sent.partRig!.frames[0].parts
    const named = await exportRigFields(drawn, ids, asset.blobs, null, true, { [id]: '몸 틀 부위 이름' })
    expect(named).toEqual({ ...sent, partRig: { ...sent.partRig, frames: sent.partRig!.frames.map((frame) => ({
      ...frame, parts: frame.parts.map((part) => part.id === id ? { ...part, name: '몸 틀 부위 이름' } : part)
    })) } })
    expect(sent.hand?.frames).toHaveLength(ids.length)
    expect(sent.hand!.frames.every((grip) => grip && grip.at.length === 2)).toBe(true)
    expect(sent.partRig?.frames).toHaveLength(ids.length)
    for (const { parts } of sent.partRig!.frames) {
      expect(parts.length).toBeGreaterThan(0)
      expect(parts.every(({ box }) => box.width > 0 && box.height > 0)).toBe(true)
    }
    // A hand that moves between cuts: the grips follow the rig, not one fixed place.
    expect(new Set(sent.hand!.frames.map((grip) => grip!.at.join(','))).size).toBeGreaterThan(1)
    // Confirmed like any motion once checked and reviewed.
    await recordRigMotionChecks(stage, drawn, (await readMotion(stage)).source, [])
    await recordMotionReview(stage, documentHash(drawn), (await readMotion(stage)).source, 'claude', '그림 검토', [])
    expect((await openMotion({ ...target(), stageId })).canConfirm).toBe(true)
    await confirmMotion({ ...target(), stageId }, documentHash(drawn))
    expect((await stage.latestVersion())!.documentHash).toBe(documentHash(drawn))
  }, 600_000)

  it('W74f: 자세 그림의 검사는 적지 않고, 그린 컷을 받아들이면 바로 검사해 지적과 알림이 나온다. 그린 컷 카드에는 자동 정리 칸 수가 없다', async () => {
    const { stageId, stage } = await buildPoses('검사 걷기')
    // 설계 3-2: the pose pictures are not the result, so their checks are not written.
    expect(await exists(join(stage.dir, 'rig-checks'))).toBe(false)
    const view = await openMotion({ ...target(), stageId })
    expect(view.rigFailures).toBeUndefined()
    const { cuts } = drawnCutsToSend(view.frames, 'left')
    const run = await drawRun(stageId, stage, { kind: 'stage', drawCuts: { cuts } }, async (folder) => {
      const sheet = decodePng(await readFile(join(folder, 'reference-02-pose.png')))
      const spec = await readJson(join(folder, 'motion.json')) as { size: number }
      const cell = sheet.width / spec.size
      // the first cut's top half rubbed out: shorter than its pose picture and overlapping it less
      const rows = Array.from({ length: cell }, (_, y) => y).filter((y) => sheet.data.subarray(y * sheet.width * 4, (y * sheet.width + cell) * 4).some((v, i) => i % 4 === 3 && v > 0))
      const cut = Math.floor((rows[0] + rows.at(-1)!) / 2)
      for (let y = 0; y < cut; y++) sheet.data.fill(0, (y * sheet.width) * 4, (y * sheet.width + cell) * 4)
      await writeFile(join(folder, 'out', 'candidate-1.png'), encodePng(sheet))
    })
    await run.accept()
    const after = await openMotion({ ...target(), stageId })
    const first = cuts[0]
    const drawnIssues = after.rigFailures?.filter(({ check, frameId }) => check === 'drawn' && frameId === first) ?? []
    expect(drawnIssues.some(({ notice }) => !notice)).toBe(true)
    expect(drawnIssues.some(({ notice }) => notice)).toBe(true)
    expect(after.frames.every(({ cleanedCells }) => cleanedCells === undefined)).toBe(true)
  }, 600_000)

  it('둘째와 여섯째 자세 그림이 같아도 여섯 칸을 요청하고 빠진 여섯째 컷만 다시 보낸다', async () => {
    const { asset, stageId, stage } = await buildPoses('빈 칸 걷기')
    const draft = await stage.readDraft()
    const doc = structuredClone(draft.document)
    const rig = findRigLayer(doc)!
    const second = doc.frames[1].id
    const sixth = doc.frames[5].id
    const originalRig = findRigLayer(draft.document)!
    rig.frames[sixth] = rig.frames[second]!.map((part) => ({ ...part, swap: { ...part.swap, '#010203': '#010203' } }))
    const cleanup = rig.cutCleanup?.[second]
    if (cleanup) rig.cutCleanup![sixth] = { ...cleanup, source: cutCleanupSource(rig, sixth) }
    expect(poseHash(doc, sixth)).not.toBe(poseHash(doc, second))
    expect(Buffer.from((await posePicture(asset, doc, sixth)).data).equals((await posePicture(asset, doc, second)).data)).toBe(true)
    await stage.replaceDraft(doc, 'human', draft.origin!, draft)
    const view = await openMotion({ ...target(), stageId })
    const { cuts } = drawnCutsToSend(view.frames, 'left')
    expect(cuts).toEqual(doc.frames.map(({ id }) => id))
    const run = await drawRun(stageId, stage, { kind: 'stage', drawCuts: { cuts } }, async (folder) => {
      const sheet = decodePng(await readFile(join(folder, 'reference-02-pose.png')))
      const spec = await readJson(join(folder, 'motion.json')) as { size: number; cuts: { cutId: string }[] }
      expect(spec.cuts.map(({ cutId }) => cutId)).toEqual(cuts)
      const cell = sheet.width / spec.size
      for (let y = cell; y < 2 * cell; y++) {
        const start = (y * sheet.width + 2 * cell) * 4
        sheet.data.fill(0, start, start + cell * 4)
      }
      await writeFile(join(folder, 'out', 'candidate-1.png'), encodePng(sheet))
    })
    await run.accept()
    const after = await openMotion({ ...target(), stageId })
    const missing = after.frames.flatMap(({ id, drawn }) => drawn?.state === 'missing' ? [id] : [])
    expect(missing).toEqual([sixth])
    expect(after.drawnBlocks).toHaveLength(1)
    expect(after.canConfirm).toBe(false)
    // W74f 리뷰: the cuts taken are checked at once, but nothing is said of a cut not drawn yet, nor between it and another.
    expect(after.rigFailures).toBeDefined()
    const numbers = missing.map((id) => after.frames.findIndex((frame) => frame.id === id) + 1)
    const drawnIssues = after.rigFailures!.filter(({ check }) => check === 'drawn')
    expect(drawnIssues.filter(({ frameId }) => frameId && missing.includes(frameId))).toEqual([])
    expect(drawnIssues.filter(({ text }) => numbers.some((n) => new RegExp(`(^|[^0-9])${n}(번|→)`).test(text)))).toEqual([])
    expect(drawnCutsToSend(after.frames, 'left').cuts).toEqual(missing)
    await expect(prepareMotionRun({ target: { ...target(), stageId }, task: { kind: 'check', question: '팔이 맞는지' }, worker: { ...codex, choice: { ...codex.choice, tool: 'claude' } }, seenDraftHash: after.draftHash }, options))
      .rejects.toThrow('아직 안 그린 컷')
    expect((await readPick(target(), '빈 칸 걷기'))!.steps[0].text).toBe('일부 컷 비어 있음 · 5/6컷 그림')

    const retry = await drawRun(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', reason: '', frameIds: [sixth] } })
    await retry.accept()
    const repeated = await openMotion({ ...target(), stageId })
    expect(celHash(await draftOf(stage), sixth)).toBe(celHash(await draftOf(stage), second))
    expect(repeated.frames[5].drawn?.pose).toBe(repeated.frames[1].drawn?.pose)
    expect(repeated.drawnBlocks).toBeUndefined()
    const withDrawing = await stage.readDraft()
    await recordRigMotionChecks(stage, withDrawing.document, (await readMotion(stage)).source, [])
    await recordMotionReview(stage, documentHash(withDrawing.document), (await readMotion(stage)).source, 'claude', '그림 검토', [])
    expect((await openMotion({ ...target(), stageId })).canConfirm).toBe(true)

    const different = structuredClone(withDrawing.document)
    const differentRig = findRigLayer(different)!
    differentRig.frames[sixth] = originalRig.frames[sixth]
    differentRig.cutCleanup = originalRig.cutCleanup
    await stage.replaceDraft(different, 'human', withDrawing.origin!, withDrawing)
    const differentView = await openMotion({ ...target(), stageId })
    expect(differentView.frames[5].drawn?.pose).not.toBe(differentView.frames[1].drawn?.pose)
    expect(differentView.drawnBlocks).toEqual(['컷 6 그림이 컷 2의 그림과 같습니다'])
    expect(differentView.canConfirm).toBe(false)
  }, 600_000)

  it('손질한 컷은 한 번에 보내는 일에서 빠지고, 확인 없이 고르면 거절, 확인하면 이전 그림을 남기고 되돌리기 한 번에 돌아간다', async () => {
    const { stageId, stage } = await stageOf('걷기')
    const cut = (await draftOf(stage)).frames[0].id
    const recordBefore = await readDrawn(stage)
    await paint(stage, cut)
    const view = await openMotion({ ...target(), stageId })
    expect(view.frames[0].drawn).toMatchObject({ handEdited: true, poseChanged: false })
    expect(drawnCutsToSend(view.frames, 'all')).toMatchObject({ skippedHand: [1] })
    expect(drawnCutsToSend(view.frames, 'all').cuts).not.toContain(cut)
    await expect(prepareMotionRun({ target: { ...target(), stageId }, task: { kind: 'redo', redo: { kind: 'cuts', reason: '팔이 짧음', frameIds: [cut] } }, worker: codex, seenDraftHash: view.draftHash }, options))
      .rejects.toThrow('손질한 컷 1번')

    const painted = celHash(await draftOf(stage), cut)
    const beforeRun = await draftOf(stage)
    const others = beforeRun.frames.slice(1).map(({ id }) => id)
    const othersBefore = others.map((id) => [celHash(beforeRun, id), recordBefore.cuts[id]])
    const run = await drawRun(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', reason: '팔이 짧음', frameIds: [cut], overwriteHand: true } })
    expect(run.cli?.prompt).toContain('고칠 까닭: 팔이 짧음')
    await run.accept()
    const after = await draftOf(stage)
    const reference = after.layers.find(({ id }) => id === `previous-cut-${cut}`)
    expect(reference).toMatchObject({ kind: 'reference', visible: false, frameId: cut })
    expect(cutStatus(after, await readDrawn(stage), cut)).toMatchObject({ state: 'drawn', handEdited: false })
    expect(celHash(after, cut)).not.toBe(painted)
    // Only the chosen cut changed: the other cuts' pictures and records are as they were.
    const recordAfter = await readDrawn(stage)
    expect(others.map((id) => [celHash(after, id), recordAfter.cuts[id]])).toEqual(othersBefore)

    await stage.undo()
    const undone = await draftOf(stage)
    expect(celHash(undone, cut)).toBe(painted)
    expect((await readDrawn(stage)).cuts[cut]).toEqual(recordBefore.cuts[cut])
  }, 600_000)

  it('자세만 고친 컷은 손질한 컷이 아니고, 칠했다 원래대로 돌린 컷도 손질함이 아니다', async () => {
    const { stage } = await stageOf('걷기')
    const doc = await draftOf(stage)
    const cut = doc.frames[1].id
    const rig = findRigLayer(doc)!
    const index = doc.layers.indexOf(rig)
    const moved = { ...rig, frames: { ...rig.frames, [cut]: rig.frames[cut].map((p) => ({ ...p, x: p.x + 1 })) } }
    await stage.saveEdit({ author: 'human', reason: '자세 손잡이', baseHash: documentHash(doc), changes: [{ type: 'value', path: ['layers', index], before: rig as unknown as JsonValue, after: moved as unknown as JsonValue }] })
    const record = await readDrawn(stage)
    expect(cutStatus(await draftOf(stage), record, cut)).toMatchObject({ handEdited: false, poseChanged: true })
    await stage.undo()
    const third = doc.frames[2].id
    await paint(stage, third)
    await stage.undo()
    expect(cutStatus(await draftOf(stage), record, third)).toMatchObject({ handEdited: false, poseChanged: false })
  }, 600_000)

  it('그리는 동안 다른 컷을 칠해도 결과가 들어가고 그 칠은 남는다. 보낸 컷을 칠했으면 거절한다', async () => {
    const { stageId, stage } = await stageOf('걷기')
    const frames = (await draftOf(stage)).frames
    const [sent, other] = [frames[2].id, frames[3].id]
    const run = await drawRun(stageId, stage, { kind: 'stage', drawCuts: { cuts: [sent] } })
    expect(run.cli?.prompt).toContain('reference-04-now.png')
    await paint(stage, other)
    const paintedOther = celHash(await draftOf(stage), other)
    const recordOther = (await readDrawn(stage)).cuts[other]
    await run.accept()
    const after = await draftOf(stage)
    expect(celHash(after, other)).toBe(paintedOther)
    expect((await readDrawn(stage)).cuts[other]).toEqual(recordOther)
    expect((await readDrawn(stage)).cuts[sent]).toMatchObject({ by: 'ai', runId: run.runId })

    const again = await drawRun(stageId, stage, { kind: 'stage', drawCuts: { cuts: [sent] } })
    await paint(stage, sent)
    const result = await again.result()
    await expect(acceptMotion(again.prepared, result!, again.runId)).rejects.toThrow('보낸 뒤 3번 컷을 고쳐')
  }, 600_000)

  it('기준 그림과 칸까지 같은 자세는 기준 그대로 채우고, 각도 0으로 자리만 옮긴 컷은 채우지 않는다', async () => {
    const { stage, asset } = await stageOf('걷기')
    const settings = await readMotion(stage)
    const source = (await readPinned(asset, settings.source)).document
    const sourceRig = findRigLayer(source)!
    const doc = await draftOf(stage)
    const rig = findRigLayer(doc)!
    const [same, shifted] = [doc.frames[0].id, doc.frames[1].id]
    const setup = sourceRig.frames[source.frames[0].id]
    const layers = doc.layers.map((item) => item === rig ? {
      ...rig, frames: { ...rig.frames, [same]: setup, [shifted]: setup.map((p) => ({ ...p, x: p.x + 1 })) }
    } : item.id === DRAWN_LAYER_ID && item.kind === 'pixel' ? { ...item, cels: {} } : item)
    const { entries, document } = await fillBaseCuts(asset, source, { ...doc, layers })
    expect(entries[same]).toMatchObject({ by: 'base', pose: poseHash(document, same) })
    expect(entries[shifted]).toBeUndefined()
  }, 600_000)

  it('새 판 받기에서 지워진 컷의 그린 그림과 기록이 지워지고, 손질한 컷이면 먼저 묻고 남기면 숨긴 참고 그림으로 둔다', async () => {
    const { stageId, stage } = await buildPoses('판 걷기')
    const view = await openMotion({ ...target(), stageId })
    await (await drawRun(stageId, stage, { kind: 'stage', drawCuts: { cuts: drawnCutsToSend(view.frames, 'left').cuts } })).accept()
    const settings = await readMotion(stage)
    const motionId = settings.model!.motionId
    const opened = await openLibraryDoc(lib, 'motion', motionId)
    const doc = opened.document as MotionDoc
    const removed = doc.cuts.at(-1)!.id
    const { [removed]: _key, ...keys } = doc.keys
    const edited: MotionDoc = { ...doc, cuts: doc.cuts.slice(0, -1), keys }
    const saved = await actLibraryDoc(lib, 'motion', motionId, { type: 'edit', hash: opened.hash, reason: '마지막 컷 빼기', document: edited })
    await actLibraryDoc(lib, 'motion', motionId, { type: 'confirm', hash: saved.hash })
    lib = await openLibrary(lib.root)
    // 리뷰 3: the removed cut was painted, so the new 판 asks first and changes nothing yet.
    await paint(stage, removed)
    const paintedCel = drawnLayer(await draftOf(stage))!.cels[removed]!
    const paintedRecord = (await readDrawn(stage)).cuts[removed]
    const asked = await takeModelVersion({ ...target(), stageId }, [], options)
    expect(asked.conflicts).toEqual([{ cutId: removed, number: doc.cuts.length, removed: true }])
    expect((await openMotion({ ...target(), stageId })).model?.conflicts).toEqual(asked.conflicts)
    expect((await draftOf(stage)).frames.map(({ id }) => id)).toContain(removed)
    const result = await takeModelVersion({ ...target(), stageId }, [{ cutId: removed, keep: true }], options)
    expect(result.conflicts).toEqual([])
    const after = await draftOf(stage)
    expect(after.frames.map(({ id }) => id)).not.toContain(removed)
    expect(Object.keys(drawnLayer(after)!.cels)).not.toContain(removed)
    expect(after.layers.some((item) => item.kind === 'reference' && item.frameId === removed)).toBe(false)
    // Kept: its picture as a hidden 「지운 컷 그림」 reference, its record as it was.
    expect(after.layers.find(({ id }) => id === `removed-cut-${removed}`)).toMatchObject({ kind: 'reference', visible: false, image: paintedCel.image, name: `지운 컷 그림 · ${doc.cuts.length}번 컷` })
    expect((await readDrawn(stage)).cuts[removed]).toEqual(paintedRecord)
    expect(findRigLayer(after)!.visible).toBe(false)
    const reopened = await openMotion({ ...target(), stageId })
    expect(reopened.frames.every(({ drawn }) => drawn && drawn.state !== 'missing')).toBe(true)
  }, 600_000)

  it('직접 정하기로 만든 새 리그 동작도 새로 그리기 동작이다', async () => {
    const view = await createMotion(target(), { name: '손 흔들기', description: '오른손을 들어 흔든다', frameCount: 3, loop: true })
    const { stage } = await stageOf('손 흔들기')
    expect(view.picture).toBe('drawn')
    expect((await readMotion(stage)).picture).toBe('drawn')
    expect(await exists(join(stage.dir, 'drawn.json'))).toBe(true)
  }, 600_000)

  it('리그 레이어를 다시 켜도 미리보기와 그림 검토 그림에는 돌려 붙인 그림이 안 나온다', async () => {
    const { stageId, stage } = await stageOf('걷기')
    const before = await openMotion({ ...target(), stageId })
    const doc = await draftOf(stage)
    const rig = findRigLayer(doc)!
    const index = doc.layers.indexOf(rig)
    await stage.saveEdit({ author: 'human', reason: '리그 켜기', baseHash: documentHash(doc), changes: [{ type: 'value', path: ['layers', index, 'visible'], before: false, after: true }] })
    const shown = await openMotion({ ...target(), stageId })
    expect(shown.frames.map(({ preview }) => preview)).toEqual(before.frames.map(({ preview }) => preview))
    expect(shown.drawnBlocks?.some((text) => text.includes('자세 그림'))).toBe(true)
    const check = await prepareMotionRun({ target: { ...target(), stageId }, task: { kind: 'check', question: '확인' }, worker: { ...codex, choice: { ...codex.choice, tool: 'claude' } }, seenDraftHash: shown.draftHash }, options)
    const folder = join(temp, 'check-rig-on')
    await mkdir(folder, { recursive: true })
    await prepareMotionCli(check, folder)
    const reviewed = decodePng(await readFile(join(folder, 'frame-0001.png')))
    const drawnOnly = await renderFrame(await draftOf(stage), { blobs: stage.asset.blobs }, doc.frames[0].id, ['pixel', 'fx'])
    expect(Buffer.from(reviewed.data).equals(Buffer.from(drawnOnly.data))).toBe(true)
    await stage.undo()
  }, 600_000)

  it('옛 요청 시트에 빠진 컷을 나중에 손질해도 받은 컷은 적용하고 손질한 컷은 남긴다', async () => {
    const { stageId, stage, asset } = await stageOf('걷기')
    const frames = (await draftOf(stage)).frames
    const [other, painted, meanwhile] = [frames[4].id, frames[5].id, frames[1].id]
    const paintedRecord = (await readDrawn(stage)).cuts[painted]
    const run = await drawRun(stageId, stage, { kind: 'redo', redo: { kind: 'cuts', reason: '다리 다시', frameIds: [painted, other], overwriteHand: true } }, async (folder) => {
      const sheet = decodePng(await readFile(join(folder, 'reference-02-pose.png')))
      const specPath = join(folder, 'motion.json')
      const spec = await readJson(specPath) as { size: number; cuts: { cutId: string }[] }
      expect(spec.cuts.map(({ cutId }) => cutId)).toEqual([other, painted])
      await writeJsonAtomic(specPath, { ...spec, cuts: spec.cuts.slice(0, 1) })
      const cell = sheet.width / spec.size
      for (let y = 0; y < cell; y++) {
        const start = (y * sheet.width + cell) * 4
        sheet.data.fill(0, start, start + cell * 4)
      }
      await writeFile(join(folder, 'out', 'candidate-1.png'), encodePng(sheet))
    })
    const result = (await run.result())!
    await paint(stage, painted)
    const paintedCel = celHash(await draftOf(stage), painted)
    await paint(stage, meanwhile)
    const after = await drawnAfterDocument(asset, stageId, run.runId, result)
    expect(celHash(after, painted)).toBe(paintedCel)
    expect(celHash(after, meanwhile)).toBe(celHash(await draftOf(stage), meanwhile))
    expect(celHash(after, other)).toBe(celHash(result, other))
    await acceptMotion(run.prepared, result, run.runId)
    const record = await readDrawn(stage)
    const accepted = await draftOf(stage)
    expect(record.cuts[painted]).toEqual(paintedRecord)
    expect(celHash(accepted, painted)).toBe(paintedCel)
    expect(cutStatus(accepted, record, painted).handEdited).toBe(true)
    expect(accepted.layers.some(({ id }) => id === `previous-cut-${painted}`)).toBe(false)
    expect(record.cuts[other]).toMatchObject({ by: 'ai', runId: run.runId })
  }, 600_000)

  it('옛 동작은 「새로 그리기로 바꾸기」로 바뀌고 되돌리기 한 번에 돌아간다', async () => {
    await startPick(target(), { name: '옛 걷기', motion: { kind: 'template', doc: walk } }, options)
    const { stageId, stage } = await stageOf('옛 걷기')
    const { picture: _drawn, ...old } = await readMotion(stage)
    await writeJsonAtomic(settingsPath(stage), old)
    await rm(join(stage.dir, 'drawn.json'))
    const prepared = await prepareMotionRun({ target: { ...target(), stageId }, task: { kind: 'stage' }, worker: TEMPLATE_BUILD, seenDraftHash: null }, options)
    const { document } = await runHoldMotion(prepared, join(temp, 'build-old'), {})
    await acceptMotion(prepared, document, 'build-old')
    let view = await openMotion({ ...target(), stageId })
    expect(view.picture).toBe('parts')
    expect(view.switchBlocked).toBeUndefined()
    expect(findRigLayer(await draftOf(stage))!.visible).toBe(true)

    view = await switchMotionPicture({ ...target(), stageId }, view.draftHash)
    expect(view.picture).toBe('drawn')
    expect(findRigLayer(await draftOf(stage))!.visible).toBe(false)
    expect(await exists(join(stage.dir, 'drawn.json'))).toBe(true)
    expect(view.frames.every(({ drawn }) => drawn)).toBe(true)

    await stage.undo()
    expect((await readMotion(stage)).picture).toBeUndefined()
    expect(findRigLayer(await draftOf(stage))!.visible).toBe(true)
    expect((await openMotion({ ...target(), stageId })).picture).toBe('parts')
  }, 600_000)
})
