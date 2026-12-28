import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { RunResult, RunView } from '../../src/shared/runs'
import { SCENE_METHOD } from '../../src/shared/scene'
import type { StageDef, StageGraph, StageView } from '../../src/shared/stages'
import { AiNote } from '../../src/renderer/stage/AiNote'
import { ResultCard } from '../../src/renderer/stage/Cards'
import { confirmText, messageLine, nextStep, stageSituation, stageTraits, titleLine, type NextStepInput } from '../../src/renderer/stage/stageModel'
import { lastStoppedRun } from '../../src/renderer/stage/words'

// M22 R1: the stage screen's judgement, moved out of StageBody unchanged. Each expected value is what the screen
// showed before the move (tests/e2e/stageSnapshot.spec.ts holds the screen itself).

const def = (id: string, label: string, extra: Partial<StageDef> = {}): StageDef => ({
  id, label, branch: 'base', runner: 'ai', inputs: [], candidates: false, editable: false, autoNext: null, ...extra
})
const DESIGN = def('01-design', '디자인', { candidates: true })
const PIXEL = def('02-pixel', '픽셀', { runner: 'script', inputs: ['01-design'], autoNext: '03-clean' })
const TOUCH = def('04-touch', '손질', { runner: 'human', inputs: ['03-clean'], editable: true })
const JOINTS = def('05-joints', '관절', { runner: 'script', inputs: ['04-touch'] })
const PARTS = def('06-parts', '부위', { runner: 'script', inputs: ['05-joints'] })
const RENDER = def('04-render', '렌더', { runner: 'script', inputs: ['03-camera'] })

const graph = (extra: Partial<StageGraph> = {}): StageGraph => ({ kind: 'character', method: 'pixel', stages: [], ...extra })
const version = (n: number, extra: Partial<StageView['versions'][number]> = {}): StageView['versions'][number] => ({
  version: n, inputs: [], runId: null, committedAt: '2026-12-08T00:00:00Z', documentHash: `h${n}`, candidateId: null, exported: false, preview: null, ...extra
})
const draft = (hash: string, extra: Partial<NonNullable<StageView['draft']>> = {}): StageView['draft'] => ({
  documentHash: hash, startedFrom: null, changedCells: 0, preview: null, ...extra
})
function view(d: StageDef, extra: Partial<StageView> = {}): StageView {
  return {
    assetId: 'a1', def: d, state: 'empty', blocked: 0, versions: [], draft: null, upstream: [], design: null, checks: null, proposals: [],
    activeRunId: null, confirmWhy: null, redoWhy: null, ...extra
  }
}
function run(extra: Partial<RunView> = {}): RunView {
  return {
    runId: 'r1', number: 7, target: { root: '/lib', assetId: 'a1', stageId: '04-touch' }, task: { kind: 'redo', redo: { kind: 'reason', reason: '어둡게' } },
    worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }, state: 'running', stopping: false, ahead: null,
    queuedAt: '2026-12-08T00:00:00Z', startedAt: '2026-12-08T00:00:01Z', endedAt: null,
    progress: { done: null, total: null, lastLine: '', lastLineAt: null }, message: null, failure: null, cancelReason: null,
    decision: null, baseHash: 'd1', refused: [], lateResultRefused: false, ...extra
  }
}
const labels = new Map([['03-clean', '정리'], ['04-touch', '손질'], ['05-joints', '관절']])
const none: NextStepInput = { result: null, resultError: null, jointsRun: null, renderEmpty: false, underlaid: null, canEdit: true }
/** A result as the screen reads it; only the fields nextStep looks at. */
const result = (extra: Partial<RunResult> = {}): RunResult => ({ finish: undefined, rig: undefined, ...extra }) as unknown as RunResult

const situation = (stage: StageView, runs: RunView[] = [], g: StageGraph = graph(), stages: StageView[] = [stage]) =>
  stageSituation(stage, g, stages, runs, labels)

it('clears a Codex failure once the person confirms a newer stage version', () => {
  const failed = run({ state: 'failed', endedAt: '2026-12-08T00:00:05Z', failure: { code: 'unknown', reason: '모델 용량 부족', detail: null, codexIssue: 'modelCapacity' } })
  const before = view(TOUCH, { versions: [version(1)], draft: draft('new') })
  const after = view(TOUCH, { versions: [version(1), version(2, { committedAt: '2026-12-08T00:00:10Z' })] })
  expect(lastStoppedRun(before, [failed])).toBe(failed)
  expect(lastStoppedRun(after, [failed])).toBeNull()
})

