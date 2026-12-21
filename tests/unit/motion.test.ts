import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RunStartRequest, RunWorker } from '../../src/shared/runs'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { assetGameState, sendToGame } from '../../src/core/sendToGame'
import { documentHash, StageStore } from '../../src/core/stage'
import { openStage } from '../../src/core/stages/state'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { addFrame, addTag, moveFrame } from '../../src/core/methods/pixel/frameChanges'
import { latestReference, createMotion, confirmMotion, editorConfirmMotion, keepMotionSource, openMotion, rebaseMotion, saveMotionPlan } from '../../src/core/stages/motions'
import { acceptMotion, completeMotionCli, prepareMotionCli, prepareMotionRun, restoreMotionRun, runHoldMotion, serializeMotionRun } from '../../src/core/stages/motionRuns'
import { DARK, RED, tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const cli = (tool: 'codex' | 'claude'): RunWorker => ({ type: 'cli', choice: { tool, model: null, account: null, effort: null } })
const appWorker = { type: 'app', job: 'script', name: '한 장 움직이기' } as const
const noop = (): void => {}
const review = (summary: string, frame: number | null) => JSON.stringify({
  requested: true, natural: false, summary,
  issues: [{ kind: 'rhythm', part: '몸통', frame, obvious: true, note: summary }]
})

async function fixture(kind: 'hold' | 'draw') {
  const lib = await tempLibrary()
  const temp = await tempDir()
  const image = blankImage(16, 16)
  for (let y = 4; y < 12; y++) for (let x = 5; x < 11; x++) setPixel(image, x, y, DARK)
  const path = join(temp, 'base.png')
  await writeFile(path, encodePng(image))
  const { assetId } = await importPicture(lib, path, { name: '인형', palette: [DARK, RED] })
  const source = { root: lib.root, assetId }
  const asset = await openAsset(lib, assetId)
  const base = new StageStore<PixelDocument>(asset, '04-touch')
  const request = { name: '걷기', description: '한 걸음을 내딛습니다.', frameCount: 2, loop: false }
  await expect(createMotion(source, request)).rejects.toThrow('기준 그림을 먼저 확정')
  await base.commitVersion('human')
  const { stageId } = await createMotion(source, request)
  const target = { ...source, stageId }
  await saveMotionPlan(target, { kind, rows: [
    { pose: '서는 컷', durationMs: 120, x: 0, y: 0 },
    { pose: '한 칸 움직이는 컷', durationMs: 80, x: 1, y: -1 }
  ] })
  const stage = new StageStore<PixelDocument>(asset, stageId)
  const prepare = (task: RunStartRequest['task'], worker: RunWorker, hash: string | null = null) =>
    prepareMotionRun({ target, task, worker, seenDraftHash: hash }, { pythonPath })
  return { lib, assetId, temp, base, stage, target, prepare }
}

// The scripts run real Pillow work: under a full parallel run some tests pass the default 5 seconds (alone, 2–3).
describe.skipIf(!pythonPath)('motion stages with Pillow and NumPy', { timeout: 30_000 }, () => {
  it.each([1, 2] as const)('keeps the valid picture-review answer and requests only missing answer %i', async missing => {
    const { temp, target, prepare } = await fixture('hold')
    const prepared = await prepare({ kind: 'stage' }, appWorker)
    await acceptMotion(prepared, (await runHoldMotion(prepared, join(temp, 'hold'), {})).document, 'hold-run')

    const check = await prepare({ kind: 'check', question: '' }, cli('claude'), (await openMotion(target)).draftHash)
    const folder = join(temp, 'review')
    const initial = await prepareMotionCli(check, folder)
    expect(initial).toMatchObject({ repeatOnce: true })
    expect(initial?.prompt).toContain('1~2의 정수')
    expect(initial?.prompt).toContain('동작 전체에 해당하면 null')
    const good = review('보관한 지적', null)
    const bad = review('잘못된 컷 번호', 0)
    const [first, second] = missing === 1 ? [bad, good] : [good, bad]
    await initial?.saveFirstReview?.(first, noop)
    if (missing === 2) {
      expect(await prepareMotionCli(check, folder)).toMatchObject({ repeatOnce: false, reviewRetry: 2 })
    }
    await expect(completeMotionCli(check, folder, second, noop, first)).rejects.toThrow('읽은 답변은 보관했습니다')
    expect((await openMotion(target)).review).toBeNull()

    const retry = await prepare({ kind: 'check', question: '' }, cli('claude'), (await openMotion(target)).draftHash)
    expect(await prepareMotionCli(retry, folder)).toMatchObject({ repeatOnce: false, reviewRetry: missing })
    await expect(completeMotionCli(retry, folder, review('범위 밖 컷', 3), noop)).rejects.toThrow('읽은 답변은 보관했습니다')
    await completeMotionCli(retry, folder, review('다시 받은 지적', 2), noop)
    const { report, issues } = (await openMotion(target)).review!
    expect(report).toContain('동작 전체 · 몸통 · 보관한 지적')
    expect(report).toContain('2번 컷 · 몸통 · 다시 받은 지적')
    expect(report).not.toContain('보관한 지적 /')
    expect(issues?.map(({ frame }) => frame)).toEqual(missing === 1 ? [2, null] : [null, 2])
  })

  it('moves the confirmed source, reviews just the pictures, confirms and sends a separate motion version', async () => {
    const { lib, assetId, temp, stage, target, prepare, base } = await fixture('hold')
    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 1 })
    // W65: sent standing; the motion has no confirmed 판 yet, so nothing is newer than the bundle.
    expect((await assetGameState(lib, assetId)).exported).toMatchObject({ parts: [{ label: '기준 그림', version: 1 }], newer: [] })
    const prepared = await restoreMotionRun(serializeMotionRun(await prepare({ kind: 'stage' }, appWorker)))
    const { document } = await runHoldMotion(prepared, join(temp, 'hold'), {})
    expect(document.frames.map((frame) => frame.durationMs)).toEqual([120, 80])
    const ids = document.frames.map((frame) => frame.id)
    const shifted = decodePng(await readFile(join(temp, 'hold', 'frame-2.png')))
    expect(pixelAt(shifted, 6, 3)).toBe(DARK)
    expect(pixelAt(shifted, 5, 4)).toBeNull()
    expect(pixelAt(shifted, 6, 7)).toBe(DARK)
    expect(pixelAt(shifted, 5, 11)).toBe(DARK)
    expect(pixelAt(shifted, 11, 11)).toBeNull()

    await acceptMotion(prepared, document, 'hold-run')
    const view = await openMotion(target)
    await expect(confirmMotion(target, view.draftHash!)).rejects.toThrow('그림을 검토')
    const check = await prepare({ kind: 'check', question: '자세를 봐 주세요' }, cli('claude'), view.draftHash)
    const imageDir = join(temp, 'blind')
    const spec = await prepareMotionCli(check, imageDir)
    expect(spec?.imagesOnly).toBe(true)
    expect(spec?.repeatOnce).toBe(true)
    expect(spec?.images).toHaveLength(3)
    expect((await readdir(imageDir)).every((file) => file.endsWith('.png'))).toBe(true)
    expect(spec?.prompt).toContain('한 걸음을')
    expect(spec?.prompt).toContain('1번 120ms, 2번 80ms')
    expect(spec?.prompt).not.toContain('한 칸 움직이는 컷')
    await expect(completeMotionCli(check, imageDir, review('둘째 답', 2), noop)).rejects.toThrow('두 그림 검토')
    await completeMotionCli(check, imageDir, review('둘째 답', 2), noop, review('첫 답', 1))
    const checked = (await openMotion(target)).review
    expect(checked?.report).toContain('자동으로 묶은 같은 지적\n- 1번 컷 · 몸통 · 첫 답 / 2번 컷 · 몸통 · 둘째 답')
    expect(checked?.measurements).toEqual([
      { top: 4, bottom: 11, areaPercent: 100 },
      { top: 3, bottom: 11, areaPercent: 110 }
    ])
    // 2판 2-2: the review said 「자연스러움 아니요」, so confirming takes a written reason.
    await expect(confirmMotion(target, view.draftHash!)).rejects.toThrow('그대로 확정하는 까닭을 적어 주세요')
    // M51: the editor's 「판 확정」 asks for the reason instead of failing with nowhere to write it.
    expect(await editorConfirmMotion(target, view.draftHash!)).toEqual({ reasonFor: '「자연스러움 아니요」' })
    expect((await confirmMotion(target, view.draftHash!, undefined, '시험용 움직임이라 그대로 씁니다')).version).toBe(1)

    expect((await openMotion(target)).versionReview).toBe('검토함')
    expect((await stage.latestVersion())?.review).toBeUndefined()
    expect((await openStage({ ...target, stageId: '04-touch' })).versions[0].exportVersion).toBeNull()
    // W65: the stage screen and the motion screen read what the last bundle carried, and the motion confirmed since.
    expect((await assetGameState(lib, assetId)).exported).toMatchObject({ exportVersion: 1, parts: [{ label: '기준 그림', version: 1 }], newer: ['걷기'] })
    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 2 })
    expect((await assetGameState(lib, assetId)).exported).toMatchObject({ exportVersion: 2, parts: [{ label: '기준 그림', version: 1 }, { label: '걷기', version: 1 }], newer: [] })
    expect((await openStage({ ...target, stageId: '04-touch' })).versions[0].exportVersion).toBe(2)
    const bundle = join(lib.root, 'exports', assetId)
    const manifest = JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8'))
    expect(manifest.version).toBe(2)
    expect(manifest.motions['걷기'].cutIds).toEqual(ids)
    expect(manifest.motions['기준그림'].cutIds).toEqual(['f1'])
    const sheet = decodePng(await readFile(join(bundle, '걷기.png')))
    expect([sheet.width, sheet.height]).toEqual([32, 16])
    await expect(sendToGame(lib, assetId, 1)).rejects.toThrow('이미 게임에 보냈습니다')
    expect((await stage.latestVersion())?.version).toBe(1)

    const source = (await base.readDraft()).document
    await base.applyEdit({ author: 'human', reason: '기준 시간', baseHash: documentHash(source), changes: [
      { type: 'value', path: ['frames', 0, 'durationMs'], before: source.frames[0].durationMs, after: 130 }
    ] })
    await base.commitVersion('human')
    expect((await latestReference(base.asset))?.version).toBe(2)
    expect((await openMotion(target)).upstreamChanged).toBe(true)
    await expect(prepare({ kind: 'check', question: '' }, cli('claude'), view.draftHash)).rejects.toThrow('앞이 바뀌었습니다')
    const keeping = await keepMotionSource(target)
    expect([keeping.sourceVersion, keeping.needsSourceChoice, keeping.draftHash]).toEqual([1, false, view.draftHash])
    await stage.applyEdit({ author: 'human', reason: '동작 시간', baseHash: keeping.draftHash!, changes: [
      { type: 'value', path: ['frames', 0, 'durationMs'], before: 120, after: 150 }
    ] })
    const edited = await openMotion(target)
    expect(edited.review).toBeNull()
    expect(edited.versionReview).toBe('검토함')
    expect(edited.canConfirm).toBe(false)
    const checkOld = await prepare({ kind: 'check', question: '' }, cli('claude'), edited.draftHash)
    await prepareMotionCli(checkOld, imageDir)
    await completeMotionCli(checkOld, imageDir, review('둘째 답', 2), noop, review('첫 답', 1))
    expect((await confirmMotion(target, edited.draftHash!, undefined, '시험용 움직임이라 그대로 씁니다')).version).toBe(2)
    expect((await stage.latestVersion())?.inputs[0].version).toBe(1)
    expect(await sendToGame(lib, assetId, 2)).toEqual({ version: 2, exportVersion: 3, olderSourceMotions: ['걷기'] })

    await rebaseMotion(target)
    const replacement = await prepare({ kind: 'stage' }, appWorker, edited.draftHash)
    if (replacement.aiDraft?.from !== 'document') throw new Error('새 동작 작업본이 필요합니다.')
    expect(replacement.aiDraft.document.frames.map(({ id }) => id)).toEqual(ids)
    const generated = await runHoldMotion(replacement, join(temp, 'rebased'), {})
    await acceptMotion(replacement, generated.document, 'rebase-run')
    const next = (await stage.readDraft()).document
    expect(next.layers.filter((layer) => layer.kind === 'reference').map(({ name, visible }) => [name, visible])).toEqual([
      ['이전 손질본 · 2번 컷', false], ['이전 손질본 · 1번 컷', false]
    ])
  })

  it('fits a generated sheet at one scale and preserves the relative height of lifted cuts', async () => {
    const { temp, prepare, target, stage } = await fixture('draw')
    const dir = join(temp, 'draw')
    const prepared = await prepare({ kind: 'stage' }, cli('claude'))
    const spec = await prepareMotionCli(prepared, dir)
    expect(spec?.command?.at(-1)).toBe('1')
    expect(spec).toMatchObject({ draws: 1, prompt: expect.stringContaining('총 1장까지만') })
    const guide = decodePng(await readFile(join(dir, 'reference-02-guide.png')))
    expect(pixelAt(guide, 20, 16)).toBe('#848484')
    const sheet = blankImage(64, 32)
    for (const [column, top] of [[0, 8], [1, 6]]) {
      for (let y = top; y < top + 16; y++) for (let x = 10; x < 22; x++) setPixel(sheet, x + column * 32, y, RED)
    }
    await mkdir(join(dir, 'out'), { recursive: true })
    await writeFile(join(dir, 'out', 'candidate-1.png'), encodePng(sheet))
    const result = await completeMotionCli(prepared, dir, '완성', noop)
    expect(result?.frames).toHaveLength(2)
    const first = decodePng(await readFile(join(dir, 'frame-1.png')))
    const second = decodePng(await readFile(join(dir, 'frame-2.png')))
    expect([first.width, first.height]).toEqual([16, 16])
    expect(pixelAt(first, 5, 11)).toBe(RED)
    expect(pixelAt(second, 5, 11)).toBeNull()
    expect(pixelAt(second, 5, 3)).toBe(RED)

    await acceptMotion(prepared, result!, 'draw-run')
    const view = await openMotion(target)
    expect(view.producer).toBe('codex')
    await expect(prepare({ kind: 'check', question: '' }, cli('codex'), view.draftHash)).rejects.toThrow('다른 모델')

    const frameId = view.frames[1].id
    const selected = await prepare({ kind: 'redo', redo: { kind: 'cuts', frameIds: [frameId], reason: '두 번째 자세를 고쳐 주세요' } },
      cli('claude'), view.draftHash)
    const selectedDir = join(temp, 'selected')
    const selectedSpec = await prepareMotionCli(selected, selectedDir)
    expect(selectedSpec?.prompt).toContain('투명 가로 시트 PNG')
    expect(JSON.parse(await readFile(join(selectedDir, 'motion.json'), 'utf8')).rows.map(({ number }: { number: number }) => number)).toEqual([2])
    const corrected = blankImage(32, 32)
    for (let y = 7; y < 23; y++) for (let x = 10; x < 22; x++) setPixel(corrected, x, y, DARK)
    await writeFile(join(selectedDir, 'out', 'candidate-1.png'), encodePng(corrected))
    const edited = (await completeMotionCli(selected, selectedDir, '완성', noop))!
    expect(edited.frames).toEqual(result!.frames)
    expect(edited.tags).toEqual(result!.tags)
    const originalLayer = result!.layers[0]
    const editedLayer = edited.layers[0]
    if (originalLayer.kind !== 'pixel' || editedLayer.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다.')
    expect(editedLayer.cels[view.frames[0].id]).toEqual(originalLayer.cels[view.frames[0].id])
    expect(editedLayer.cels[frameId]).not.toEqual(originalLayer.cels[frameId])
    await acceptMotion(selected, edited, 'selected-run')
    expect((await stage.readDraft()).document).toEqual(edited)

    await stage.applyEdit({ author: 'human', reason: '컷 순서', baseHash: documentHash(edited), changes: moveFrame(edited, frameId, 0) })
    const reordered = await openMotion(target)
    const retryTask = { kind: 'redo', redo: { kind: 'restart', reason: '동작의 방향을 바꿉니다' } } as const
    const retry = await prepare(retryTask, cli('claude'), reordered.draftHash)
    if (retry.aiDraft?.from !== 'document') throw new Error('새 동작 작업본이 필요합니다.')
    expect(retry.aiDraft.document.frames.every(({ id }) => !view.frames.some((frame) => frame.id === id))).toBe(true)
    const retryDir = join(temp, 'retry')
    await prepareMotionCli(retry, retryDir)
    await writeFile(join(retryDir, 'out', 'candidate-1.png'), encodePng(sheet))
    await completeMotionCli(retry, retryDir, '완성', noop)
    expect((await openMotion(target)).draftHash).toBe(reordered.draftHash)
    await expect(prepare(retryTask, cli('claude'), reordered.draftHash)).rejects.toThrow('이미 한 번 다시 받았습니다')
  })

  it('uses the tagged base cut of an imported multi-cut reference', async () => {
    const { base, target, prepare, temp } = await fixture('hold')
    const original = (await base.readDraft()).document
    const image = blankImage(16, 16)
    setPixel(image, 6, 9, RED)
    const blob = await base.asset.blobs.put(encodePng(image), 'png')
    const { changes, frameId } = addFrame(original, { cels: { [original.layers[0].id]: { image: blob, x: 0, y: 0 } } })
    await base.applyEdit({ author: 'human', reason: '새 기준 컷', baseHash: documentHash(original), changes })
    const withCut = (await base.readDraft()).document
    await base.applyEdit({
      author: 'human', reason: '기준그림 지정', baseHash: documentHash(withCut),
      changes: addTag(withCut, { name: '기준그림', from: frameId, to: frameId })
    })
    await base.commitVersion('human')
    await rebaseMotion(target)
    const prepared = await prepare({ kind: 'stage' }, appWorker)
    await runHoldMotion(prepared, temp, {})
    const frame = decodePng(await readFile(join(temp, 'frame-1.png')))
    expect(pixelAt(frame, 6, 9)).toBe(RED)
    expect(pixelAt(frame, 5, 4)).toBeNull()
  })

  it('plans a rebased hold motion on the new base picture while the draft still shows the old one (M15c 리뷰 1)', async () => {
    const { base, target, prepare, temp } = await fixture('hold')
    const first = await prepare({ kind: 'stage' }, appWorker)
    await acceptMotion(first, (await runHoldMotion(first, temp, {})).document, 'hold-run')
    // A new 04 whose figure is lower: the plan must be set against it, since the build uses it.
    const original = (await base.readDraft()).document
    const image = blankImage(16, 16)
    for (let y = 6; y < 14; y++) for (let x = 5; x < 11; x++) setPixel(image, x, y, DARK)
    const blob = await base.asset.blobs.put(encodePng(image), 'png')
    const lowered = structuredClone(original)
    const layer = lowered.layers[0]
    if (layer.kind !== 'pixel') throw new Error('no pixel layer')
    layer.cels[lowered.frames[0].id] = { ...layer.cels[lowered.frames[0].id], image: blob }
    await base.replaceDraft(lowered, 'human', { inputs: [], startedFrom: null }, await base.readDraft())
    await base.commitVersion('human')
    await rebaseMotion(target)
    const view = await openMotion(target)
    const picture = (url: string) => decodePng(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'))
    expect([view.sourceVersion, view.selectedSourceVersion]).toEqual([1, 2])
    expect([pixelAt(picture(view.reference), 5, 4), pixelAt(picture(view.reference), 5, 13)]).toEqual([DARK, null])
    expect([pixelAt(picture(view.planReference), 5, 4), pixelAt(picture(view.planReference), 5, 13)]).toEqual([null, DARK])
  })

  it('rejects changes outside selected cuts and preserves hand edits before and during a redo', async () => {
    const { temp, stage, prepare } = await fixture('hold')
    const first = await prepare({ kind: 'stage' }, appWorker)
    const { document } = await runHoldMotion(first, temp, {})
    await acceptMotion(first, document, 'hold-run')
    const [a, b] = document.frames.map(({ id }) => id)
    const redo = (frameIds: string[], doc: PixelDocument) =>
      prepare({ kind: 'redo', redo: { kind: 'cuts', frameIds, reason: '조금 신중하게' } }, cli('codex'), documentHash(doc))
    const selected = await redo([a], document)
    const wrong = structuredClone(document)
    wrong.frames[1].durationMs++
    await expect(acceptMotion(selected, wrong, 'wrong-run')).rejects.toThrow('고른 컷 밖')
    expect((await stage.readDraft()).document).toEqual(document)
    const right = structuredClone(document)
    right.frames[0].durationMs++
    await acceptMotion(selected, right, 'right-run')
    expect((await stage.readDraft()).document).toEqual(right)

    const pending = await redo([a], right)
    const changed = structuredClone(right)
    changed.frames[0].durationMs++
    await stage.applyEdit({ author: 'human', reason: '두 번째 컷 시간', baseHash: documentHash(right), changes: [
      { type: 'value', path: ['frames', 1, 'durationMs'], before: 80, after: 90 }
    ] })
    await expect(acceptMotion(pending, changed, 'late-run')).rejects.toThrow('손질본이 바뀌어')
    await expect(redo([b], (await stage.readDraft()).document)).rejects.toThrow('손수정이 있습니다')
  })
})
