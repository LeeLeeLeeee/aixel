import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { libraryPaths } from '../../src/core/library'
import { StageStore } from '../../src/core/stage'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { pixelDocument } from '../../src/core/stages/pictures'
import { stageAsset } from '../../src/core/stages/character'
import { latestBodyPlan } from '../../src/shared/bodyPlan'
import { createRunner } from '../../src/main/runner/runner'
import { stagesBridge } from '../../src/main/runner/service'
import {
  acceptPixelStage, addMannequin, addPartRig, appendDesignCandidates, confirmStage, createCharacter, listStages, openStage, parseScriptResult, pickCandidate, prepareStageRun, runPixelStage, skipClean
} from '../../src/core/stages'
import type { RunResult, RunStartRequest, RunView } from '../../src/shared/runs'
import { PIXEL_CHARACTER_BASE, type StageDef, type StageGraph, type StageTarget, type StageView } from '../../src/shared/stages'
import { CleanRulesCard } from '../../src/renderer/stage/Cards'
import {
  changedCellCount, cleanRules, cleanedWords, designPickWords, directionsRowShown, messageLine, motionButtonFor, nextStep, pictureSetWords, motionButton, nothingToCompare, showsJointComparison, stagePurpose, stageSituation, stageTraits
} from '../../src/renderer/stage/stageModel'
import { useStageChecks } from '../../src/renderer/stage/useStageChecks'
import { DARK, RED, tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

// W66b: the flows the person got stuck on while making 톨 (W66 user-findings, verify-v2).

const [DESIGN, PIXEL, CLEAN, TOUCH] = PIXEL_CHARACTER_BASE
const pythonPath = process.env.AIXEL_TEST_PYTHON
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '픽셀 변환' }

const hash = (view: StageView): string => {
  if (!view.draft) throw new Error('작업본이 없습니다')
  return view.draft.documentHash
}

/** A figure drawn on the character's 64×64 cells, as the direct design gives it. */
function figure(): Buffer {
  const image = blankImage(64, 64)
  for (let y = 4; y < 63; y++) for (let x = 20; x < 44; x++) setPixel(image, x, y, x === 20 || y === 62 || x === 43 ? DARK : RED)
  return encodePng(image)
}