it('shows how to retry a joint conflict when there are no pixels to take', () => {
  const noop = (): void => {}
  const html = renderToStaticMarkup(createElement(ResultCard, {
    run: run({ state: 'done', decision: 'waiting' }), scope: '관절', error: null, onReload: noop,
    result: {
      runId: 'r1', canTakeUnderlay: false, aiHash: 'ai', draftHash: 'draft', aiCells: [], mineCount: 0, overlaps: [],
      outsidePainted: [], candidateIds: [], edits: [], beforePreview: null, afterPreview: null,
      rig: { summary: '관절 변경', blocked: '손으로 관절을 고쳤습니다.' }
    },
    keep: new Map(), onKeep: noop, onKeepAll: noop, picksMissing: 0, busy: false,
    onAccept: noop, onUnderlay: noop, onDiscard: noop, painted: false
  }))
  expect(html).toContain('받을 픽셀 없음 · 버리기 → 다시 실행')
  expect(html).toMatch(/<button [^>]*disabled="">픽셀만 받기<\/button>/)
  expect(html).toMatch(/<button type="button" class="btn">버리기<\/button>/)
})

describe('stageTraits', () => {
  it('reads the stage kinds once from the graph and the stage id', () => {
    expect(stageTraits(graph(), PIXEL)).toMatchObject({ pixel02: true, character: true, exportStage: false })
    expect(stageTraits(graph({ kind: 'item' }), PIXEL)).toMatchObject({ pixel02: true })
    expect(stageTraits(graph({ kind: 'material' }), PIXEL)).toMatchObject({ pixel02: true })
    expect(stageTraits(graph(), TOUCH)).toMatchObject({ touch: true, exportStage: true })
    expect(stageTraits(graph({ exportStage: '06-parts' }), TOUCH).exportStage).toBe(false)
    expect(stageTraits(graph({ exportStage: '06-parts' }), PARTS)).toMatchObject({ parts: true, exportStage: true })
    expect(stageTraits(graph({ aiJoints: true }), JOINTS)).toMatchObject({ joints: true, aiJoints: true, jointsFromModel: false })
    expect(stageTraits(graph(), def('05-joints', '관절', { inputs: ['04-touch', 'mannequin'] })).jointsFromModel).toBe(true)
    expect(stageTraits(graph({ method: SCENE_METHOD }), RENDER)).toMatchObject({ scene: true, sceneRender: true, sceneRenderStage: true })
    expect(stageTraits(graph({ method: 'paint' }), DESIGN)).toMatchObject({ paint: true, paintDesign: true })
  })
})

