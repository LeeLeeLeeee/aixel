import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { hashJson } from '../../src/core/hash'
import { describe, expect, it } from 'vitest'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore, type DraftOrigin } from '../../src/core/stage'
import { appendDesignCandidates, confirmStage, createCharacter, pickCandidate } from '../../src/core/stages'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { switchRigConfiguration } from '../../src/core/stages/rigConfigurations'
import { savePixelHandoff } from '../../src/core/stages/pixelHandoff'
import { pixelDocument } from '../../src/core/stages/pictures'
import { assertStageInputs, prepareStageRun } from '../../src/core/stages/runs'
import { versionRef } from '../../src/core/stages/state'
import { actPixelTask, confirmPixelTask, requestTaskCleanupAdvice } from '../../src/core/stages/taskCleanup'
import { PIXEL_CHARACTER_BASE } from '../../src/shared/stages'
import { RED, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const [DESIGN, PIXEL, CLEAN, TOUCH] = PIXEL_CHARACTER_BASE
const BLUE = '#0044cc'
const pythonPath = process.env.AIXEL_TEST_PYTHON

async function setup() {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '정령', request: '작은 정령', gameId: null })
  const target = { root: lib.root, assetId: asset.meta.assetId }
  const design = { ...target, stageId: DESIGN }
  const task = { ...target, taskId: 'pixel' as const }
  const image = blankImage(48, 48)
  for (let y = 19; y < 42; y++) for (let x = 14; x < 34; x++) setPixel(image, x, y, RED)
  const [candidate] = await appendDesignCandidates(design, [{ bytes: encodePng(image) }])
  await confirmStage(design, (await pickCandidate(design, candidate.id)).draft!.documentHash)
  setPixel(image, 3, 3, RED)
  setPixel(image, 6, 6, RED)
  const stage = (stageId: string) => new StageStore<PixelDocument>(asset, stageId)
  const designRef = versionRef(asset, (await stage(DESIGN).latestVersion())!)
  const origin: DraftOrigin = { inputs: [designRef], startedFrom: designRef }
  const source = pixelDocument(48, 48, [RED, BLUE], await asset.blobs.put(encodePng(image), 'png'))
  await stage(PIXEL).createDraft(source, 'human', origin)
  const read = () => readCharacterTasks(target)
  const action = (request: Parameters<typeof actPixelTask>[1]) => actPixelTask(task, request, { pythonPath })
  const confirm = (confirmHash: string) => confirmPixelTask(task, { confirmHash })
  const versions = () => Promise.all([PIXEL, CLEAN, TOUCH].map((id) => stage(id).listVersions()))
  const grid = (doc: PixelDocument) => layerGrid(doc, { blobs: asset.blobs }, doc.layers[0], doc.frames[0].id)
  return { asset, target, task, source, image, origin, stage, read, action, confirm, versions, grid }
}