async function pixelConfirmed(pixels?: ReturnType<typeof blankImage>) {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '톨', request: '오른쪽을 보는 소년', gameId: null })
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  const [candidate] = await appendDesignCandidates(target(DESIGN), [{ bytes: figure(), runId: 'design-run', tool: 'codex' }])
  await confirmStage(target(DESIGN), hash(await pickCandidate(target(DESIGN), candidate.id)))
  const prepared = await prepareStageRun({ target: target(PIXEL), worker: script, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
  const result = await runPixelStage(prepared, await tempDir())
  if (pixels) result.document = pixelDocument(pixels.width, pixels.height, [DARK, RED], await asset.blobs.put(encodePng(pixels), 'png'))
  await acceptPixelStage(prepared, result, 'pixel-1')
  const pixel = await confirmStage(target(PIXEL), hash(await openStage(target(PIXEL))))
  return { target, pixel }
}

describe('W66b U14 정리 없이 넘기기', () => {
  it.skipIf(!pythonPath)('픽셀 확정 판을 그대로 정리 판으로 확정하고 손질이 그 판에서 시작한다', async () => {
    const { target, pixel } = await pixelConfirmed()
    const clean = await skipClean(target(CLEAN))
    expect(clean.state).toBe('confirmed')
    expect(clean.versions).toHaveLength(1)
    expect(clean.versions[0].documentHash).toBe(pixel.versions[0].documentHash)
    expect(clean.versions[0].inputs).toMatchObject([{ stageId: PIXEL, version: 1 }])
    const touch = await openStage(target(TOUCH))
    expect(touch.draft?.startedFrom).toMatchObject({ stageId: CLEAN, version: 1 })
  }, 25_000)

  it.skipIf(!pythonPath)('정리 실행 결과에 고친 칸 수가 실리고 저장한 결과에서도 읽힌다', async () => {
    const { target } = await pixelConfirmed()
    const prepared = await prepareStageRun({ target: target(CLEAN), worker: script, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    const result = await runPixelStage(prepared, await tempDir())
    expect(result.cleaned).toMatchObject({ dots: expect.any(Number), outline: expect.any(Number), fragments: expect.any(Number) })
    expect(parseScriptResult(JSON.parse(JSON.stringify(result))).cleaned).toEqual(result.cleaned)
    expect(cleanedWords({ dots: 3, outline: 0, specks: 5 })).toBe('정리가 고친 칸: 떨어진 점 3 · 둘레와 색이 다른 칸 5')
    expect(cleanedWords({ dots: 0 })).toBe('정리가 고친 칸이 없습니다. 픽셀 판과 같습니다.')
  }, 25_000)

  it.skipIf(!pythonPath)('픽셀을 확정하기 전에는 넘기지 않는다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '톨', request: '소년', gameId: null })
    await expect(skipClean({ root: lib.root, assetId: asset.meta.assetId, stageId: CLEAN })).rejects.toThrow('픽셀을 먼저 확정해 주세요')
  })
})

it.skipIf(!pythonPath)('W66f 정리에서 바꾼 칸을 비교하고 받아들인 뒤 다시 열어도 확인한다', async () => {
  const pixels = blankImage(24, 32)
  for (let y = 12; y < 30; y++) for (let x = 8; x < 16; x++) setPixel(pixels, x, y, RED)
  setPixel(pixels, 4, 6, RED)
  const { target } = await pixelConfirmed(pixels)
  const clean = target(CLEAN)
  const makeRunner = () => createRunner({
    bridge: stagesBridge(async () => ({ pythonPath }), () => {}), keys: new KeyRing(), mcpUrl: async () => ''
  })
  const runner = makeRunner()
  const reopened = makeRunner()
  try {
    const started = await runner.start({ target: clean, worker: script, task: { kind: 'stage' }, seenDraftHash: null })
    if (!started.ok) throw new Error(started.error)
    const { runId } = started.run
    expect(await runner.settled(runId)).toMatchObject({ state: 'done', decision: 'waiting' })
    const pending = await runner.result(runId)
    if (!pending) throw new Error('결과가 없습니다')
    const review = pending.cleanupReview
    const candidate = review?.plan.candidates.find(({ cells }) => cells === '4,6,1')
    if (!review || !candidate) throw new Error('정리 후보가 없습니다')
    expect(pending.cleaned?.dots).toBe(0)
    const preview = await runner.previewCleanup({
      runId, previewRevision: review.previewRevision, overrides: { options: { [candidate.id]: candidate.options[0].id } }
    })
    if (!preview.ok) throw new Error(preview.error)
    const { aiHash, draftHash, cleaned, cleanedCells, cleanupReview } = preview.result
    expect(cleanedCells?.dots).toBe('4,6,1')
    expect(await runner.accept({ runId, aiHash, draftHash, picks: [], previewRevision: cleanupReview?.previewRevision })).toMatchObject({ ok: true })
    const current = await openStage(clean)
    await reopened.assetRuns(clean.root, clean.assetId)
    expect(await reopened.result(runId)).toMatchObject({ aiHash: hash(current), draftHash: hash(current), cleaned, cleanedCells })

    const resultPath = join(libraryPaths.asset(clean.root, clean.assetId), 'runs', runId, 'work', 'result.json')
    const saved = parseScriptResult(JSON.parse(await readFile(resultPath, 'utf8')))
    for (const legacyCells of [{ dots: [{ x: 4, y: 6 }] }, undefined]) {
      const legacy = JSON.stringify({ ...saved, cleanupReview: undefined, cleanedCells: legacyCells })
      await writeFile(resultPath, legacy)
      const legacyRunner = makeRunner()
      try {
        await legacyRunner.assetRuns(clean.root, clean.assetId)
        const loaded = await legacyRunner.result(runId)
        expect(loaded?.cleaned).toEqual(cleaned)
        expect(loaded?.cleanedCells).toEqual(legacyCells)
        expect(await readFile(resultPath, 'utf8')).toBe(legacy)
      } finally {
        await legacyRunner.stopAll('시험 끝')
      }
    }

    const asset = await stageAsset(clean)
    const stage = new StageStore<PixelDocument>(asset, CLEAN)
    const draft = await stage.readDraft()
    await stage.replaceDraft(draft.document, 'human', { inputs: [], startedFrom: null }, draft)
    expect((await reopened.result(runId))?.cleanedCells).toBeUndefined()
    expect(await reopened.result(runId, true)).toMatchObject({ cleaned, cleanedCells, cleanupReview })
    expect((await reopened.result(runId, true))?.beforePreview).toBeTruthy()
  } finally {
    await Promise.all([runner.stopAll('시험 끝'), reopened.stopAll('시험 끝')])
  }
}, 25_000)

it.skipIf(!pythonPath).each([512, 64])('%i px 정리 후보와 변경 좌표를 줄 구간으로 저장한다', async (size) => {
  const pixels = blankImage(size, size)
  for (let y = 0; y < size; y += 4) for (let x = 0; x < size; x += 4) setPixel(pixels, x, y, RED)
  // A connected body remains when the isolated dots are removed.
  setPixel(pixels, 1, 0, RED)
  const { target } = await pixelConfirmed(pixels)
  const clean = target(CLEAN)
  const runner = createRunner({
    bridge: stagesBridge(async () => ({ pythonPath }), () => {}), keys: new KeyRing(), mcpUrl: async () => ''
  })
  try {
    const started = await runner.start({ target: clean, worker: script, task: { kind: 'stage' }, seenDraftHash: null })
    if (!started.ok) throw new Error(started.error)
    const { runId } = started.run
    expect(await runner.settled(runId)).toMatchObject({ state: 'done', decision: 'waiting' })
    const pending = await runner.result(runId)
    const review = pending?.cleanupReview
    if (!pending || !review) throw new Error('정리 후보가 없습니다')
    const count = (size / 4) ** 2 - 1
    expect(pending.cleaned?.dots).toBe(0)
    expect(review.plan.candidates).toHaveLength(count)
    const options = Object.fromEntries(review.plan.candidates.map(({ id, options }) => [id, options[0].id]))
    const preview = await runner.previewCleanup({ runId, previewRevision: review.previewRevision, overrides: { options } })
    if (!preview.ok) throw new Error(preview.error)
    const work = join(libraryPaths.asset(clean.root, clean.assetId), 'runs', runId, 'work')
    const plan = await readFile(join(work, 'cleanup-plan.json'))
    const planCoordinates = review.plan.candidates.reduce((bytes, candidate) => bytes + candidate.cells.length +
      candidate.options.reduce((sum, option) => sum + option.cells.length, 0), 0)
    const [checks, result] = await Promise.all(['checks.json', 'result.json'].map(async (file) => {
      const bytes = await readFile(join(work, file))
      const data = JSON.parse(bytes.toString()) as RunResult
      const cells = data.cleanedCells ? Buffer.byteLength(JSON.stringify(data.cleanedCells, null, 2)
        .split('\n').map((line, i) => i === 0 ? line : `  ${line}`).join('\n')) : 0
      return { bytes: bytes.length, cells, data }
    }))
    expect(result.data.cleaned?.dots).toBe(count)
    console.info(`${size} px · ${count} dots · cleanup-plan.json ${plan.length} B (${planCoordinates} B coordinates) · checks.json ${checks.bytes} B (${checks.cells} B coordinates) · result.json ${result.bytes} B (${result.cells} B changed coordinates)`)
    expect(planCoordinates).toBeLessThan(count * 24)
    expect(checks.cells).toBe(0)
    expect(await readdir(work)).not.toContain('cleaned-cells.json')
    expect(result.cells).toBeGreaterThan(0)
    expect(result.cells).toBeLessThan(count * 12)
  } finally {
    await runner.stopAll('시험 끝')
  }
}, 25_000)

const def = (id: string, label: string, extra: Partial<StageDef> = {}): StageDef => ({
  id, label, branch: 'base', runner: 'script', inputs: [], candidates: false, editable: false, autoNext: null, ...extra
})
const characterGraph: StageGraph = { kind: 'character', method: 'pixel', stages: [] }
const stageView = (d: StageDef, extra: Partial<StageView> = {}): StageView => ({
  assetId: 'a1', def: d, state: 'review', blocked: 0, versions: [], draft: null, upstream: [], design: null, checks: null, proposals: [],
  activeRunId: null, confirmWhy: null, redoWhy: null, ...extra
})

describe('W66f 정리가 고친 칸', () => {
  it('고른 규칙의 칸만 표시하고 첫 칸을 확대한다', () => {
    const dots = [{ x: 1, y: 1 }]
    const closed = [{ x: 2, y: 2 }]
    const closedInside = [{ x: 3, y: 3 }]
    const rules = cleanRules({ dots: 1, closed: 1, closedInside: 1 }, { dots, closed, closedInside })
    const stage = stageView(def(CLEAN, '정리'))
    const traits = stageTraits(characterGraph, stage.def)
    const target = { root: '/lib', assetId: stage.assetId, stageId: CLEAN }
    function PickGap() {
      const checks = useStageChecks({
        stage, traits, firstRun: true, sameAsLatest: false, runs: [], target, busy: false,
        once: (job) => job(), setMessage: () => {}, overlaps: [], cleanup: rules
      })
      if (!checks.selected) checks.select('clean:closed')
      else {
        expect(checks.marks).toMatchObject([{ cell: closed[0], spans: [
          { ...closed[0], width: 1 }, { ...closedInside[0], width: 1 }
        ] }])
        expect(checks.zoom.cell).toEqual(closed[0])
        expect(checks.zoomable).toBe(true)
      }
      return createElement(CleanRulesCard, {
        rules, selected: checks.chosenCleanup, onSelect: checks.select, waiting: true, firstRun: true,
        skippable: true, onSettings: () => {}
      })
    }
    const markup = renderToStaticMarkup(createElement(PickGap))
    expect(markup).toContain('aria-pressed="true">외곽선 틈 메움 2칸')
    expect(markup).toContain('role="status">그림에 표시 중 · 외곽선 틈 메움 2칸')
    expect(markup).toContain('외곽선 정리 끄기 → 버리기 → 실행 · 정리 없이 넘기면 픽셀 판 사용')
    expect(markup).toContain('>검사 설정</button>')
  })

  it('지난 실행의 수는 그대로 보이고 칸 위치가 없다고 안내한다', () => {
    const rules = cleanRules({ outline: 3 })
    const markup = renderToStaticMarkup(createElement(CleanRulesCard, {
      rules, selected: rules[0], onSelect: () => {}, waiting: false, firstRun: false, skippable: true
    }))
    expect(markup).toContain('aria-pressed="true">두 겹 외곽선 3칸')
    expect(markup).toContain('role="status">고른 규칙 · 두 겹 외곽선 3칸')
    expect(markup).toContain('픽셀 위치 기록 없음')
    expect(markup).toContain('외곽선 정리 끄기 → 정리 다시 계산 · 바로 실행')
  })
})

describe('W66b U22 부위 확정 전에는 「동작」이 꺼져 있고 이유가 보인다', () => {
  it('보내는 단계에 확정 판이 없으면 단추 글이 무엇을 먼저 확정할지 말하고 꺼짐 이유를 준다', () => {
    expect(motionButton('부위', false)).toEqual({ label: '동작 · 부위 확정 뒤', why: '동작은 부위를 확정한 그림으로 만듭니다. 부위를 먼저 확정해 주세요.' })
    expect(motionButton('부위', true)).toEqual({ label: '동작', why: null })
  })
})

describe('W66b U18 같은 그림끼리면 비교 단추가 꺼진다', () => {
  it('캐릭터 그림이 비교 판과 다른 칸이 0개면 비교할 것이 없다', () => {
    expect(nothingToCompare(true, 0)).toBe(true)
    expect(nothingToCompare(true, 12)).toBe(false)
    // Still counting, or another kind (a prop's finish values may differ): the buttons stay.
    expect(nothingToCompare(true, undefined)).toBe(false)
    expect(nothingToCompare(false, 0)).toBe(false)
  })

  it('W67a 리뷰 1: 관절 그림은 그림이 같아도 관절이 다르면 견줄 수 있다', () => {
    const joints = (x: number) => ({ bones: [{ id: 'hip', parent: null, pivot: { x: 10, y: 20 } }, { id: 'knee', parent: 'hip', pivot: { x, y: 30 } }], ikEnds: [], tips: { knee: { x, y: 40 } } })
    expect(nothingToCompare(true, 0, joints(10), joints(10))).toBe(true)
    expect(nothingToCompare(true, 0, joints(11), joints(10))).toBe(false)
    // One side drawn with joints and the other without (작업본 against the 손질 input) is not the same picture.
    expect(nothingToCompare(true, 0, joints(10), null)).toBe(false)
    // The bones in another order are the same joints.
    const turned = joints(10)
    expect(nothingToCompare(true, 0, { ...turned, bones: [...turned.bones].reverse() }, joints(10))).toBe(true)
  })
})

describe('W66b L2 부위와 관절은 표시색을 빼고 그림 칸만 센다', () => {
  it('앞 단계와 견줄 때 부위와 관절은 그림만, 모형은 합성 그림의 차이를 센다', () => {
    expect(changedCellCount('06-parts', 'input', 0, 562)).toBe(0)
    expect(changedCellCount('05-joints', 'input', 3, 80)).toBe(3)
    expect(changedCellCount('mannequin', 'input', 0, 300)).toBe(300)
    expect(changedCellCount('04-touch', 'input', 5, 5)).toBe(5)
    expect(changedCellCount('06-parts', 'version', 0, 7)).toBe(7)
  })
})

describe('W66b U20 관절 결과 비교에 관절선이 보인다', () => {
  it('스크립트 결과도 관절 비교 자료가 있으면 양쪽에 관절을 그린다', () => {
    const joints = { jointComparison: { before: null, after: { bones: [] } } } as unknown as RunResult
    expect(showsJointComparison(true, joints, false)).toBe(true)
    expect(showsJointComparison(true, joints, true)).toBe(false)
    expect(showsJointComparison(false, joints, false)).toBe(false)
    expect(showsJointComparison(true, {} as RunResult, false)).toBe(false)
  })
})

describe('W66b At2-3 스크립트 실행 취소는 AI 작업본을 말하지 않는다', () => {
  it('앱 스크립트 실행을 취소하면 작업본이 그대로라고만 한다', () => {
    const stage = stageView(def('02-pixel', '픽셀'), { draft: { documentHash: 'd1', startedFrom: null, changedCells: 0, preview: null } })
    const canceled = {
      runId: 'r1', number: 26, target: { root: '/lib', assetId: 'a1', stageId: '02-pixel' }, task: { kind: 'stage' },
      worker: { type: 'app', job: 'script', name: '픽셀' }, state: 'canceled', stopping: false, ahead: null,
      queuedAt: '2026-12-13T00:00:00Z', startedAt: '2026-12-13T00:00:01Z', endedAt: '2026-12-13T00:00:02Z',
      progress: { done: null, total: null, lastLine: '', lastLineAt: null }, message: null, failure: null, cancelReason: null,
      decision: null, baseHash: 'd1', refused: [], lateResultRefused: false
    } as unknown as RunView
    const s = stageSituation(stage, characterGraph, [stage], [canceled], new Map())
    expect(messageLine(s, null, [canceled])).toBe('실행 26을 취소했습니다. 작업본은 그대로입니다.')
  })
})

describe('W66b U17·U19 단계마다 할 일 맨 위에 목적과 넘어가는 조건이 있다', () => {
  it('픽셀부터 부위까지 한 문장씩, 픽셀과 정리는 직접 고치는 곳이 손질이라고 말한다', () => {
    const purpose = (id: string) => stagePurpose(stageTraits(characterGraph, def(id, id)), id)
    for (const id of ['02-pixel', '03-clean', '04-touch', 'mannequin', '05-joints', '06-parts']) expect(purpose(id)).toBeTruthy()
    expect(purpose('02-pixel')).toContain('픽셀은 손질에서 직접 고칩니다')
    expect(purpose('03-clean')).toContain('정리 없이 넘기기')
    expect(purpose('mannequin')).toContain('맞으면 확정')
    expect(stagePurpose(stageTraits({ ...characterGraph, kind: 'item' }, def('02-pixel', '픽셀')), '02-pixel')).toBeNull()
  })

  it('W67a 리뷰 4: 밑바탕으로 받은 손질은 그때 있는 「편집기에서 따라 칠하기」를 가리킨다', () => {
    const traits = stageTraits(characterGraph, def('04-touch', '손질'))
    expect(stagePurpose(traits, '04-touch')).toContain('「직접 고치기」')
    expect(stagePurpose(traits, '04-touch', true)).toContain('「편집기에서 따라 칠하기」')
    expect(stagePurpose(traits, '04-touch', true)).not.toContain('「직접 고치기」')
  })
})

describe('W66b U17·U19 픽셀부터 부위까지 할 일', () => {
  const idle = { result: null, resultError: null, jointsRun: null, renderEmpty: false, underlaid: null }
  const draft = { documentHash: 'd1', startedFrom: null, changedCells: 0, preview: null }

  it('픽셀부터 부위까지 작업본을 확정하고 다음 단계로 간다. 그림 편집은 손질부터 연다', () => {
    const stages = [
      stageView(def(PIXEL, '픽셀'), { draft }),
      stageView(def(CLEAN, '정리'), { draft }),
      stageView(def(TOUCH, '손질', { runner: 'human', editable: true }), { draft }),
      stageView(def('mannequin', '모형', { editable: true }), { draft }),
      stageView(def('05-joints', '관절', { editable: true }), { draft }),
      stageView(def('06-parts', '부위', { editable: true }), { draft })
    ]
    for (const [i, stage] of stages.entries()) {
      const input = { ...idle, canEdit: stage.def.editable }
      const situation = stageSituation(stage, characterGraph, stages, [], new Map())
      expect(nextStep(situation, input)).toEqual({ kind: 'confirm', justTaken: null, primary: true, edit: stage.def.editable })
      expect(situation.following).toBe(stages[i + 1] ?? null)
    }
    const [pixel] = stages
    expect(nextStep(stageSituation(pixel, { ...characterGraph, kind: 'item' }, stages, [], new Map()), { ...idle, canEdit: false })).toBeNull()
  })

  it('밑바탕을 받으면 손질의 다음 동작이 받은 그림을 따라 칠하기로 바뀐다', () => {
    const touch = stageView(def(TOUCH, '손질', { runner: 'human', editable: true }), { draft })
    const underlaid: RunView = {
      runId: 'underlay', number: 1, target: { root: '/lib', assetId: 'a1', stageId: TOUCH },
      task: { kind: 'redo', redo: { kind: 'reason', reason: '그림 수정' } },
      worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } },
      state: 'done', decision: 'accepted', stopping: false, ahead: null, queuedAt: '', startedAt: null, endedAt: null,
      progress: { done: null, total: null, lastLine: '', lastLineAt: null }, message: null, failure: null,
      cancelReason: null, baseHash: 'd1', refused: [], lateResultRefused: false
    }
    const situation = stageSituation(touch, characterGraph, [touch], [], new Map())
    expect(nextStep(situation, { ...idle, canEdit: true })).toMatchObject({ kind: 'confirm', edit: true })
    expect(nextStep(situation, { ...idle, canEdit: true, underlaid })).toEqual({ kind: 'underlay', run: underlaid, primary: true, edit: true })
  })
})

