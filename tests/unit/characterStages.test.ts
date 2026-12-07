import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeExportBundle } from '../../src/core/exportBundle'
import { writeJsonAtomic } from '../../src/core/fsx'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import { type PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import {
  acceptFreshDocument, acceptPixelStage, appendDesignCandidates, chooseUpstream, confirmStage, createCharacter, listStages,
  openStage, pickCandidate, prepareDesignRun, prepareStageRun, readDesignOutputs, restorePreparedRun, runPixelStage, serializePreparedRun
} from '../../src/core/stages'
import type { RunStartRequest } from '../../src/shared/runs'
import { NO_PROFILE_DEFAULTS, PIXEL_CHARACTER_BASE, type StageTarget, type StageView } from '../../src/shared/stages'
import { DARK, RED, tempDir, tempLibrary } from './helpers'

const [DESIGN, PIXEL, CLEAN, TOUCH] = PIXEL_CHARACTER_BASE
const pythonPath = process.env.AIXEL_TEST_PYTHON
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }
const codex: RunStartRequest['worker'] = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }

const hash = (view: StageView): string => {
  if (!view.draft) throw new Error('검토할 작업본이 없습니다')
  return view.draft.documentHash
}

function figure(color = RED): Buffer {
  const image = blankImage(80, 96)
  for (let y = 10; y < 85; y++) {
    for (let x = 25; x < 55; x++) setPixel(image, x, y, x === 25 || y === 84 || x === 54 ? DARK : color)
  }
  return encodePng(image)
}

async function newCharacter() {
  const lib = await tempLibrary()
  const { asset, defaults } = await createCharacter(lib.root, { name: '바람 정령', request: '오른쪽을 보는 빨간 정령', gameId: null })
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  return { asset, defaults, lib, target }
}

async function makeDesign(target: StageTarget, color?: string) {
  const [candidate] = await appendDesignCandidates(target, [{ bytes: figure(color), runId: 'design-run', tool: 'codex' }])
  const picked = await pickCandidate(target, candidate.id)
  await confirmStage(target, hash(picked))
  return candidate
}

function setup(target: StageTarget, view: StageView | null, task: RunStartRequest['task'] = { kind: 'stage' }, worker = script) {
  return { target, worker, task, seenDraftHash: view?.draft?.documentHash ?? null }
}