describe.skipIf(!pythonPath)('픽셀 손질 일', () => {
  it('준비와 추천을 따로 받고 마지막 한 번에 입력과 손질 판을 확정한다', async () => {
    const { task, stage, read, action, confirm, versions } = await setup()
    expect((await read()).pixel).toBeNull()
    expect(await stage(TOUCH).hasDraft()).toBe(false)
    await action({ kind: 'prepare' })
    const { pixel: initial, tasks } = await read()
    expect(initial).toBeTruthy()
    const { sourceHash, review } = initial!
    const [candidate, other] = review.plan.candidates
    expect(candidate.options[0]).toMatchObject({ rule: 'dots', color: null })
    expect(other).toBeTruthy()
    expect(review.overrides).toEqual({
      outline: false, options: Object.fromEntries(review.plan.candidates.map(({ id }) => [id, null]))
    })
    expect(await versions()).toEqual([[], [], []])
    const prompts: string[] = []
    await requestTaskCleanupAdvice(task, {
      sourceHash, planHash: review.planHash, choice: { account: null, model: 'test', effort: null }, candidates: [candidate.id]
    }, () => async ({ prompt }) => {
      prompts.push(prompt)
      return JSON.stringify({ decisions: [{ id: candidate.id, choice: 'apply', reason: '떨어진 점' }] })
    })
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain(`${candidate.id} |`)
    expect(prompts[0]).not.toContain(`${other.id} |`)
    const advised = (await read()).pixel!
    expect(advised.review.ai.recommendations[candidate.id].optionId).toBe(candidate.options[0].id)
    expect(advised.review.ai.recommendations[other.id]).toBeUndefined()
    expect(advised.finalHash).toBe(initial!.finalHash)
    await action({ kind: 'applyAdvice', sourceHash, previewRevision: advised.review.previewRevision })
    const selected = await read()
    expect(selected.pixel!.finalHash).not.toBe(advised.finalHash)
    expect(await stage(TOUCH).hasDraft()).toBe(false)
    expect(await versions()).toEqual([[], [], []])
    const current = selected.tasks.find(({ id }) => id === 'pixel')!
    const old = tasks.find(({ id }) => id === 'pixel')!
    await expect(confirm(old.confirmHash!)).rejects.toThrow('바뀌었습니다')
    await confirm(current.confirmHash!)
    expect(await versions()).toEqual([[1], [1], [1]])
    const after = await read()
    const saved = after.tasks.find(({ id }) => id === 'pixel')!
    expect(saved.confirmWhy).toBe('이미 확정한 판입니다.')
    expect(saved.versions[0].representative.documentHash).toBe(selected.pixel!.finalHash)
    expect(saved.versions[0].inputs.map(({ stageId }) => stageId)).toEqual([DESIGN, PIXEL, CLEAN])
  })

  it('직접 칠한 칸과 겹친 선택을 비교하고 손질의 되돌리기를 보존한다', async () => {
    const { target, stage, read, action, grid, confirm, versions } = await setup()
    await action({ kind: 'prepare' })
    const initial = (await read()).pixel!
    await action({ kind: 'edit', finalHash: initial.finalHash })
    await expect(confirmStage({ ...target, stageId: TOUCH }, initial.finalHash)).rejects.toThrow('픽셀 손질 일에서 함께 확정')
    const touch = stage(TOUCH)
    const before = await touch.readDraft()
    const [candidate] = initial.review.plan.candidates
    const [x, y] = candidate.cells.split(',').map(Number)
    const layerId = before.document.layers[0].id
    const frameId = before.document.frames[0].id
    const firstStroke: CellsChange = { type: 'cells', layerId, frameId, cells: [{ x, y, before: RED, after: BLUE }] }
    await touch.applyEdit({ author: 'human', baseHash: initial.finalHash, changes: [firstStroke] })
    const paintedRun = await prepareStageRun({
      target: { ...target, stageId: TOUCH }, seenDraftHash: documentHash((await touch.readDraft()).document),
      task: { kind: 'redo', redo: { kind: 'painted', reason: '고른 곳의 색을 바꿔 주세요.', cells: [{ x, y }] } },
      worker: { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } }
    })
    expect(paintedRun.aiDraft).toEqual({ from: 'draft' })
    expect(paintedRun.inputs).toEqual([])
    await assertStageInputs(paintedRun)
    await action({ kind: 'select', sourceHash: initial.sourceHash, previewRevision: initial.review.previewRevision,
      overrides: { outline: false, options: { [candidate.id]: candidate.options[0].id } } })
    const clash = (await read()).pixel!.clash!
    expect(clash.blockedWhy).toBeNull()
    expect(clash.overlaps).toEqual([expect.objectContaining({ x, y, mine: BLUE })])
    await expect(action({ kind: 'accept', proposalHash: clash.proposalHash, draftHash: clash.draftHash, picks: [] })).rejects.toThrow('겹친 칸마다')
    await action({ kind: 'accept', proposalHash: clash.proposalHash, draftHash: clash.draftHash, picks: [{ layerId, frameId, x, y, keep: 'ai' }] })
    await expect(assertStageInputs(paintedRun)).rejects.toThrow('정리 선택이 바뀌었습니다')
    expect((await grid((await touch.readDraft()).document)).cells[y * 48 + x]).toBeNull()
    expect((await read()).pixel!.clash).toBeNull()
    await touch.undo()
    const undone = (await read()).pixel!
    expect((await grid((await touch.readDraft()).document)).cells[y * 48 + x]).toBe(BLUE)
    expect(undone.review.selection.options[candidate.id]).toBeUndefined()
    await touch.redo()
    const result = await read()
    const ready = result.tasks.find(({ id }) => id === 'pixel')!
    await confirm(ready.confirmHash!)
    expect(await versions()).toEqual([[1], [1], [1]])
    const saved = (await touch.latestVersion())!
    expect(documentHash(saved.document)).toBe(result.pixel!.finalHash)
    expect((await touch.readDraft()).history.done).toHaveLength(2)
    const secondStroke: CellsChange = { type: 'cells', layerId, frameId, cells: [{ x, y, before: null, after: BLUE }] }
    await touch.applyEdit({ author: 'human', baseHash: saved.documentHash, changes: [secondStroke] })
    const edited = (await read()).tasks.find(({ id }) => id === 'pixel')!
    await confirm(edited.confirmHash!)
    expect(await versions()).toEqual([[1], [1], [1, 2]])
  })

  it('새 픽셀 원본의 크기가 달라지면 받기를 막고 손질 작업본을 보존한다', async () => {
    const { asset, origin, stage, read, action } = await setup()
    await action({ kind: 'prepare' })
    await action({ kind: 'edit', finalHash: (await read()).pixel!.finalHash })
    const hand = await stage(TOUCH).readDraft()
    const image = blankImage(50, 48)
    setPixel(image, 23, 25, RED)
    const source = pixelDocument(50, 48, [RED, BLUE], await asset.blobs.put(encodePng(image), 'png'))
    const pixel = stage(PIXEL)
    await pixel.replaceDraft(source, 'human', origin, await pixel.readDraft())
    expect((await read()).pixel).toBeNull()
    await action({ kind: 'prepare' })
    const clash = (await read()).pixel!.clash!
    expect(clash.blockedWhy).toContain('캔버스 크기가 달라')
    await expect(action({ kind: 'accept', proposalHash: clash.proposalHash, draftHash: clash.draftHash, picks: [] })).rejects.toThrow(clash.blockedWhy!)
    expect(await stage(TOUCH).readDraft()).toEqual(hand)
  })
  it('새 원본에 손칠한 색을 다시 얹고 이전 작업본을 보관한다', async () => {
    const { asset, target, stage, read, action, image, confirm, grid } = await setup()
    await action({ kind: 'prepare' })
    const initial = (await read()).pixel!
    await action({ kind: 'edit', finalHash: initial.finalHash })
    const touch = stage(TOUCH)
    const first = await touch.readDraft()
    const layerId = first.document.layers[0].id
    const frameId = first.document.frames[0].id
    const change: CellsChange = { type: 'cells', layerId, frameId, cells: [{ x: 3, y: 3, before: RED, after: BLUE }] }
    await touch.applyEdit({ author: 'human', baseHash: initial.finalHash, changes: [change] })
    const hand = await touch.readDraft()
    const design = versionRef(asset, await stage(DESIGN).commitVersion('human'))
    setPixel(image, 3, 3, null)
    setPixel(image, 6, 6, null)
    const replacement = pixelDocument(48, 48, [RED, BLUE], await asset.blobs.put(encodePng(image), 'png'))
    await savePixelHandoff(asset, { design, document: replacement, before: await stage(PIXEL).readDraft() })
    const next = (await read()).pixelUpstream!
    expect(next).toMatchObject({ keepBlockedWhy: null, modifiedCells: 1 })
    const switchBody = { expected: 1, body: { partRig: 'quadruped' as const }, initialPose: { description: '네 발' }, reuseBasis: false }
    await expect(switchRigConfiguration(target, switchBody)).rejects.toThrow('새 디자인을 손질에 적용할지')

    await action({ kind: 'upstream', choice: 'keep', sourceHash: next.sourceHash })
    await action({ kind: 'prepare' })
    const ready = await read()
    expect(ready.pixelUpstream).toBeNull()
    const cells = (await grid((await touch.readDraft()).document)).cells
    expect(cells[3 * 48 + 3]).toBe(BLUE)
    expect(cells[6 * 48 + 6]).toBeNull()
    expect(await readdir(join(touch.dir, 'attempts'))).toContain(hashJson(hand) + '.json')
    await confirm(ready.tasks[1].confirmHash!)
    expect((await touch.latestVersion())?.inputs[0].stageId).toBe(CLEAN)
    await expect(switchRigConfiguration(target, switchBody)).resolves.toBe(DESIGN)
  })
  // W74 t-dp 흠 3: while a run works, 「직접 칠하기」 opens the 손질 작업본 that is there (as the 손질 단계 화면's
  // 「직접 고치기」 does); making that 작업본 waits for the run.
  it('실행 중에도 있는 손질 작업본은 편집기로 열고, 새로 만들 때만 실행을 기다린다', async () => {
    const { task, stage, read } = await setup()
    const busy = () => { throw new Error('실행 결과를 먼저 처리해 주세요.') }
    const act = (request: Parameters<typeof actPixelTask>[1]) => actPixelTask(task, request, { pythonPath }, busy)
    await actPixelTask(task, { kind: 'prepare' }, { pythonPath })
    const { finalHash } = (await read()).pixel!
    await expect(act({ kind: 'edit', finalHash })).rejects.toThrow('실행 결과를 먼저 처리해 주세요.')
    expect(await stage(TOUCH).hasDraft()).toBe(false)
    await actPixelTask(task, { kind: 'edit', finalHash }, { pythonPath })
    const hand = await stage(TOUCH).readDraft()
    await act({ kind: 'edit', finalHash })
    expect(await stage(TOUCH).readDraft()).toEqual(hand)
  })

})