describe('W66b T2-a 옆모습 캐릭터에는 방향 그림 더하기 줄을 그리지 않는다', () => {
  it('더할 세트가 없고 막힌 이유가 모두 캐릭터 시점이면 숨기고, 모형으로 풀 수 있는 이유는 남긴다', () => {
    expect(directionsRowShown([], [{ why: '옆모습 캐릭터는 방향 세트를 쓰지 않습니다' }, { why: '옆모습 캐릭터는 방향 세트를 쓰지 않습니다' }])).toBe(false)
    expect(directionsRowShown([], [{ why: '탑다운 캐릭터는 탑다운 세트만 씁니다' }])).toBe(false)
    expect(directionsRowShown([], [{ why: '쿼터뷰의 부위 캐릭터는 모형 단계가 있어야 방향 세트를 붙일 수 있습니다' }])).toBe(true)
    expect(directionsRowShown(['top'], [])).toBe(true)
  })
})

describe('W66b T3-a 확정한 시안을 다시 고르면 확정으로 돌아간다', () => {
  it('다른 시안을 골라 생긴 작업본은 확정한 시안을 다시 고르면 없어지고 상태가 확정이 된다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '톨', request: '소년', gameId: null })
    const design: StageTarget = { root: lib.root, assetId: asset.meta.assetId, stageId: DESIGN }
    // Both 시안 came before 확정; a 시안 added after 확정 keeps the stage at 확인 필요 by design (a new 시안 to judge).
    const [first, second] = await appendDesignCandidates(design, [
      { bytes: figure(), runId: 'design-run', tool: 'codex' }, { bytes: figure(), runId: 'design-run', tool: 'codex' }
    ])
    await confirmStage(design, hash(await pickCandidate(design, first.id)))
    expect((await pickCandidate(design, second.id)).state).toBe('review')
    const back = await pickCandidate(design, first.id)
    expect(back.state).toBe('confirmed')
    expect(back.design?.pickedId).toBe(first.id)
    expect(back.draft?.documentHash ?? back.versions[0].documentHash).toBe(back.versions[0].documentHash)
  })

  it('리뷰 7: 확정 뒤 새로 받은 시안을 보고 확정한 시안으로 돌아와도 확정이 되고, 그 뒤 새 시안이 오면 다시 확인 필요', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '톨', request: '소년', gameId: null })
    const design: StageTarget = { root: lib.root, assetId: asset.meta.assetId, stageId: DESIGN }
    const [first] = await appendDesignCandidates(design, [{ bytes: figure(), runId: 'design-run', tool: 'codex' }])
    await confirmStage(design, hash(await pickCandidate(design, first.id)))
    const [second] = await appendDesignCandidates(design, [{ bytes: figure(), fromCandidate: first.id }])
    expect((await pickCandidate(design, second.id)).state).toBe('review')
    const back = await pickCandidate(design, first.id)
    expect(back.state).toBe('confirmed')
    expect(back.versions).toHaveLength(1)
    await appendDesignCandidates(design, [{ bytes: figure(), fromCandidate: first.id }])
    expect((await openStage(design)).state).toBe('review')
  })

  it('확정과 다른 시안만 골라 둔 작업본은 무엇을 할지 글로 말한다', () => {
    expect(designPickWords(2, 1)).toBe('취소하려면 확정한 시안 1 다시 선택')
    expect(designPickWords(1, 1)).toBeNull()
    expect(designPickWords(2, null)).toBeNull()
  })
})

