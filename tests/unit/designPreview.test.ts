import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { libraryPaths } from '../../src/core/library'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { appendDesignCandidates, createCharacter, pickCandidate } from '../../src/core/stages'
import { readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import { readCharacterTasks, restoreVersionAsDraft } from '../../src/core/stages/characterTasks'
import { confirmDesignTask, previewDesign } from '../../src/core/stages/designPreview'
import { actDesignRedraw, confirmedDrawnHeight, readDesignRedraw, runDesignPixelization } from '../../src/core/stages/designRedraw'
import { createKindAsset } from '../../src/core/stages/kinds'
import { prepareStageRun, probePixelGrid, runPixelStage } from '../../src/core/stages/runs'
import { StageStore, documentHash } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { actPixelTask, confirmPixelTask } from '../../src/core/stages/taskCleanup'
import { confirmStage, unpickCandidate } from '../../src/core/stages/state'
import { PIXEL_CHARACTER_BASE } from '../../src/shared/stages'
import { tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const [DESIGN, PIXEL, , TOUCH] = PIXEL_CHARACTER_BASE
const options = { pythonPath: process.env.AIXEL_TEST_PYTHON! }

async function fixture() {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '정령', request: '작은 정령', gameId: null })
  const target = { root: lib.root, assetId: asset.meta.assetId }
  const design = { ...target, stageId: DESIGN }
  const art = blankImage(64, 80)
  for (let y = 12; y < 72; y++) {
    for (let x = 18; x < 46; x++) setPixel(art, x, y, x < 25 ? '#321645' : '#a6614c')
  }
  const [candidate] = await appendDesignCandidates(design, [{ bytes: encodePng(art) }])
  return { asset, target, design, candidate, pixel: { ...target, stageId: PIXEL }, task: { ...target, taskId: 'design' as const } }
}

async function files(dir: string) {
  const names = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
  return Promise.all(names.map(async (entry) => {
    const path = join(entry.parentPath, entry.name)
    return [path, (await stat(path)).mtimeMs, await readFile(path, 'utf8')]
  }))
}