describe('stage situation and next step', () => {
  it('a draft not yet confirmed: the to-do is 확정, orange, with 직접 고치기', () => {
    const s = situation(view(TOUCH, { state: 'review', draft: draft('d1') }))
    expect(s.confirmable).toBe(true)
    expect(titleLine(s)).toBe('작업본 · 빈 그림에서 시작 · 다음 1판')
    expect(confirmText(s, '')).toBe('손질 1판')
    expect(nextStep(s, none)).toEqual({ kind: 'confirm', justTaken: null, primary: true, edit: true })
    expect(nextStep(s, { ...none, canEdit: false })).toMatchObject({ kind: 'confirm', edit: false })
  })

  it('review 2: a check run going beside a confirmable draft keeps the confirm step', () => {
    const check = run({ task: { kind: 'check', question: '검토' } })
    const s = situation(view(TOUCH, { state: 'working', draft: draft('d1'), activeRunId: 'r1' }), [check])
    expect([s.going, s.sideRun, s.confirmable]).toEqual([true, true, true])
    expect(nextStep(s, none)).toMatchObject({ kind: 'confirm', primary: true })
  })

  it('review 2: a new run going on a confirmed version is the running step, not orange', () => {
    const stage = view(TOUCH, { state: 'working', versions: [version(1)], draft: draft('d2', { startedFrom: { assetId: 'a1', stageId: '04-touch', version: 1, hash: 'h1' } }), activeRunId: 'r1' })
    const s = situation(stage, [run()])
    expect([s.going, s.sideRun, s.confirmable]).toEqual([true, false, false])
    expect(titleLine(s)).toBe('작업본 · 1판에서 이어 고침 · 다음 2판')
    expect(messageLine(s, null, [run()])).toBe('실행 7 · Codex · AI 작업본 편집 중 · 내 작업본 편집 가능')
    expect(nextStep(s, none)).toMatchObject({ kind: 'running', primary: false, edit: false })
  })

  it('a waiting result: 받아들이기 is orange only when it can be taken here', () => {
    const waiting = run({ state: 'done', decision: 'waiting' })
    const s = situation(view(TOUCH, { state: 'review', draft: draft('d1'), activeRunId: 'r1' }), [waiting])
    expect(nextStep(s, { ...none, result: result() })).toMatchObject({ kind: 'review', plain: true, primary: true })
    expect(nextStep(s, { ...none, result: result({ rig: { summary: '', blocked: '부위가 막힘' } }) })).toMatchObject({ kind: 'review', plain: false, primary: false })
    expect(nextStep(s, { ...none, result: result(), resultError: '읽지 못함' })).toMatchObject({ plain: false })
    // Before the result is read the step waits too, without an orange button.
    expect(nextStep(s, none)).toMatchObject({ kind: 'review', plain: false })
  })

  it('the order: a waiting result comes before 앞 단계가 바뀜, which comes before 확정', () => {
    const upstream = [{ stageId: '03-clean', used: { assetId: 'a1', stageId: '03-clean', version: 1, hash: 'c1' }, latest: { assetId: 'a1', stageId: '03-clean', version: 2, hash: 'c2' }, changedCells: [] }]
    const changed = view(TOUCH, { state: 'upstream-changed', draft: draft('d1'), upstream })
    expect(nextStep(situation(changed), none)).toMatchObject({ kind: 'upstream', primary: false })
    const waiting = run({ state: 'done', decision: 'waiting' })
    expect(nextStep(situation({ ...changed, activeRunId: 'r1' }, [waiting]), { ...none, result: result() })).toMatchObject({ kind: 'review' })
    expect(situation(changed).upstreamShown).toBe(true)
    expect(situation({ ...changed, activeRunId: 'r1' }, [waiting]).upstreamShown).toBe(false)
  })

  it('a confirmed export stage: 게임에 보내기, then 다음 단계로 when one follows', () => {
    const fresh = view(TOUCH, { state: 'confirmed', versions: [version(1)], draft: draft('h1') })
    expect(nextStep(situation(fresh), none)).toMatchObject({ kind: 'send', sent: undefined, primary: true })
    const sent = view(TOUCH, { state: 'confirmed', versions: [version(1, { exportVersion: 2 })], draft: draft('h1') })
    expect(nextStep(situation(sent), none)).toMatchObject({ kind: 'send', sent: 2, primary: false })
    expect(nextStep(situation(sent, [], graph(), [sent, view(JOINTS)]), none)).toMatchObject({ kind: 'send', primary: true })
  })

  it('2판 2-3: the last stage of a character with no confirmed motion leads to 동작 만들기, not 게임에 보내기', () => {
    const parts = view(PARTS, { state: 'confirmed', versions: [version(1)], draft: draft('h1') })
    const g = graph({ exportStage: '06-parts' })
    expect(nextStep(situation(parts, [], g), { ...none, hasMotion: false })).toMatchObject({ kind: 'send', motionFirst: true, primary: true })
    expect(nextStep(situation(parts, [], g), { ...none, hasMotion: true })).toMatchObject({ kind: 'send', motionFirst: false })
    // While the motion list is read, the step stays as it was.
    expect(nextStep(situation(parts, [], g), none)).toMatchObject({ kind: 'send', motionFirst: false })
    const sent = view(PARTS, { state: 'confirmed', versions: [version(1, { exportVersion: 1 })], draft: draft('h1') })
    expect(nextStep(situation(sent, [], g), { ...none, hasMotion: false })).toMatchObject({ kind: 'send', motionFirst: true, primary: true })
  })

  it('a confirmed stage that is not sent from: 다음 단계로, never orange on 렌더', () => {
    const joints = view(JOINTS, { state: 'confirmed', versions: [version(1)], draft: draft('h1') })
    expect(nextStep(situation(joints, [], graph(), [joints, view(PARTS)]), none)).toMatchObject({ kind: 'confirmed', primary: true })
    expect(nextStep(situation(joints), none)).toMatchObject({ kind: 'confirmed', primary: false })
    const render = view(RENDER, { state: 'confirmed', versions: [version(1)], draft: draft('h1') })
    expect(nextStep(situation(render, [], graph({ method: SCENE_METHOD }), [render, view(JOINTS)]), none)).toMatchObject({ kind: 'confirmed', renderDone: true, primary: false })
  })

  it('first runs, 시안, joints, render and underlay steps', () => {
    expect(nextStep(situation(view(DESIGN)), none)).toMatchObject({ kind: 'first-run', primary: true })
    const candidates = { candidates: [{ id: 'c1', number: 1 }], pickedId: null } as unknown as StageView['design']
    const design = view(DESIGN, { state: 'review', design: candidates })
    expect(titleLine(situation(design))).toBe('시안 1장 · 다음 1판')
    expect(nextStep(situation(design), none)).toMatchObject({ kind: 'pick-candidate', primary: false })
    const joints = view(JOINTS, { state: 'review', draft: draft('d1') })
    expect(nextStep(situation(joints, [], graph({ aiJoints: true })), none)).toMatchObject({ kind: 'place-joints', primary: true, edit: true })
    const placed = run({ state: 'done', decision: 'accepted', target: { root: '/lib', assetId: 'a1', stageId: '05-joints' } })
    expect(nextStep(situation(joints, [], graph({ aiJoints: true })), { ...none, jointsRun: placed })).toEqual({ kind: 'confirm', justTaken: placed, primary: true, edit: true })
    const render = view(RENDER, { state: 'empty' })
    expect(nextStep(situation(render, [], graph({ method: SCENE_METHOD })), { ...none, renderEmpty: true })).toMatchObject({ kind: 'render', primary: true })
    const taken = run({ state: 'done', decision: 'accepted' })
    expect(nextStep(situation(view(TOUCH, { draft: draft('d1') })), { ...none, underlaid: taken })).toMatchObject({ kind: 'underlay', primary: true, edit: true })
    expect(nextStep(situation(view(TOUCH, { draft: draft('d1') })), { ...none, underlaid: taken, canEdit: false })).toMatchObject({ kind: 'confirm' })
  })

  it('no to-do step for other kinds, a held asset or a picture set', () => {
    const stage = view(TOUCH, { state: 'review', draft: draft('d1') })
    expect(nextStep(situation(stage, [], graph({ kind: 'item' })), none)).toBeNull()
    expect(nextStep(situation({ ...stage, heldWhy: '옮기는 중' }), none)).toBeNull()
    expect(nextStep(situation(stage, [], graph({ method: 'picture-set' })), none)).toBeNull()
  })

  it('messages: a queued run, then a canceled one', () => {
    const queued = run({ state: 'queued', ahead: 2 })
    const stage = view(TOUCH, { draft: draft('d1'), activeRunId: 'r1' })
    expect(messageLine(situation(stage, [queued]), null, [queued])).toBe('실행 7 · Codex · 앞에 기다리는 실행 2개')
    expect(messageLine(situation(stage, [queued]), '보냈습니다', [queued])).toBe('보냈습니다')
    const canceled = run({ state: 'canceled', endedAt: '2026-12-08T00:00:09Z' })
    expect(messageLine(situation(view(TOUCH, { draft: draft('d1') }), [canceled]), null, [canceled]))
      .toBe('실행 7을 취소했습니다 · 작업본은 그대로입니다. AI가 만들던 결과는 버리고 기록만 남겼습니다.')
  })
})