describe('W66b At1-8 가져온 그림 세트의 작업본 글', () => {
  it('빈 그림에서 시작 대신 가져온 방향과 컷 수를 말한다', () => {
    expect(pictureSetWords({ pictureSetSize: { directions: 1, cuts: 2 } })).toBe('가져온 그림 · 방향 1 · 컷 2장')
    expect(pictureSetWords({})).toBe('가져온 그림')
  })
})

describe('W66b 리뷰 4·5 정리를 건너뛰어도 손질의 막는 검사가 남는다', () => {
  it.skipIf(!pythonPath)('정리 결과를 기다리는 중 건너뛰고 손질에서 가장자리를 칠하면 투명 여백 검사가 확정을 막는다', async () => {
    const { target } = await pixelConfirmed()
    // The 정리 run is done and its result waits (not taken in), as after 픽셀 확정 queues it.
    const clean = await prepareStageRun({ target: target(CLEAN), worker: script, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    await runPixelStage(clean, await tempDir())
    await skipClean(target(CLEAN))
    const touch = await openStage(target(TOUCH))
    expect(touch.checks?.checks.find(({ id }) => id === 'padding')).toMatchObject({ ok: true })
    const store = new StageStore<PixelDocument>(await stageAsset(target(TOUCH)), TOUCH)
    const edge: CellsChange = { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x: 0, y: 0, before: null, after: RED }] }
    await store.saveEdit({ author: 'human', reason: '가장자리', baseHash: hash(touch), changes: [edge] })
    const edited = await openStage(target(TOUCH))
    expect(edited.checks?.checks.find(({ id }) => id === 'padding')).toMatchObject({ ok: false, level: 'block' })
    await expect(confirmStage(target(TOUCH), hash(edited))).rejects.toThrow()
  }, 25_000)

  it.skipIf(!pythonPath)('같은 픽셀 판으로 한 번 더 건너뛰어도 오류 없이 확정 상태로 남는다', async () => {
    const { target } = await pixelConfirmed()
    const first = await skipClean(target(CLEAN))
    const again = await skipClean(target(CLEAN))
    expect(again.state).toBe('confirmed')
    expect(again.versions).toEqual(first.versions)
  }, 25_000)
})

