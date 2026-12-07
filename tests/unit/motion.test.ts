import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RunStartRequest, RunWorker } from '../../src/shared/runs'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { sendToGame } from '../../src/core/sendToGame'
import { documentHash, StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { addFrame, addTag } from '../../src/core/methods/pixel/frameChanges'
import { latestReference, createMotion, confirmMotion, openMotion, rebaseMotion, saveMotionPlan } from '../../src/core/stages/motions'
import { acceptMotion, completeMotionCli, prepareMotionCli, prepareMotionRun, restoreMotionRun, runHoldMotion, serializeMotionRun } from '../../src/core/stages/motionRuns'
import { DARK, RED, tempDir, tempLibrary } from './helpers'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const cli = (tool: 'codex' | 'claude'): RunWorker => ({ type: 'cli', choice: { tool, model: null, account: null, effort: null } })
const appWorker = { type: 'app', job: 'script', name: '한 장 움직이기' } as const
const noop = (): void => {}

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

describe.skipIf(!pythonPath)('motion stages with Pillow and NumPy', () => {
  it('moves the confirmed source, reviews just the pictures, confirms and sends a separate motion version', async () => {
    const { lib, assetId, temp, stage, target, prepare, base } = await fixture('hold')
    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 1 })
    const prepared = await restoreMotionRun(serializeMotionRun(await prepare({ kind: 'stage' }, appWorker)))
    const { document } = await runHoldMotion(prepared, join(temp, 'hold'), {})
    expect(document.frames.map((frame) => frame.durationMs)).toEqual([120, 80])
    const ids = document.frames.map((frame) => frame.id)
    const shifted = decodePng(await readFile(join(temp, 'hold', 'frame-2.png')))
    expect(pixelAt(shifted, 6, 3)).toBe(DARK)
    expect(pixelAt(shifted, 5, 4)).toBeNull()

    await acceptMotion(prepared, document, 'hold-run')
    const view = await openMotion(target)
    await expect(confirmMotion(target, view.draftHash!)).rejects.toThrow('그림을 검토')
    const check = await prepare({ kind: 'check', question: '자세를 봐 주세요' }, cli('claude'), view.draftHash)
    const imageDir = join(temp, 'blind')
    const spec = await prepareMotionCli(check, imageDir)
    expect(spec?.imagesOnly).toBe(true)
    expect(spec?.images).toHaveLength(3)
    expect((await readdir(imageDir)).every((file) => file.endsWith('.png'))).toBe(true)
    expect(spec?.prompt).not.toContain('한 걸음을')
    await completeMotionCli(check, imageDir, '두 번째 컷이 한 칸 위로 움직입니다.', noop)
    expect((await openMotion(target)).review?.measurements).toEqual([
      { top: 4, bottom: 11, areaPercent: 100 },
      { top: 3, bottom: 10, areaPercent: 100 }
    ])
    expect((await confirmMotion(target, view.draftHash!)).version).toBe(1)

    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 2 })
    const bundle = join(lib.root, 'exports', assetId)
    const manifest = JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8'))
    expect(manifest.version).toBe(2)
    expect(manifest.motions['걷기'].cutIds).toEqual(ids)
    expect(manifest.motions['기준그림'].cutIds).toEqual(['f1'])
    const sheet = decodePng(await readFile(join(bundle, '걷기.png')))
    expect([sheet.width, sheet.height]).toEqual([32, 16])
    await expect(sendToGame(lib, assetId, 1)).rejects.toThrow('이미 게임에 보낸 판')
    expect((await stage.latestVersion())?.version).toBe(1)

    const source = (await base.readDraft()).document
    await base.applyEdit({ author: 'human', reason: '기준 시간', baseHash: documentHash(source), changes: [
      { type: 'value', path: ['frames', 0, 'durationMs'], before: source.frames[0].durationMs, after: 130 }
    ] })
    await base.commitVersion('human')
    expect((await latestReference(base.asset))?.version).toBe(2)
    expect((await openMotion(target)).upstreamChanged).toBe(true)
    await expect(prepare({ kind: 'check', question: '' }, cli('claude'), view.draftHash)).rejects.toThrow('앞이 바뀌었습니다')
    await rebaseMotion(target)
    expect((await prepare({ kind: 'stage' }, appWorker, view.draftHash)).aiDraft?.document.frames.map(({ id }) => id)).toEqual(ids)
  })

  it('fits a generated sheet at one scale and preserves the relative height of lifted cuts', async () => {
    const { temp, prepare, target } = await fixture('draw')
    const dir = join(temp, 'draw')
    const prepared = await prepare({ kind: 'stage' }, cli('claude'))
    const spec = await prepareMotionCli(prepared, dir)
    expect(spec?.command?.at(-1)).toBe('1')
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