describe('W60l 리뷰 고침: 이어 만들기 질문과 「다시 시작」 실행', () => {
  const DIRECTIONS = def('07-directions', '방향 그림', { runner: 'ai', inputs: ['06-parts'] })
  it('방향 그림이 도착하면 작업본이 없어도 그림 받기로 표시한다', () => {
    const waiting = run({ state: 'done', decision: 'waiting' })
    expect(titleLine(situation(view(DIRECTIONS, { state: 'review', activeRunId: 'r1' }), [waiting]))).toBe('그림 받기')
  })
  it('리뷰 6: 「다시 시작」 뒤 할 일의 「실행」은 관절과 부위에만 둡니다(방향 그림은 다시 요청 칸에서 방향을 골라 실행)', () => {
    const pending = (d: StageDef) => situation(view(d, { state: 'confirmed', versions: [version(1)], draft: draft('d2'), restartPending: true }))
    expect(nextStep(pending(JOINTS), none)).toMatchObject({ kind: 'restart-run' })
    expect(nextStep(pending(DIRECTIONS), none)?.kind).not.toBe('restart-run')
  })
  it('리뷰 5: 이어 만들기가 이 단계에서 물은 것이 남아 있으면 카드를 그대로 보입니다', () => {
    const s = situation(view(JOINTS, { state: 'review', versions: [version(1)], draft: draft('d2') }))
    expect(nextStep(s, { ...none, rigChain: ['05-joints', '06-parts'] })?.kind).not.toBe('rig-chain')
    expect(nextStep(s, { ...none, rigChain: ['05-joints', '06-parts'], rigChainAsked: '05-joints' })).toMatchObject({ kind: 'rig-chain', primary: true })
  })
})