describe('W66b 리뷰 2 손질 확정 뒤 부위 리그를 더하면 부위 확정 전까지 동작이 꺼진다', () => {
  it('부위 리그가 생기면 동작은 부위 확정 판을 기다린다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '톨', request: '오른쪽을 보는 소년', gameId: null })
    const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    await touch.createDraft(pixelDocument(64, 64, [RED, DARK], await asset.blobs.put(figure(), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    const labelsOf = (stages: StageView[]) => new Map(stages.map(({ def }) => [def.id, def.label]))
    const before = await listStages(target(TOUCH))
    expect(motionButtonFor(before.stages, labelsOf(before.stages))).toEqual({ label: '동작', why: null })

    const body = latestBodyPlan('humanoid')!
    await addMannequin(target(TOUCH), { id: body.id, version: body.version })
    await addPartRig(target(TOUCH))
    const after = await listStages(target(TOUCH))
    expect(after.graph.stages.map(({ id }) => id)).toContain('06-parts')
    // The bundle still goes from 손질 until the first 부위 판, so the stage the game gets was not the right test.
    expect(after.graph.exportStage ?? TOUCH).toBe(TOUCH)
    expect(motionButtonFor(after.stages, labelsOf(after.stages))).toMatchObject({ label: '동작 · 부위 확정 뒤', why: expect.stringContaining('부위를 먼저 확정') })
  })
})