describe('고른 시안 픽셀 변환', () => {
  it('아이템 크기는 게임 프로필을 다시 쓰거나 지워도 에셋에 저장된 게임 칸을 쓴다', async () => {
    const lib = await tempLibrary()
    const profileFile = join(libraryPaths.profiles(lib.root), 'side.json')
    const profile = {
      schemaVersion: 1, gameId: 'side', version: 1, view: 'side', referenceHeight: 48,
      name: '옆모습 게임', tileSize: { width: 24, height: 32 }, palette: null, style: null, characters: [], items: []
    }
    await writeFile(profileFile, JSON.stringify(profile))
    const { asset } = await createKindAsset({
      root: lib.root, name: '칼', request: '작은 칼', gameId: profile.gameId,
      settings: { kind: 'item', item: { size: 32, held: false, madeFor: null } }
    })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: DESIGN }
    const expected = { name: profile.name, tileSize: profile.tileSize }
    await writeFile(profileFile, JSON.stringify({ ...profile, version: 2, name: '새 이름', tileSize: { width: 32, height: 32 } }))
    expect((await readDesignRedraw(target)).pixelSizeGame).toEqual(expected)
    await rm(profileFile)
    expect((await readDesignRedraw(target)).pixelSizeGame).toEqual(expected)
  })

  it('확정 전 격자와 미리보기를 계산하고 같은 결과를 픽셀 작업본으로 넘긴다', async () => {
    const { asset, target, design, candidate, pixel, task } = await fixture()
    await pickCandidate(design, candidate.id)
    const before = await files(asset.dir)
    const request = { candidateId: candidate.id }
    await expect(probePixelGrid(pixel, request, options)).resolves.toMatchObject({ source: { width: 64, height: 80 } })
    const result = await previewDesign(design, request, options)
    expect(result).toMatchObject({ sourceSize: { width: 64, height: 80 }, usedColors: 1 })
    expect(await files(asset.dir)).toEqual(before)
    const confirmHash = (await readCharacterTasks(target)).tasks[0].confirmHash!
    await confirmDesignTask(task, { previewKey: result.previewKey, confirmHash }, options, () => {})
    const view = await readCharacterTasks(target)
    expect(view.stages[0].versions).toHaveLength(1)
    expect(view.stages[1].versions).toHaveLength(0)
    expect(view.stages[1].draft?.documentHash).toBe(result.checks?.documentHash)
    const cells = (url: string) => decodePng(Buffer.from(url.split(',')[1], 'base64')).data
    expect(cells(view.stages[1].draft!.preview!)).toEqual(cells(result.preview))
    const legacy = await prepareStageRun({
      target: pixel, task: { kind: 'stage' }, worker: { type: 'app', job: 'script', name: '픽셀' },
      seenDraftHash: view.stages[1].draft?.documentHash ?? null
    }, options)
    const rerun = await runPixelStage(legacy, await tempDir())
    expect(rerun.checks).toEqual(result.checks?.checks)
    expect(rerun.document.palette).toHaveLength(result.paletteSize)
  })

  it('리뷰 1: 확정한 판은 확정할 때 쓴 그림 칸 크기를 기억한다', async () => {
    const { target, design, candidate, task } = await fixture()
    await pickCandidate(design, candidate.id)
    const logicalSize = { width: 32, height: 40 }
    const result = await previewDesign(design, { candidateId: candidate.id, logicalSize }, options)
    const confirmHash = (await readCharacterTasks(target)).tasks[0].confirmHash!
    await confirmDesignTask(task, { previewKey: result.previewKey, confirmHash }, options, () => {})
    const view = await readCharacterTasks(target)
    expect(view.stages[0].design?.confirmed).toEqual([{ version: 1, candidateId: candidate.id, logicalSize }])
  })

  it('선택 취소나 변환 설정 변경 뒤에 이전 결과를 거부하고 인계를 재개한다', async () => {
    const { asset, target, design, candidate, task } = await fixture()
    await pickCandidate(design, candidate.id)
    const old = await previewDesign(design, { candidateId: candidate.id }, options)
    const confirmHash = (await readCharacterTasks(target)).tasks[0].confirmHash!
    await unpickCandidate(design, candidate.id)
    await expect(confirmDesignTask(task, { previewKey: old.previewKey, confirmHash }, options, () => {})).rejects.toThrow('시안')
    await pickCandidate(design, candidate.id)
    const again = (await readCharacterTasks(target)).tasks[0].confirmHash!
    const spec = await readCharacterSpec(asset)
    await writeCharacterSpec(asset, { ...spec, defaults: { ...spec.defaults, characterHeight: 38 } })
    await expect(confirmDesignTask(task, { previewKey: old.previewKey, confirmHash: again }, options, () => {})).rejects.toThrow('설정')
    const result = await previewDesign(design, { candidateId: candidate.id }, options)
    expect(result.previewKey).not.toBe(old.previewKey)
    let attempts = 0
    await expect(confirmDesignTask(task, { previewKey: result.previewKey, confirmHash: again }, options, () => {
      if (++attempts > 1) throw new Error('기록 중단')
    })).resolves.toMatchObject({ handedOff: false, message: expect.stringContaining('인계') })
    const stopped = await readCharacterTasks(target)
    expect(stopped.tasks[0].confirmHash).toBe(again)
    await confirmDesignTask(task, { confirmHash: again }, options, () => {})
    const resumed = await readCharacterTasks(target)
    expect(resumed.stages[0].versions).toHaveLength(1)
    expect(resumed.stages[1].draft?.documentHash).toBe(result.checks?.documentHash)
  })
  it('복원한 손질 입력을 유지하고 새 디자인을 선택한 뒤부터 새 원본을 쓴다', async () => {
    const { asset, target, design, candidate, task } = await fixture()
    const pixelTask = { ...target, taskId: 'pixel' as const }
    const act = (action: Parameters<typeof actPixelTask>[1]) => actPixelTask(pixelTask, action, options)
    const read = () => readCharacterTasks(target)
    const confirmDesign = async (id: string) => {
      await pickCandidate(design, id)
      const { previewKey } = await previewDesign(design, { candidateId: id }, options)
      await confirmDesignTask(task, { previewKey, confirmHash: (await read()).tasks[0].confirmHash! }, options, () => {})
    }
    await confirmDesign(candidate.id)
    await act({ kind: 'prepare' })
    await act({ kind: 'edit', finalHash: (await read()).pixel!.finalHash })
    await confirmPixelTask(pixelTask, { confirmHash: (await read()).tasks[1].confirmHash! })
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    const pixel = new StageStore<PixelDocument>(asset, PIXEL)
    await restoreVersionAsDraft(pixelTask, { version: 1, draftHash: (await read()).tasks[1].draftHash })
    await act({ kind: 'prepare' })
    const hand = await touch.readDraft()
    const source = await pixel.readDraft()
    async function nextDesign(height: number, color: string) {
      const spec = await readCharacterSpec(asset)
      await writeCharacterSpec(asset, { ...spec, defaults: { ...spec.defaults, characterHeight: height,
        canvas: { ...spec.defaults.canvas, width: spec.defaults.canvas.width + 8 } } })
      const art = blankImage(64, 80)
      for (let y = 12; y < 72; y++) for (let x = 18; x < 46; x++) setPixel(art, x, y, color)
      const [next] = await appendDesignCandidates(design, [{ bytes: encodePng(art) }])
      await confirmDesign(next.id)
    }
    await nextDesign(38, '#b68258')
    const first = await read()
    expect(first.pixelUpstream?.keepBlockedWhy).toContain('캔버스')
    expect(first.tasks[1].confirmHash).toBeNull()
    expect(await touch.readDraft()).toEqual(hand)
    expect(await pixel.readDraft()).toEqual(source)
    await act({ kind: 'upstream', choice: 'previous', sourceHash: first.pixelUpstream!.sourceHash })
    const previous = await read()
    expect(previous.pixelUpstream).toBeNull()
    expect(previous.tasks[1].versions[0].stale).toBe(true)
    expect(previous.pixel?.finalHash).toBe(documentHash(hand.document))
    await nextDesign(40, '#387546')
    const next = (await read()).pixelUpstream!
    expect(next.sourceHash).not.toBe(first.pixelUpstream!.sourceHash)
    await expect(act({ kind: 'upstream', choice: 'keep', sourceHash: next.sourceHash })).rejects.toThrow('캔버스')
    await act({ kind: 'upstream', choice: 'fresh', sourceHash: next.sourceHash })
    await act({ kind: 'prepare' })
    const ready = await read()
    expect(ready.pixelUpstream).toBeNull()
    expect(ready.pixel!.finalHash).not.toBe(documentHash(hand.document))
    await confirmPixelTask(pixelTask, { confirmHash: ready.tasks[1].confirmHash! })
    const versions = (await read()).tasks[1].versions
    expect(versions).toHaveLength(2)
    expect(versions.find(({ representative }) => representative.version === 2)?.inputs)
      .toContainEqual(expect.objectContaining({ stageId: DESIGN, version: 3 }))
  }, 30_000)

  // fix5 (W2-01): 녹 병정처럼 디자인 판만 확정되고 픽셀 원본이 없으면, 같은 시안은 다시 확정할 수 없어 막다른 길이었다.
  it('확정한 디자인 판만 있고 픽셀 원본이 없으면 그 판으로 픽셀 원본을 만든다', async () => {
    const { target, design, candidate } = await fixture()
    const pixelTask = { ...target, taskId: 'pixel' as const }
    await pickCandidate(design, candidate.id)
    const draft = (await readCharacterTasks(target)).stages[0].draft!
    await confirmStage(design, draft.documentHash)
    const stuck = await readCharacterTasks(target)
    expect(stuck.stages[1].draft).toBeNull()
    expect(stuck.tasks[1]).toMatchObject({ fromDesign: 1, lockedWhy: expect.stringContaining('디자인 1판') })
    await actPixelTask(pixelTask, { kind: 'fromDesign' }, options)
    const made = await readCharacterTasks(target)
    expect(made.stages[0].versions).toHaveLength(1)
    expect(made.stages[1].draft?.documentHash).toBe((await previewDesign(design, { candidateId: candidate.id }, options)).checks?.documentHash)
    expect(made.tasks[1]).toMatchObject({ fromDesign: null, lockedWhy: null })
    await actPixelTask(pixelTask, { kind: 'prepare' }, options)
    expect((await readCharacterTasks(target)).pixel).not.toBeNull()
  }, 30_000)

  // fix5 리뷰 3: 디자인 확정의 인계가 실패해 남은 기록은, 새 단추로 같은 인계를 마치면 지운다.
  it('새 단추로 인계를 마치면 디자인 확정의 남은 인계 기록을 지운다', async () => {
    const { target, design, candidate, task } = await fixture()
    await pickCandidate(design, candidate.id)
    const { previewKey } = await previewDesign(design, { candidateId: candidate.id }, options)
    const confirmHash = (await readCharacterTasks(target)).tasks[0].confirmHash!
    let attempts = 0
    await expect(confirmDesignTask(task, { previewKey, confirmHash }, options, () => {
      if (++attempts > 1) throw new Error('기록 중단')
    })).resolves.toMatchObject({ handedOff: false, message: expect.stringContaining('인계') })
    const stopped = await readCharacterTasks(target)
    expect(stopped.tasks[0].confirmHash).toBe(confirmHash)
    expect(stopped.tasks[1].fromDesign).toBe(1)
    await actPixelTask({ ...target, taskId: 'pixel' }, { kind: 'fromDesign' }, options)
    const made = await readCharacterTasks(target)
    expect(made.stages[1].draft).not.toBeNull()
    expect(made.tasks[0].confirmHash).toBeNull()
  }, 30_000)

  // W79 리뷰 1·2·9: 다시 그린 안과 디자인 판.
  async function takeRedraw(asset: Awaited<ReturnType<typeof fixture>>['asset'], design: Awaited<ReturnType<typeof fixture>>['design'], candidateId: string, runId: string) {
    const fitted = blankImage(24, 40)
    for (let y = 4; y < 36; y++) for (let x = 6; x < 18; x++) setPixel(fitted, x, y, y < 10 ? '#a6614c' : '#321645')
    const ref = { hash: (await asset.blobs.put(encodePng(fitted), 'png')).hash, ext: 'png' as const, name: '다시 그린 안', width: 24, height: 40 }
    await actDesignRedraw(design, { kind: 'start', candidateId, runId })
    await actDesignRedraw(design, { kind: 'finish', candidateId, runId, result: { state: 'ready', original: ref, fitted: ref } })
    await actDesignRedraw(design, { kind: 'decide', candidateId, runId, take: true })
    return ref.hash
  }
  const pixelHash = async (asset: Awaited<ReturnType<typeof fixture>>['asset']) => {
    const layer = (await new StageStore<PixelDocument>(asset, PIXEL).readDraft()).document.layers[0]
    return layer.kind === 'pixel' ? layer.cels.f1?.image.hash : null
  }

  it('리뷰 1: 확정한 시안에서 받은 다시 그린 안으로 다시 확정하면 새 디자인 판이 되고 그 그림이 픽셀 작업본이 된다', async () => {
    const { asset, target, design, candidate, task } = await fixture()
    await pickCandidate(design, candidate.id)
    const { previewKey } = await previewDesign(design, { candidateId: candidate.id }, options)
    await confirmDesignTask(task, { previewKey, confirmHash: (await readCharacterTasks(target)).tasks[0].confirmHash! }, options, () => {})
    const hash = await takeRedraw(asset, design, candidate.id, 'run-a')
    const confirmed = await readCharacterTasks(target)
    expect(confirmed.tasks[0].confirmHash).toBeNull()
    const draftHash = confirmed.tasks[0].draftHash!
    await confirmDesignTask(task, { confirmHash: draftHash, redrawRunId: 'run-a' }, options, () => {})
    const after = await readCharacterTasks(target)
    expect(after.stages[0].versions.map(({ version }) => version)).toEqual([1, 2])
    expect(await pixelHash(asset)).toBe(hash)
    expect((await readDesignRedraw(design)).confirmed).toMatchObject({ 2: { candidateId: candidate.id, runId: 'run-a' } })
    // The same 쓸 그림 again makes no 판; back to the 게임 크기 미리보기 makes one.
    await confirmDesignTask(task, { confirmHash: draftHash, redrawRunId: 'run-a' }, options, () => {})
    expect((await readCharacterTasks(target)).stages[0].versions).toHaveLength(2)
    await confirmDesignTask(task, { confirmHash: draftHash, previewKey }, options, () => {})
    expect((await readCharacterTasks(target)).stages[0].versions).toHaveLength(3)
    expect(Object.keys((await readDesignRedraw(design)).confirmed)).toEqual(['2'])
  }, 30_000)

  it('리뷰 2: 다시 그린 안으로 확정한 판의 인계가 실패하면 픽셀 원본 만들기가 그 그림을 넘긴다', async () => {
    const { asset, target, design, candidate, task } = await fixture()
    await pickCandidate(design, candidate.id)
    const hash = await takeRedraw(asset, design, candidate.id, 'run-b')
    let attempts = 0
    await expect(confirmDesignTask(task, { confirmHash: (await readCharacterTasks(target)).tasks[0].confirmHash!, redrawRunId: 'run-b' }, options, () => {
      if (++attempts > 1) throw new Error('기록 중단')
    })).resolves.toMatchObject({ handedOff: false, message: expect.stringContaining('인계') })
    // A newer 다시 그린 안 taken since does not change what version 1 hands over.
    await takeRedraw(asset, design, candidate.id, 'run-c')
    expect((await readCharacterTasks(target)).tasks[1].fromDesign).toBe(1)
    await actPixelTask({ ...target, taskId: 'pixel' }, { kind: 'fromDesign' }, options)
    expect(await pixelHash(asset)).toBe(hash)
    expect((await readCharacterTasks(target)).tasks[0].confirmHash).toBeNull()
  }, 30_000)

  it.each([[62, 48], [60, 48], [62, 54]])('마지막 줄이 %s, 높이가 %s인 픽셀화 결과를 확인하고 인계가 끝날 때까지 유지한다', async (lastRow, tall) => {
    const { asset, target, candidate, design, task } = await fixture()
    await pickCandidate(design, candidate.id)
    const art = blankImage(64, 64)
    for (let y = lastRow - tall + 1; y <= lastRow; y++) {
      for (let x = 20; x < 40; x++) setPixel(art, x, y, '#321645')
    }
    const ext = 'png' as const
    const result = { hash: (await asset.blobs.put(encodePng(art), ext)).hash, ext, width: 64, height: 64, name: '픽셀화 결과' }
    const source = { hash: candidate.blob, ext, width: 64, height: 80, name: '시안' }
    const targetSize = { width: 64, height: 64, characterHeight: 48 }
    const runId = 'pixelize'
    const input = { ...design, candidateId: candidate.id, runId, source: 'design' as const, features: [] }
    await runDesignPixelization(asset, input, source, targetSize, new AbortController().signal, async () => ({
      draft: result, result, palette: ['#321645'],
      // W160: a weapon above the head makes the picture taller than the key.
      ...(tall > 48 && { picture: source, pictureFit: { source: { x: 0, y: 0, width: 64, height: 80 }, result: { x: 20, y: lastRow - tall + 1, width: 20, height: tall } } })
    }))
    const confirmHash = (await readCharacterTasks(target)).tasks[0].confirmHash!
    const request = { confirmHash, redrawRunId: runId, pixelization: { source: input.source, targetSize } }
    const confirm = (input = request, guard = () => {}) => confirmDesignTask(task, input, options, guard)
    const pixelization = async () => (await readDesignRedraw(design)).candidates[candidate.id].pixelization
    if (lastRow === 60) {
      await expect(confirm()).rejects.toThrow(/밑.*한 줄/)
      expect((await readCharacterTasks(target)).stages[0].versions).toHaveLength(0)
      expect((await pixelization()).received).toBeNull()
      return
    }
    await expect(confirm({ ...request, confirmHash: 'stale' })).rejects.toThrow('시안 선택')
    await expect(confirm({ ...request, pixelization: { ...request.pixelization, targetSize: { ...targetSize, width: 48 } } }))
      .rejects.toThrow('목표 크기')
    await expect(confirmDesignTask(task, { ...request, pixelization: { source: 'improved', targetSize } }, options, () => {}))
      .rejects.toThrow('원본이 바뀌었습니다')
    await expect(confirm(request, () => { throw new Error('시안 실행 중') })).rejects.toThrow('시안 실행 중')
    expect((await readCharacterTasks(target)).stages[0].versions).toHaveLength(0)
    expect((await pixelization()).last?.state).toBe('ready')
    let attempts = 0
    await expect(confirm(request, () => {
      if (++attempts > 1) throw new Error('기록 중단')
    })).resolves.toMatchObject({ handedOff: false })
    expect((await pixelization()).last?.state).toBe('ready')
    expect((await pixelization()).received).toBeNull()
    await expect(confirmDesignTask(task, { confirmHash }, options, () => {})).resolves.toEqual({ handedOff: true })
    expect((await pixelization())).toMatchObject({ last: null, received: { runId, resultHash: result.hash } })
    expect((await readCharacterTasks(target)).stages[0].versions).toHaveLength(1)
    expect(await pixelHash(asset)).toBe(result.hash)
    expect(await confirmedDrawnHeight(asset)).toBe(tall > 48 ? tall : undefined)
  })

  it('리뷰 9: 미리보기는 변환이 지운 잡점을 뺀 본체 상자와 놓은 자리를 알려 준다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '잡점', request: '작은 잡점', gameId: null })
    const art = blankImage(64, 80)
    for (let y = 12; y < 72; y++) for (let x = 18; x < 46; x++) setPixel(art, x, y, '#321645')
    setPixel(art, 2, 40, '#321645')
    const speckled = { root: lib.root, assetId: asset.meta.assetId, stageId: DESIGN }
    const [c] = await appendDesignCandidates(speckled, [{ bytes: encodePng(art) }])
    const { fit, gameSize } = await previewDesign(speckled, { candidateId: c.id }, options)
    // The body is x 18–45: the speck at x 2 is not in it (within a pixel of the grid's rounding).
    expect(fit!.source.x).toBeGreaterThanOrEqual(17)
    expect(fit!.source.x + fit!.source.width).toBeLessThanOrEqual(47)
    expect(fit!.result.x + fit!.result.width).toBeLessThanOrEqual(gameSize.width)
  }, 30_000)

  it('확정한 디자인 판이 없으면 픽셀 원본을 만들지 않는다', async () => {
    const { target } = await fixture()
    expect((await readCharacterTasks(target)).tasks[1].fromDesign).toBeNull()
    await expect(actPixelTask({ ...target, taskId: 'pixel' }, { kind: 'fromDesign' }, options)).rejects.toThrow('디자인 고르기를 먼저 확정')
  })

})
