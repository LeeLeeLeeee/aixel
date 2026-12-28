import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { libraryPaths } from '../../src/core/library'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { appendDesignCandidates, createCharacter, pickCandidate } from '../../src/core/stages'
import { readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import { readCharacterTasks, restoreVersionAsDraft } from '../../src/core/stages/characterTasks'
import { confirmDesignTask } from '../../src/core/stages/designConfirm'
import { actDesignRedraw, confirmedDrawnHeight, readDesignRedraw, runDesignPixelization } from '../../src/core/stages/designRedraw'
import { createKindAsset } from '../../src/core/stages/kinds'
import { prepareStageRun, runPixelStage } from '../../src/core/stages/runs'
import { StageStore, documentHash } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { actPixelTask, confirmPixelTask } from '../../src/core/stages/taskCleanup'
import { confirmStage, openStageReadOnly, unpickCandidate } from '../../src/core/stages/state'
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
  const art = blankImage(64, 64)
  for (let y = 14; y < 62; y++) {
    for (let x = 18; x < 46; x++) setPixel(art, x, y, x < 25 ? '#321645' : '#a6614c')
  }
  const [candidate] = await appendDesignCandidates(design, [{ bytes: encodePng(art) }])
  return { asset, target, design, candidate, pixel: { ...target, stageId: PIXEL }, task: { ...target, taskId: 'design' as const } }
}

const pixelHash = async (asset: Awaited<ReturnType<typeof fixture>>['asset']) => {
  const layer = (await new StageStore<PixelDocument>(asset, PIXEL).readDraft()).document.layers[0]
  return layer.kind === 'pixel' ? layer.cels.f1?.image.hash : null
}