describe('픽셀 캐릭터 단계', () => {
  it('후보를 덧붙이고 다른 시안을 확정해도 이전 판을 보존한다', async () => {
    const { defaults, target } = await newCharacter()
    expect(defaults).toEqual(NO_PROFILE_DEFAULTS)
    const { graph, stages } = await listStages(target(DESIGN))
    expect(graph.stages.map(({ id }) => id)).toEqual(PIXEL_CHARACTER_BASE)
    expect(stages.map(({ state }) => state)).toEqual(['empty', 'empty', 'empty', 'empty'])

    const first = await makeDesign(target(DESIGN))
    const [second] = await appendDesignCandidates(target(DESIGN), [{ bytes: figure('#226644'), fromCandidate: first.id }])
    const view = await openStage(target(DESIGN))
    expect(view.state).toBe('review')
    expect(view.design?.candidates.map(({ number }) => number)).toEqual([1, 2])
    expect(view.design?.pickedId).toBe(first.id)
    const picked = await pickCandidate(target(DESIGN), second.id)
    await expect(confirmStage(target(DESIGN), hash(view))).rejects.toThrow('작업본이 바뀌었습니다')
    const confirmed = await confirmStage(target(DESIGN), hash(picked))
    expect(confirmed.versions.map(({ candidateId }) => candidateId)).toEqual([first.id, second.id])
    expect(confirmed.state).toBe('confirmed')
  })

  it('프로필의 보기·크기·팔레트와 참고 그림을 캐릭터에 고정한다', async () => {
    const lib = await tempLibrary()
    const profile = {
      schemaVersion: 1, gameId: 'game-1', version: 1, view: 'top', tileSize: { width: 32, height: 32 },
      referenceHeight: 26, palette: ['#773300', '#FFFFFF'], style: '낮은 채도의 색',
      characters: [{ name: '비교 그림', file: 'ref.png' }], items: []
    }
    await writeFile(join(lib.root, 'profiles', 'ref.png'), figure())
    await writeJsonAtomic(join(lib.root, 'profiles', 'game-1.json'), profile)
    const { asset, defaults } = await createCharacter(lib.root, { name: '나그네', request: '짧은 망토', gameId: 'game-1' })
    expect(defaults).toMatchObject({ source: 'profile', gameId: 'game-1', view: 'top', canvas: { width: 32, height: 32 }, characterHeight: 26, palette: ['#773300', '#ffffff'] })
    await writeJsonAtomic(join(lib.root, 'profiles', 'game-1.json'), { ...profile, referenceHeight: 24, version: 2 })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: DESIGN }
    const prepared = await prepareStageRun(setup(target, null, { kind: 'stage', design: { count: 2 } }, codex))
    const dir = await tempDir()
    const run = await prepareDesignRun(prepared, dir)
    expect(run.count).toBe(2)
    expect(run.prompt).toContain('키 26칸')
    expect(await readFile(join(dir, 'reference-1.png'))).toEqual(figure())
  })

  it('01의 칠한 칸을 검사하고 원본에서 칠하지 않은 영역을 보존한다', async () => {
    const { target } = await newCharacter()
    const stage = target(DESIGN)
    const candidate = await makeDesign(stage)
    const current = await openStage(stage)
    const request = (cells: { x: number; y: number }[]) => setup(stage, current, {
      kind: 'redo', redo: { kind: 'painted', reason: '장갑을 바꿔 주세요', cells },
      design: { fromCandidate: candidate.id, count: 1 }
    }, codex)
    await expect(prepareStageRun(request([]))).rejects.toThrow('한 칸 이상')
    await expect(prepareStageRun(request([{ x: -1, y: 0 }]))).rejects.toThrow('그림 밖')
    await expect(prepareStageRun(setup(stage, current, { kind: 'redo', redo: { kind: 'cuts', reason: '컷 수정', frameIds: ['f1'] } }, codex))).rejects.toThrow('동작 단계')
    const prepared = await prepareStageRun(request([{ x: 30, y: 40 }]))
    const dir = await tempDir()
    await prepareDesignRun(prepared, dir)
    const out = join(dir, 'out')
    await writeFile(join(out, 'candidate-1.png'), figure('#226644'))
    const [{ file, fromCandidate }] = await readDesignOutputs(prepared, dir)
    expect(fromCandidate).toBe(candidate.id)
    const resulting = decodePng(await readFile(file))
    expect(pixelAt(resulting, 30, 40)).toBe('#226644')
    expect(pixelAt(resulting, 31, 40)).toBe(RED)
    expect((await readdir(out)).sort()).toEqual(['candidate-1.json', 'candidate-1.png', 'candidate-1.prompt.txt'])
  })

  it.skipIf(!pythonPath)('02를 변환하고 03을 골라 다시 실행한 뒤 04를 손질·확정·내보낸다', async () => {
    const { lib, asset, target } = await newCharacter()
    await makeDesign(target(DESIGN))
    const prepare = (id: string, current: StageView | null = null, task?: RunStartRequest['task']) =>
      prepareStageRun(setup(target(id), current, task), { pythonPath })
    const pixel = await prepare(PIXEL)
    const pixelResult = await runPixelStage(pixel, await tempDir())
    expect(pixelResult.document).toMatchObject({ width: 64, height: 64 })
    expect(pixelResult.document.palette.length).toBeLessThanOrEqual(32)
    expect(pixelResult.checks.filter(({ level, ok }) => level === 'block' && ok)).toHaveLength(5)
    await acceptPixelStage(pixel, pixelResult, 'pixel-1')
    const pixelView = await openStage(target(PIXEL))
    const pixelConfirmed = await confirmStage(target(PIXEL), hash(pixelView))
    expect(pixelConfirmed.versions[0]).toMatchObject({ runId: 'pixel-1', inputs: [{ stageId: DESIGN, version: 1 }] })
    expect(pixelConfirmed.def.autoNext).toBe(CLEAN)

    const clean = await prepare(CLEAN)
    await acceptPixelStage(clean, await runPixelStage(clean, await tempDir()), 'clean-1')
    const cleanConfirmed = await confirmStage(target(CLEAN), hash(await openStage(target(CLEAN))))
    expect(cleanConfirmed.versions[0].inputs).toEqual([{
      assetId: asset.meta.assetId, stageId: PIXEL, version: 1, hash: pixelConfirmed.versions[0].documentHash
    }])

    const stage = new StageStore<PixelDocument>(asset, TOUCH)
    const touch = await openStage(target(TOUCH))
    const draft = await stage.readDraft()
    const layer = draft.document.layers.find(({ id }) => id === 'body')
    if (layer?.kind !== 'pixel') throw new Error('정령을 그린 레이어가 없습니다')
    const image = decodePng(await asset.blobs.get(layer.cels.f1.image))
    const y = Array.from({ length: image.height }, (_, y) => y).find((y) => pixelAt(image, 32, y) === RED)!
    const edit: CellsChange = { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x: 32, y, before: RED, after: null }] }
    await stage.saveEdit({ author: 'human', reason: '정령 눈', baseHash: hash(touch), changes: [edit] })
    const edited = await openStage(target(TOUCH))
    expect(edited.draft?.changedCells).toBe(1)
    const touchConfirmed = await confirmStage(target(TOUCH), hash(edited))
    await writeExportBundle(lib, asset.meta.assetId)
    expect((await openStage(target(TOUCH))).versions[0].exported).toBe(true)

    const again = await prepare(CLEAN, cleanConfirmed, { kind: 'redo', redo: { kind: 'restart', reason: null } })
    await acceptPixelStage(again, await runPixelStage(again, await tempDir()), 'clean-2')
    await confirmStage(target(CLEAN), hash(await openStage(target(CLEAN))))
    expect((await openStage(target(PIXEL))).versions).toHaveLength(1)

    const changed = await openStage(target(TOUCH))
    expect(changed.state).toBe('upstream-changed')
    expect(changed.upstream[0]).toMatchObject({ used: { version: 1 }, latest: { version: 2 } })
    expect(await chooseUpstream(target(TOUCH), CLEAN, 'keep')).toMatchObject({ state: 'confirmed' })
    const restart = await prepareStageRun(setup(target(TOUCH), await openStage(target(TOUCH)), { kind: 'redo', redo: { kind: 'restart', reason: null } }, codex))
    if (!restart.baseDocument) throw new Error('다시 시작할 그림이 없습니다')
    expect(restart.baseDocument).toEqual(draft.document)
    await acceptFreshDocument(restart, restart.baseDocument, 'touch-2')
    const restarted = await stage.readDraft()
    expect(restarted.document.layers[0]).toMatchObject({ name: '이전 손질본', kind: 'reference' })
    expect(restarted.origin?.inputs[0].version).toBe(1)
    expect(await readdir(join(stage.dir, 'attempts'))).toHaveLength(1)
    expect((await stage.readVersion(1)).documentHash).toBe(touchConfirmed.versions[0].documentHash)

    const fromLatest = await chooseUpstream(target(TOUCH), CLEAN, 'restart')
    expect(fromLatest.draft?.startedFrom?.version).toBe(2)

    const stale = await prepare(PIXEL, pixelConfirmed, { kind: 'redo', redo: { kind: 'restart', reason: null } })
    const staleResult = await runPixelStage(stale, await tempDir())
    await makeDesign(target(DESIGN), '#226644')
    const restored = await restorePreparedRun(JSON.parse(JSON.stringify(serializePreparedRun(stale))))
    expect(restored.latestAtStart).toEqual(stale.latestAtStart)
    await expect(acceptPixelStage(restored, staleResult, 'late')).rejects.toThrow('실행하는 사이 앞 판이 바뀌었습니다')
    expect(documentHash((await new StageStore<PixelDocument>(asset, PIXEL).readDraft()).document)).toBe(hash(pixelConfirmed))
  }, 25_000)
})