describe('끝 확인 1: 다시 요청한 결과가 지난 판과 같을 때', () => {
  it('작업본이 마지막 판과 같은 「검토」 상태여도 할 일이 비지 않습니다', () => {
    const s = situation(view(JOINTS, { state: 'review', versions: [version(3)], draft: draft('h3', { matchesLatest: true }) }))
    expect(nextStep(s, none)).toMatchObject({ kind: 'confirmed' })
  })
})

it('AI가 남긴 말에서 단계 번호와 파일 경로를 걷어 내고 표를 접어 보여 준다', () => {
  const note = '04 그림과 겹칩니다. `out/candidate-1.png` 저장 완료.\n\n| 부위 | 이유 |\n|---|---|\n| 머리 | 02·04 그림에 맞춤 |'
  const waiting = run({ state: 'done', decision: 'waiting', message: note })
  const stage = view(TOUCH, { state: 'review', draft: draft('d1'), activeRunId: 'r1' })
  const text = messageLine(situation(stage, [waiting]), null, [waiting])
  const html = renderToStaticMarkup(createElement(AiNote, { text }))
  expect(html).toContain('손질 그림과 겹칩니다. 시안 1 저장 완료.')
  expect(html).toContain('<details class="ai-note-table"><summary>표 보기</summary><table>')
  expect(html).toContain('<td>머리</td><td>픽셀과 손질 그림에 맞춤</td>')
  expect(html).not.toMatch(/04|candidate-1|\|---|details open/)
  expect(waiting.message).toBe(note)
})

it('리뷰 checks: 단계 이름 표와 여러 언어 및 확장자의 경로를 화면에 맞춘다', () => {
  const note = '01 디자인, 02 픽셀, 03 정리, 04 손질, 05 관절, 06 부위, 07 방향, 08-parts-ne, 08 부위, 05 마무리, 06 움직임에서 1.25초 동안 05칸 비교. /Users/user/그림/결과.png, ./시안/모형.avif, `out/새 폴더/결과 (1).blend`, C:\\그림\\결과.aseprite, /새 폴더/결과.tiff, 결과.psd 확인.'
  const waiting = run({ state: 'done', decision: 'waiting', message: note })
  const stage = view(TOUCH, { state: 'review', draft: draft('d1'), activeRunId: 'r1' })
  const s = stageSituation(stage, graph(), [stage], [waiting], new Map([['08-parts-ne', '부위(오른쪽 위)']]))
  expect(messageLine(s, null, [waiting])).toContain(
    '디자인, 픽셀, 정리, 손질, 관절, 부위, 방향, 부위(오른쪽 위), 부위, 마무리, 움직임에서 1.25초 동안 05칸 비교. 파일, 파일, 파일, 파일, 파일, 파일 확인.'
  )
  expect(waiting.message).toBe(note)
})

it.each(['waiting', 'accepted'] as const)('리뷰 checks: %s 상태에서도 답변 첫 줄의 표를 접어 보여 준다', (decision) => {
  const note = '| 부위 | 이유 |\n|---|---|\n| 머리 | 그림에 맞춤 |'
  const done = run({ state: 'done', decision, message: note })
  const stage = decision === 'waiting' ? view(TOUCH, { state: 'review', draft: draft('d1'), activeRunId: 'r1' })
    : view(TOUCH, { state: 'confirmed', versions: [version(1, { runId: 'r1' })] })
  const text = messageLine(situation(stage, [done]), null, [done])
  const html = renderToStaticMarkup(createElement(AiNote, { text }))
  expect(html).toContain('<summary>표 보기</summary>')
  expect(html).toContain('<td>머리</td><td>그림에 맞춤</td>')
})