describe('고른 시안 확정과 인계', () => {
  it('붙여넣은 그림에서 다시 시작할 때 글이 없으면 멈추고, 새로 쓴 글만 보낸다', async () => {
    const lib = await tempLibrary()
    const art = blankImage(32, 32)
    setPixel(art, 15, 15, '#321645')
    const { asset } = await createCharacter(lib.root, { name: '물범', request: '', gameId: null, startingPng: encodePng(art) })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: DESIGN }
    const stage = await openStageReadOnly(target)
    const restart = (reason: string | null) => prepareStageRun({
      target, task: { kind: 'redo', redo: { kind: 'restart', reason }, design: { count: 1, fromCandidate: null } },
      worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } },
      seenDraftHash: stage.draft?.documentHash ?? null
    }, options)
    await expect(restart(null)).rejects.toThrow('요청 글을 적거나')
    const ready = await restart('낮게 엎드린 물범')
    expect(ready.spec.request).toBe('낮게 엎드린 물범')
    expect(ready.design?.fromCandidate).toBeNull()
    expect((await readCharacterSpec(asset)).request).toBe('')
  })

  it('늦게 온 후보는 자동 선택을 풀고, 두 장이 된 뒤 도착한 자동 선택 요청은 무시한다', async () => {
    const { asset, design, candidate } = await fixture()
    const first = await pickCandidate(design, candidate.id, true)
    expect(first.design?.pickedId).toBe(candidate.id)
    await appendDesignCandidates(design, [{ bytes: await asset.blobs.get({ hash: candidate.blob, ext: 'png' }) }])
    expect((await openStageReadOnly(design)).design?.pickedId).toBeNull()
    expect((await pickCandidate(design, candidate.id, true)).design?.pickedId).toBeNull()
  })

  it('저장하기 바로 앞에서 멈춘 실행의 후보는 하나도 남지 않고 고른 시안도 그대로다', async () => {
    const { asset, design, candidate } = await fixture()
    await pickCandidate(design, candidate.id)
    const bytes = await asset.blobs.get({ hash: candidate.blob, ext: 'png' })
    let canceled = false
    await expect(appendDesignCandidates(design, [{ bytes }, { bytes }], () => { if (canceled) throw new Error('멈춤') }, async () => { canceled = true })).rejects.toThrow('멈춤')
    const after = await openStageReadOnly(design)
    expect(after.design?.candidates.map(({ id }) => id)).toEqual([candidate.id])
    expect(after.design?.pickedId).toBe(candidate.id)
  })

  it('자동으로 고른 그림을 사람이 직접 누르면 후보가 늘어도 선택이 남는다', async () => {
    const { asset, design, candidate } = await fixture()
    await pickCandidate(design, candidate.id, true)
    await pickCandidate(design, candidate.id)
    await pickCandidate(design, candidate.id, true)
    await appendDesignCandidates(design, [{ bytes: await asset.blobs.get({ hash: candidate.blob, ext: 'png' }) }])
    expect((await openStageReadOnly(design)).design?.pickedId).toBe(candidate.id)
  })

  it('자동 선택 뒤 확정한 판은 새 후보가 와도 유지한다', async () => {
    const { asset, design, candidate } = await fixture()
    const first = await pickCandidate(design, candidate.id, true)
    await confirmStage(design, first.draft!.documentHash)
    await appendDesignCandidates(design, [{ bytes: await asset.blobs.get({ hash: candidate.blob, ext: 'png' }) }])
    const stage = await openStageReadOnly(design)
    expect(stage.design?.pickedId).toBe(candidate.id)
    expect(stage.versions).toHaveLength(1)
  })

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

  it('게임 크기로 그린 시안은 줄이지 않고 그대로 픽셀 작업본이 된다', async () => {
    const { asset, target, design, candidate, pixel, task } = await fixture()
    await pickCandidate(design, candidate.id)
    expect((await readDesignRedraw(design)).candidates[candidate.id].asIsWhy).toBeNull()
    const confirmHash = (await readCharacterTasks(target)).tasks[0].confirmHash!
    await expect(confirmDesignTask(task, { confirmHash }, () => {})).rejects.toThrow('픽셀화 결과')
    await confirmDesignTask(task, { asIs: true, confirmHash }, () => {})
    const view = await readCharacterTasks(target)
    expect(view.stages[0].versions).toHaveLength(1)
    expect(view.stages[1].versions).toHaveLength(0)
    expect(await pixelHash(asset)).toBe(candidate.blob)
    const legacy = await prepareStageRun({
      target: pixel, task: { kind: 'stage' }, worker: { type: 'app', job: 'script', name: '픽셀' },
      seenDraftHash: view.stages[1].draft?.documentHash ?? null
    }, options)
    const rerun = await runPixelStage(legacy, await tempDir())
    expect(rerun.document.layers[0]).toMatchObject({ cels: { f1: { image: { hash: candidate.blob } } } })
    expect(rerun.document.palette).toEqual(['#321645', '#a6614c'])
  })

  it('게임 크기 시안의 맨 아랫줄 33칸은 원본을 두고 손질할 그림만 한 칸 올린다', async () => {
    const { asset, target, design, task } = await fixture()
    const art = blankImage(64, 64)
    for (let x = 8; x < 41; x++) setPixel(art, x, 63, '#321645')
    setPixel(art, 25, 16, '#a6614c')
    const [candidate] = await appendDesignCandidates(design, [{ bytes: encodePng(art) }])
    await pickCandidate(design, candidate.id)
    const confirmHash = (await readCharacterTasks(target)).tasks[0].confirmHash!
    await confirmDesignTask(task, { asIs: true, confirmHash }, () => {})
    const read = async (hash: string) => decodePng(await asset.blobs.get({ hash, ext: 'png' }))
    expect(Buffer.from((await read(candidate.blob)).data).equals(art.data)).toBe(true)
    const image = await read((await pixelHash(asset))!)
    const row = 64 * 4
    expect(Buffer.from(image.data.subarray(0, -row)).equals(art.data.subarray(row))).toBe(true)
    expect(image.data.subarray(-row).every((n) => n === 0)).toBe(true)
  })

  it('캐릭터가 너무 커서 테두리를 비울 수 없으면 손질로 넘기기 전에 알린다', async () => {
    const { design } = await fixture()
    const art = blankImage(64, 64)
    for (let y = 1; y < 64; y++) setPixel(art, 25, y, '#321645')
    const [candidate] = await appendDesignCandidates(design, [{ bytes: encodePng(art) }])
    expect((await readDesignRedraw(design)).candidates[candidate.id].asIsWhy).toContain('테두리')
  })

  it('캔버스보다 작은 시안은 칸을 바꾸지 않고 가운데와 바닥 줄에 놓고, 큰 시안은 까닭을 말하고 확정하지 않는다', async () => {
    const { asset, target, design, task } = await fixture()
    const add = async (width: number, height: number) => {
      const art = blankImage(width, height)
      for (let y = 1; y < height - 3; y++) for (let x = 2; x < width - 2; x++) setPixel(art, x, y, x % 2 ? '#321645' : '#a6614c')
      const [made] = await appendDesignCandidates(design, [{ bytes: encodePng(art) }])
      await pickCandidate(design, made.id)
      return made
    }
    const big = await add(80, 96)
    const confirm = async () => confirmDesignTask(task, { asIs: true, confirmHash: (await readCharacterTasks(target)).tasks[0].confirmHash! }, () => {})
    expect((await readDesignRedraw(design)).candidates[big.id].asIsWhy).toContain('80×96px')
    await expect(confirm()).rejects.toThrow('80×96px')
    expect((await readCharacterTasks(target)).stages[0].versions).toHaveLength(0)
    await add(20, 30)
    await confirm()
    const image = decodePng(await asset.blobs.get({ hash: (await pixelHash(asset))!, ext: 'png' }))
    const cells = Array.from({ length: 64 * 64 }, (_, i) => i).filter((i) => image.data[i * 4 + 3])
    expect(cells).toHaveLength(16 * 26)
    expect([Math.min(...cells.map((i) => i % 64)), Math.max(...cells.map((i) => i % 64)), Math.floor(cells.at(-1)! / 64)]).toEqual([24, 39, 62])
    expect(pixelAt(image, 24, 62)).toBe('#a6614c')
    expect(pixelAt(image, 25, 62)).toBe('#321645')
  })

  it('게임보다 큰 시안은 칸으로 그린 그림이 아닐 때만 큰 그림으로 알리고, 칸으로 그린 그림은 못 쓰는 까닭만 말한다', async () => {
    const { asset, target, design } = await fixture()
    const read = async (width: number, height: number, paint: (x: number, y: number) => [number, number, number, number]) => {
      const art = blankImage(width, height)
      for (let y = 2; y < height - 2; y++) for (let x = 2; x < width - 2; x++) art.data.set(paint(x, y), (y * width + x) * 4)
      const [made] = await appendDesignCandidates(design, [{ bytes: encodePng(art) }])
      const { asIsWhy, bigDrawing } = (await readDesignRedraw(design)).candidates[made.id]
      return { asIsWhy, bigDrawing }
    }
    const tooBig = expect.stringContaining('게임 크기 64×64px보다 큽니다')
    expect(await read(256, 256, (x, y) => [x, y, 90, 255])).toEqual({ asIsWhy: tooBig, bigDrawing: true })
    expect(await read(256, 256, (x) => [90, 60, 40, x < 4 ? 120 : 255])).toEqual({ asIsWhy: tooBig, bigDrawing: true })
    expect(await read(256, 256, (x) => x < 128 ? [90, 60, 40, 255] : [0, 0, 0, 0])).toEqual({ asIsWhy: tooBig })
    expect(await read(64, 64, (x, y) => [x, y, 90, 255])).toEqual({ asIsWhy: expect.stringContaining('32개까지') })
    expect(await read(64, 64, (x) => [90, 60, 40, x < 4 ? 120 : 255])).toEqual({ asIsWhy: expect.stringContaining('반투명') })

    const spec = await readCharacterSpec(asset)
    await writeCharacterSpec(asset, { ...spec, defaults: { ...spec.defaults, palette: ['#321645'] } })
    expect(await read(64, 64, () => [90, 60, 40, 255])).toEqual({ asIsWhy: expect.stringContaining('팔레트에 없는 색') })
    expect((await readCharacterTasks(target)).stages[0].versions).toHaveLength(0)
  })

  it('선택을 취소하면 확정하지 않고, 멈춘 인계는 이어서 한다', async () => {
    const { asset, target, design, candidate, task } = await fixture()
    await pickCandidate(design, candidate.id)
    const confirmHash = (await readCharacterTasks(target)).tasks[0].confirmHash!
    await unpickCandidate(design, candidate.id)
    await expect(confirmDesignTask(task, { asIs: true, confirmHash }, () => {})).rejects.toThrow('시안')
    await pickCandidate(design, candidate.id)
    const again = (await readCharacterTasks(target)).tasks[0].confirmHash!
    let attempts = 0
    await expect(confirmDesignTask(task, { asIs: true, confirmHash: again }, () => {
      if (++attempts > 1) throw new Error('기록 중단')
    })).resolves.toMatchObject({ handedOff: false, message: expect.stringContaining('인계') })
    expect((await readCharacterTasks(target)).tasks[0].confirmHash).toBe(again)
    await confirmDesignTask(task, { confirmHash: again }, () => {})
    expect((await readCharacterTasks(target)).stages[0].versions).toHaveLength(1)
    expect(await pixelHash(asset)).toBe(candidate.blob)
  })

  it('복원한 손질 입력을 유지하고 새 디자인을 선택한 뒤부터 새 원본을 쓴다', async () => {
    const { asset, target, design, candidate, task } = await fixture()
    const pixelTask = { ...target, taskId: 'pixel' as const }
    const act = (action: Parameters<typeof actPixelTask>[1]) => actPixelTask(pixelTask, action, options)
    const read = () => readCharacterTasks(target)
    const confirmDesign = async (id: string) => {
      await pickCandidate(design, id)
      await confirmDesignTask(task, { asIs: true, confirmHash: (await read()).tasks[0].confirmHash! }, () => {})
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
      const art = blankImage(64, 64)
      for (let y = 14; y < 62; y++) for (let x = 18; x < 46; x++) setPixel(art, x, y, color)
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
    const { asset, target, design, candidate } = await fixture()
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
    expect(await pixelHash(asset)).toBe(candidate.blob)
    expect(made.tasks[1]).toMatchObject({ fromDesign: null, lockedWhy: null })
    await actPixelTask(pixelTask, { kind: 'prepare' }, options)
    expect((await readCharacterTasks(target)).pixel).not.toBeNull()
  }, 30_000)

  // fix5 리뷰 3: 디자인 확정의 인계가 실패해 남은 기록은, 새 단추로 같은 인계를 마치면 지운다.
  it('새 단추로 인계를 마치면 디자인 확정의 남은 인계 기록을 지운다', async () => {
    const { target, design, candidate, task } = await fixture()
    await pickCandidate(design, candidate.id)
    const confirmHash = (await readCharacterTasks(target)).tasks[0].confirmHash!
    let attempts = 0
    await expect(confirmDesignTask(task, { asIs: true, confirmHash }, () => {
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
    const fitted = blankImage(64, 64)
    for (let y = 15; y < 63; y++) for (let x = 20; x < 40; x++) setPixel(fitted, x, y, y < 25 ? '#a6614c' : '#321645')
    const ref = { hash: (await asset.blobs.put(encodePng(fitted), 'png')).hash, ext: 'png' as const, name: '다시 그린 안', width: 64, height: 64 }
    await actDesignRedraw(design, { kind: 'start', candidateId, runId })
    await actDesignRedraw(design, { kind: 'finish', candidateId, runId, result: { state: 'ready', original: ref, fitted: ref } })
    await actDesignRedraw(design, { kind: 'decide', candidateId, runId, take: true })
    return ref.hash
  }

  it('리뷰 1: 확정한 시안에서 받은 다시 그린 안으로 다시 확정하면 새 디자인 판이 되고 그 그림이 픽셀 작업본이 된다', async () => {
    const { asset, target, design, candidate, task } = await fixture()
    await pickCandidate(design, candidate.id)
    await confirmDesignTask(task, { asIs: true, confirmHash: (await readCharacterTasks(target)).tasks[0].confirmHash! }, () => {})
    const hash = await takeRedraw(asset, design, candidate.id, 'run-a')
    const confirmed = await readCharacterTasks(target)
    expect(confirmed.tasks[0].confirmHash).toBeNull()
    const draftHash = confirmed.tasks[0].draftHash!
    await confirmDesignTask(task, { confirmHash: draftHash, redrawRunId: 'run-a' }, () => {})
    const after = await readCharacterTasks(target)
    expect(after.stages[0].versions.map(({ version }) => version)).toEqual([1, 2])
    expect(await pixelHash(asset)).toBe(hash)
    expect((await readDesignRedraw(design)).confirmed).toMatchObject({ 2: { candidateId: candidate.id, runId: 'run-a' } })
    // The same 쓸 그림 again makes no 판; back to the 시안 as it is makes one.
    await confirmDesignTask(task, { confirmHash: draftHash, redrawRunId: 'run-a' }, () => {})
    expect((await readCharacterTasks(target)).stages[0].versions).toHaveLength(2)
    await confirmDesignTask(task, { confirmHash: draftHash, asIs: true }, () => {})
    expect((await readCharacterTasks(target)).stages[0].versions).toHaveLength(3)
    expect(Object.keys((await readDesignRedraw(design)).confirmed)).toEqual(['2'])
  }, 30_000)

  it('리뷰 2: 다시 그린 안으로 확정한 판의 인계가 실패하면 픽셀 원본 만들기가 그 그림을 넘긴다', async () => {
    const { asset, target, design, candidate, task } = await fixture()
    await pickCandidate(design, candidate.id)
    const hash = await takeRedraw(asset, design, candidate.id, 'run-b')
    let attempts = 0
    await expect(confirmDesignTask(task, { confirmHash: (await readCharacterTasks(target)).tasks[0].confirmHash!, redrawRunId: 'run-b' }, () => {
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
    const confirm = (input = request, guard = () => {}) => confirmDesignTask(task, input, guard)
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
    await expect(confirmDesignTask(task, { ...request, pixelization: { source: 'improved', targetSize } }, () => {}))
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
    await expect(confirmDesignTask(task, { confirmHash }, () => {})).resolves.toEqual({ handedOff: true })
    expect((await pixelization())).toMatchObject({ last: null, received: { runId, resultHash: result.hash } })
    expect((await readCharacterTasks(target)).stages[0].versions).toHaveLength(1)
    expect(await pixelHash(asset)).toBe(result.hash)
    expect(await confirmedDrawnHeight(asset)).toBe(tall > 48 ? tall : undefined)
  })

  it('확정한 디자인 판이 없으면 픽셀 원본을 만들지 않는다', async () => {
    const { target } = await fixture()
    expect((await readCharacterTasks(target)).tasks[1].fromDesign).toBeNull()
    await expect(actPixelTask({ ...target, taskId: 'pixel' }, { kind: 'fromDesign' }, options)).rejects.toThrow('디자인 고르기를 먼저 확정')
  })

})
