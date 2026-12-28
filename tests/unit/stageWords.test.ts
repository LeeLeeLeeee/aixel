import { describe, expect, it } from 'vitest'
import { sentSuccess, sentText } from '../../src/shared/api'
import { wordJosa, wordRo } from '../../src/shared/korean'
import { calculatesItemPoses, type OverlapCell, type RunView } from '../../src/shared/runs'
import type { StageDef, StageView } from '../../src/shared/stages'
import type { KindPanelView } from '../../src/shared/kinds'
import {
  canConfirmProp, lastResponseText, propCheckText, propNoticeText,
  assetStatus, brushCells, filterCounts, firstTask, frameTimeChange, josa, motionConfirmedText, nameFromRequest, overlapPicks, paintWaitsFor, poseCuts, queueText, redoBlock, redoTask, ro, scopeText, stageChip, takesCuts, takesInputVersion,
  todoOrder, workerFor, workerScope, type RedoForm
} from '../../src/renderer/stage/words'

const def = (id: string, label: string, extra: Partial<StageDef> = {}): StageDef => ({
  id, label, branch: 'base', runner: 'ai', inputs: [], candidates: false, editable: false, autoNext: null, ...extra
})
const DESIGN = def('01-design', '디자인', { candidates: true })
const PIXEL = def('02-pixel', '픽셀', { runner: 'script', inputs: ['01-design'], autoNext: '03-clean' })
const CLEAN = def('03-clean', '정리', { runner: 'script', inputs: ['02-pixel'] })
const TOUCH = def('04-touch', '손질', { runner: 'human', inputs: ['03-clean'], editable: true })

it('labels the top bar count for AI and app runs together', () => {
  expect(queueText(3, 1)).toBe('실행 3개 도는 중 · 1개 기다림')
  expect(queueText(0, 0)).toBe('실행 없음')
})

const version = (n: number): StageView['versions'][number] => ({
  version: n, inputs: [], runId: null, committedAt: '2026-12-08T00:00:00Z', documentHash: `h${n}`, candidateId: null, exported: false, preview: null
})

function view(d: StageDef, extra: Partial<StageView> = {}): StageView {
  return {
    assetId: 'a1', def: d, state: 'empty', blocked: 0, versions: [], draft: null, upstream: [], design: null, checks: null, proposals: [],
    activeRunId: null, confirmWhy: null, redoWhy: null, ...extra
  }
}

const draft = { documentHash: 'd1', startedFrom: null, changedCells: 0, preview: null }

function run(extra: Partial<RunView> = {}): RunView {
  return {
    runId: 'r1', number: 7, target: { root: '/lib', assetId: 'a1', stageId: '04-touch' }, task: { kind: 'stage' },
    worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }, state: 'running', stopping: false, ahead: null,
    queuedAt: '2026-12-08T00:00:00Z', startedAt: '2026-12-08T00:00:01Z', endedAt: null,
    progress: { done: null, total: null, lastLine: '칸을 고치는 중', lastLineAt: null }, message: null, failure: null, cancelReason: null,
    decision: null, baseHash: 'd1', refused: [], lateResultRefused: false, ...extra
  }
}

const form = (extra: Partial<RedoForm> = {}): RedoForm => ({ kind: 'reason', reason: '', painted: [], count: 3, inputVersion: null, cuts: [], ...extra })

describe('stage words', () => {
  it('요청 범위에 두 도구와 도구마다 받을 시안 수를 함께 보인다', () => {
    const design = view(DESIGN)
    const task = redoTask(design, form({ kind: 'restart', reason: '물범' }))
    expect(scopeText(design, task, null, 'Codex', true)).toBe('새 시안 각 3장, 최대 6장 · 요청 글에서 · Codex + agy')
  })

  it('픽셀화 마지막 응답부터 지난 초를 센다', () => {
    expect(lastResponseText(undefined, 1000)).toBe('')
    expect(lastResponseText(1000, 4099)).toBe(' · 마지막 응답 3초 전')
  })

  it('받은 픽셀 그림과 같은 새 소품만 해당 작업본의 검사 뒤 확정한다', () => {
    const checks: NonNullable<StageView['checks']> = { documentHash: 'd1', subject: { kind: 'draft' }, checks: [], checkedAt: '' }
    const ice = { ...draft, preview: 'ice' }
    const pixel = view(PIXEL, { draft: { ...ice, changedCells: 234 }, checks })
    expect(propCheckText(pixel, true)).toBe('검사 대상 · 받기 전 작업본')
    expect(canConfirmProp(pixel, 'ice')).toBe(true)
    const clean = view(CLEAN, { draft: ice, checks })
    expect(canConfirmProp(clean, 'ice')).toBe(true)
    expect(canConfirmProp(clean, 'other')).toBe(false)
    expect(canConfirmProp({ ...clean, draft: { ...ice, changedCells: 1 } }, 'ice')).toBe(false)
    expect(canConfirmProp({ ...clean, checks: { ...checks, documentHash: 'old' } }, 'ice')).toBe(false)
    expect(canConfirmProp({ ...clean, blocked: 1 }, 'ice')).toBe(false)
    expect(canConfirmProp({ ...clean, versions: [version(1)] }, 'ice')).toBe(false)
  })

  it('한 번에 확정한 소품에 남은 알림을 알려 준다', () => {
    const check = { id: 'outlineGaps', label: '외곽선 빈 곳', level: 'notice' as const, ok: false, text: '', amount: '2칸', cells: [], cellCount: 0, frameId: null, candidateId: null, proposalId: null }
    const report = (checks: NonNullable<StageView['checks']>['checks']): Partial<StageView> => ({ checks: { documentHash: 'd1', subject: { kind: 'draft' }, checks, checkedAt: '' } })
    expect(propNoticeText(view(CLEAN, report([check, check])))).toBe('마무리까지 확정했습니다. 알림을 확인해 주세요 · 외곽선 빈 곳')
    expect(propNoticeText(view(CLEAN, report([{ ...check, ok: true }])))).toBeNull()
  })

  it('library row works on the first stage not confirmed and says what to do', () => {
    const stages = [
      view(DESIGN, { state: 'confirmed', versions: [version(1)] }),
      view(PIXEL, { state: 'confirmed', versions: [version(1)] }),
      view(CLEAN, { state: 'review', draft, versions: [] }),
      view(TOUCH, { redoWhy: '앞 단계를 먼저 확정해 주세요.' })
    ]
    const status = assetStatus(stages, [])
    expect(status).toMatchObject({ stageLabel: '정리', stageSub: '작업본 · 확정 전', chip: { text: '내 차례' }, openStageId: '03-clean' })
    expect(status?.text).toBe('정리 결과 확인')
  })

  it('모델 미지정이면 CLI가 결정함을 표시한다', () => {
    expect(workerScope(run().worker)).toContain('CLI 기본 모델')
  })

  it('소품 마무리를 열 때 앞선 레이어 작업본은 할 일에 남긴다', () => {
    const status = assetStatus([
      view(def('04-layers', '레이어 편집'), { state: 'review', draft, versions: [version(1)] }),
      view(def('05-prop', '마무리'), { state: 'confirmed', versions: [version(1)] })
    ], [])
    expect(status).toMatchObject({ stageLabel: '마무리', openStageId: '05-prop' })
    expect(status?.text).toContain('레이어 편집')
  })

  it('M42: a reopened character with 손질 open again opens after its last confirmed stage, not at 04', () => {
    const JOINTS = def('05-joints', '관절', { inputs: ['04-touch'] })
    const PARTS = def('06-parts', '부위', { inputs: ['05-joints'] })
    const EAST = def('08-parts-east', '부위(오른쪽)', { inputs: ['06-parts'] })
    const done = { state: 'confirmed' as const, versions: [version(1)] }
    const touchAgain = view(TOUCH, { state: 'review', draft, versions: [version(1)] })
    const stages = [view(DESIGN, done), view(PIXEL, done), view(CLEAN, done), touchAgain, view(JOINTS, done), view(PARTS, done)]
    // The row still says 04 has a draft to look at; opening goes to the last confirmed stage.
    expect(assetStatus(stages, [])).toMatchObject({ stageLabel: '부위', openStageId: '06-parts', text: expect.stringContaining('손질 · 작업본 · 1판 다음') })
    // A stage after it with work left is where the work goes on.
    expect(assetStatus([...stages, view(EAST, { state: 'review', draft })], [])?.openStageId).toBe('08-parts-east')
    // Nothing confirmed after the open stage: it opens there as before.
    expect(assetStatus([view(DESIGN, done), touchAgain, view(JOINTS)], [])?.openStageId).toBe('04-touch')
  })

  it('W233: 시작하지 않은 레이어는 할 일로 내지 않고, 나눠 둔 레이어는 낸다', () => {
    const done = { state: 'confirmed' as const, versions: [version(1)] }
    const LAYERS = def('05-layers', '레이어', { inputs: ['04-touch'] })
    const drawn = [view(DESIGN, done), view(PIXEL, done), view(CLEAN, done), view(TOUCH, done)]
    expect(assetStatus([...drawn, view(LAYERS)], [])).toMatchObject({ stageLabel: '모두 확정', openStageId: '04-touch' })
    expect(assetStatus([...drawn, view(LAYERS, { state: 'review', draft })], [])?.openStageId).toBe('05-layers')
  })

  it('W148: 새 방식 동작만 있으면 시작하지 않은 관절과 부위를 내 차례로 내지 않고, 옛 방식이거나 시작한 부위는 그대로 낸다', () => {
    const done = { state: 'confirmed' as const, versions: [version(1)] }
    const EAST = view(def('08-parts-e', '부위(오른쪽)', { inputs: ['07-directions'] }))
    const drawn = [view(DESIGN, done), view(TOUCH, done), view(def('05-joints', '관절')), view(def('06-parts', '부위'))]
    const turned = [...drawn, view(def('07-directions', '방향'), done), EAST]
    for (const stages of [drawn, turned]) {
      expect(assetStatus(stages, [])?.chip?.tone).toBe('mine')
      expect(assetStatus(stages, [], [], undefined, [], true)).toMatchObject({ stageLabel: '모두 확정', chip: null, text: '할 일 없음' })
    }
    expect(assetStatus(turned, [], [], undefined, ['걷기'], true)).toMatchObject({ chip: { tone: 'mine' }, text: '걷기 확정 전' })
    const begun = [...turned.slice(0, -1), { ...EAST, state: 'review' as const, draft }]
    expect(assetStatus(begun, [], [], undefined, [], true)).toMatchObject({ stageLabel: '부위(오른쪽)', chip: { tone: 'mine' } })
  })

  it('a picture brought straight to 04 opens at 04, not at the empty 01', () => {
    const stages = [view(DESIGN), view(PIXEL, { redoWhy: '앞 단계를 먼저 확정해 주세요.' }), view(CLEAN), view(TOUCH, { state: 'review', draft })]
    expect(assetStatus(stages, [])?.openStageId).toBe('04-touch')
    expect(stageChip(stages[0], null, stages)).toBeNull()
    expect(stageChip(stages[0], run({ state: 'queued', ahead: 1 }), stages)?.text).toBe('실행 기다림')
  })

  it('a picture brought in and confirmed at 04 is done, not waiting at 01', () => {
    const stages = [view(DESIGN), view(PIXEL), view(CLEAN), view(TOUCH, { state: 'confirmed', versions: [version(1)] })]
    expect(assetStatus(stages, [])).toMatchObject({ stageLabel: '모두 확정', stageSub: '손질 1판', openStageId: '04-touch' })
  })

  it('M21 W4: a 3D asset with its render confirmed and no motion is done, not my turn at 동작', () => {
    const scene = [
      def('01-model', '모델', { runner: 'human' }), def('02-materials', '재질', { runner: 'human' }), def('03-camera', '조명과 카메라', { runner: 'human' }),
      def('04-render', '렌더', { runner: 'script' }), def('05-motion', '동작', { runner: 'script' })
    ]
    const confirmed = scene.slice(0, 4).map((d) => view(d, { state: 'confirmed', versions: [version(1)] }))
    const stages = [...confirmed, view(scene[4])]
    const status = assetStatus(stages, [])
    expect(status).toMatchObject({ stageLabel: '모두 확정', stageSub: '렌더 1판', chip: null, openStageId: '04-render' })
    expect(filterCounts([{ status }]).mine).toBe(0)
    // A motion run on its way: the row shows 05 동작 at work, as before.
    const moving = run({ target: { root: '/lib', assetId: 'a1', stageId: '05-motion' } })
    expect(assetStatus(stages, [moving])).toMatchObject({ stageLabel: '동작', chip: { tone: 'work' }, openStageId: '05-motion' })
    // A first motion run that failed or was cancelled still leaves work at 05 동작: the row opens it, not 04 렌더.
    for (const ended of [{ state: 'failed' as const }, { state: 'canceled' as const }]) {
      expect(assetStatus(stages, [{ ...moving, ...ended }])).toMatchObject({ stageLabel: '동작', openStageId: '05-motion' })
    }
  })

  it.each(['failed', 'canceled'] as const)('빈 디자인의 마지막 실행이 %s이면 목록에서 막힘으로 분류한다', (state) => {
    const stopped = run({ state, target: { root: '/lib', assetId: 'a1', stageId: DESIGN.id } })
    expect(assetStatus([view(DESIGN)], [stopped])?.chip?.text).toBe('막힘')
    const retry = { ...stopped, number: stopped.number + 1, runId: 'r2', state: 'queued' as const }
    expect(assetStatus([view(DESIGN)], [stopped, retry])?.chip?.text).toBe('실행 기다림')
    expect(assetStatus([view(DESIGN, { state: 'review', draft })], [stopped])?.chip?.text).toBe('내 차례')
    expect(assetStatus([view(DESIGN, { state: 'confirmed', versions: [version(1)] })], [stopped])?.chip).toBeNull()
  })

  it('every stage confirmed: nothing to do', () => {
    const status = assetStatus([view(DESIGN, { state: 'confirmed', versions: [version(2)] })], [])
    expect(status).toMatchObject({ stageLabel: '모두 확정', stageSub: '디자인 2판', chip: null, text: '할 일 없음' })
  })

  it('W60m: every stage confirmed but motions on an older 기준 그림: 앞 단계가 바뀜, counted in the top bar', () => {
    const stages = [view(DESIGN, { state: 'confirmed', versions: [version(2)] })]
    const status = assetStatus(stages, [], ['걷기', '공격'])
    expect(status).toMatchObject({ stageLabel: '모두 확정', chip: { tone: 'changed' }, text: '동작 2개(걷기, 공격)가 옛 기준 그림입니다' })
    expect(filterCounts([{ status }, { status: assetStatus(stages, []) }])).toMatchObject({ all: 2, changed: 1 })
  })

  it('chips: blocked, changed, queued, running and a result that waits', () => {
    const touch = view(TOUCH, { state: 'review', draft, blocked: 1 })
    expect(stageChip(touch, null)?.text).toBe('막힘')
    expect(stageChip({ ...touch, state: 'upstream-changed' }, null)?.text).toBe('앞 판 바뀜')
    expect(stageChip(touch, run({ state: 'queued', ahead: 1 }))?.text).toBe('실행 기다림')
    expect(stageChip(touch, run())?.text).toBe('작업 중')
    expect(stageChip(touch, run({ state: 'done', decision: 'waiting' }))?.text).toBe('내 차례')
    expect(assetStatus([touch], [run({ state: 'queued', ahead: 2 })])?.text).toBe('실행 순서 기다림 · 앞에 2개')
    expect(assetStatus([touch], [run({ state: 'queued', ahead: 0 })])?.text).toBe('실행 순서 기다림')
  })

  it('W70s: the library shows a short action and keeps the original activity for the tooltip', () => {
    const progress = { done: null, total: null, lastLine: '명령 실행: /bin/zsh -lc …', lastLineAt: null }
    const design = view(DESIGN, { state: 'working' })
    const drawing = run({ target: { root: '/lib', assetId: 'a1', stageId: DESIGN.id }, progress })
    expect(assetStatus([design], [drawing], [], Date.parse('2026-12-08T00:02:01Z')))
      .toMatchObject({ text: '디자인 그리는 중 · 2분 0초', detail: progress.lastLine })

    const clean = view(CLEAN, { state: 'working' })
    const calculating = run({
      target: { ...drawing.target, stageId: CLEAN.id },
      worker: { type: 'app', job: 'script', name: 'clean' },
      startedAt: null
    })
    expect(assetStatus([clean], [calculating])?.text).toBe('정리 계산 중')
  })

  it('W70s: the library shows a review even on a confirmed stage, and explains a stopped job', () => {
    const touch = view(TOUCH, { state: 'confirmed', versions: [version(1)] })
    const checking = run({ task: { kind: 'check', question: '그림 살피기' } })
    expect(assetStatus([touch], [checking])).toMatchObject({ text: '검토 중', openStageId: TOUCH.id })

    const failing = run({ state: 'failed', failure: { reason: '결과 그림이 없습니다.', detail: 'ENOENT' } })
    expect(assetStatus([view(TOUCH, { state: 'review', draft })], [failing]))
      .toMatchObject({ text: '멈춤 · 결과 그림이 없습니다.', detail: failing.progress.lastLine })
    const canceled = run({ state: 'canceled', cancelReason: '사용자가 멈췄습니다.' })
    expect(assetStatus([view(TOUCH)], [canceled])?.text).toBe('멈춤 · 사용자가 멈췄습니다.')
  })

  it('조사는 받침과 끝 숫자를 따라 고릅니다 (흠 13)', () => {
    expect(['정리', '캐릭터', '옆모습 게임', '시안 2', 'v3', '손질 v1', 'v2'].map((w) => w + wordJosa(w, '을', '를')))
      .toEqual(['정리를', '캐릭터를', '옆모습 게임을', '시안 2를', 'v3을', '손질 v1을', 'v2를'])
  })

  it('이름 뒤 「으로/로」는 받침 없음과 ㄹ 받침에 「로」를 씁니다 (M42)', () => {
    expect(['걷기', '불', '불꽃', '고블린 정찰병', 'v3', 'v2'].map((w) => w + wordRo(w)))
      .toEqual(['걷기로', '불로', '불꽃으로', '고블린 정찰병으로', 'v3으로', 'v2로'])
    expect(`「걷기」${wordJosa('걷기', '을', '를')}`).toBe('「걷기」를')
  })

  it('실행 전 종류 단계는 검사가 막혀 있어도 「내 차례」이고 실행하라고 말합니다', () => {
    const FINISH = def('05-prop', '마무리', { runner: 'script', inputs: ['04-touch'], kindPanel: 'prop' })
    const panel = (firstRun: boolean): KindPanelView => ({ panel: 'prop', firstRun, finish: null, suggestedCollision: null, tileSize: null, review: [] })
    const before = view(FINISH, { state: 'review', draft, blocked: 1, kindPanel: panel(true) })
    expect(stageChip(before, null)?.text).toBe('내 차례')
    expect(assetStatus([before], [])?.text).toBe('마무리를 실행하세요')
    expect(stageChip({ ...before, kindPanel: panel(false) }, null)?.text).toBe('막힘')
  })

  it('filter counts and 할 일이 있는 것부터 order', () => {
    const mine = { name: '나', status: assetStatus([view(TOUCH, { state: 'review', draft })], []) }
    const done = { name: '가', status: assetStatus([view(TOUCH, { state: 'confirmed', versions: [version(1)] })], []) }
    const working = { name: '다', status: assetStatus([view(TOUCH, { state: 'review', draft })], [run()]) }
    expect(filterCounts([mine, done, working])).toMatchObject({ all: 3, mine: 1, work: 1, blocked: 0 })
    expect([done, working, mine].sort(todoOrder).map((r) => r.name)).toEqual(['나', '다', '가'])
  })
})

describe('redo requests', () => {
  it('03 처음부터 다시 sends the chosen 02 version; other kinds do not take one', () => {
    const clean = view(CLEAN, { state: 'review', draft, versions: [version(1)] })
    const restart = redoTask(clean, form({ kind: 'restart', inputVersion: 1 }))
    expect(restart).toEqual({ kind: 'redo', redo: { kind: 'restart', reason: null } })
    expect(takesInputVersion(clean, restart)).toBe(true)
    expect(takesInputVersion(clean, redoTask(clean, form({ reason: '선이 굵음' })))).toBe(false)
    expect(takesInputVersion(clean, { kind: 'stage' })).toBe(true)
    expect(takesInputVersion(view(DESIGN), { kind: 'stage', design: { count: 3 } })).toBe(false)
    expect(scopeText(clean, restart, '픽셀 v1', '스크립트')).toBe('그림 전체 · 픽셀 v1에서 새로 · 스크립트')
  })

  it('02 and 03 run as the app script, the others as the chosen CLI', () => {
    const choice = { tool: 'claude' as const, account: null, model: null, effort: null }
    expect(workerFor(CLEAN, choice)).toEqual({ type: 'app', job: 'script', name: '정리' })
    expect(workerFor(TOUCH, choice)).toEqual({ type: 'cli', choice })
  })

  it('01 redo asks for new candidates from the picked one', () => {
    const design = view(DESIGN, { state: 'review', design: { candidates: [], pickedId: 'c2', confirmed: [] } })
    expect(redoTask(design, form({ reason: '더 밝게', count: 2 }))).toEqual({
      kind: 'redo', redo: { kind: 'reason', reason: '더 밝게' }, design: { count: 2, fromCandidate: 'c2' }
    })
    expect(scopeText(design, redoTask(design, form({ reason: 'x', count: 2 })), null, 'Codex')).toBe('새 시안 2장 · 같은 요청과 이유로 · Codex')
  })

  it('says why a redo cannot be sent', () => {
    const touch = view(TOUCH, { state: 'review', draft })
    expect(redoBlock(touch, form(), null)).toBe('무엇이 아쉬운지 적어야 보낼 수 있습니다.')
    expect(redoBlock(touch, form({ kind: 'painted', reason: '눈' }), null)).toBe('그림 위에 고칠 곳을 한 칸 이상 칠해 주세요.')
    expect(redoBlock(touch, form({ kind: 'restart' }), null)).toBeNull()
    expect(redoBlock(touch, form({ reason: '눈' }), run())).toBe('이 단계의 실행이 끝난 뒤 다시 요청할 수 있습니다.')
    expect(redoBlock(touch, form({ reason: '눈' }), run({ state: 'done', decision: 'waiting' }))).toBe('실행 결과를 받아들이거나 버린 뒤 다시 요청할 수 있습니다.')
  })

  // W74 fix9 리뷰 2: cells painted while 처음부터 다시 works cannot go into its new picture; painting waits until its
  // result is taken or thrown away. Other runs leave painting open (겹친 칸 sorts them out).
  it('keeps painting off while 처음부터 다시 runs or waits', () => {
    const restart = { kind: 'redo' as const, redo: { kind: 'restart' as const, reason: null } }
    const why = paintWaitsFor(run({ task: restart }))
    expect(why).toBe('처음부터 다시 그리는 동안에는 직접 칠할 수 없습니다. 칠한 칸을 새 그림에 합칠 수 없어서, 결과를 받거나 버린 뒤에 칠합니다.')
    expect(paintWaitsFor(run({ task: restart, state: 'queued' }))).toBe(why)
    expect(paintWaitsFor(run({ task: restart, state: 'done', decision: 'waiting' }))).toBe(why)
    expect(paintWaitsFor(run({ task: restart, state: 'done', decision: 'accepted' }))).toBeNull()
    expect(paintWaitsFor(run({ task: restart, state: 'canceled' }))).toBeNull()
    expect(paintWaitsFor(run({ task: { kind: 'redo', redo: { kind: 'reason', reason: '눈' } } }))).toBeNull()
    expect(paintWaitsFor(run({ task: restart, worker: { type: 'app', job: 'script', name: '정리' } }))).toBeNull()
    expect(paintWaitsFor(null)).toBeNull()
  })

  // W74 t-dp 흠 4: a redo that goes on from the draft waits until the screen has read it; 처음부터 다시 does not.
  it('waits for the draft before a redo that goes on from it', () => {
    const unread = view(TOUCH, { state: 'review', draft: null })
    expect(redoBlock(unread, form({ reason: '눈' }), null)).toBe('작업본을 읽은 뒤에 보낼 수 있습니다.')
    expect(redoBlock(unread, form({ kind: 'painted', reason: '눈', painted: [{ x: 1, y: 1 }] }), null)).toBe('작업본을 읽은 뒤에 보낼 수 있습니다.')
    expect(redoBlock(unread, form({ kind: 'restart' }), null)).toBeNull()
    expect(redoBlock(view(TOUCH, { state: 'review', draft }), form({ reason: '눈' }), null)).toBeNull()
    expect(redoBlock(view(DESIGN, { state: 'review', draft: null, design: { candidates: [], pickedId: 'c2', confirmed: [] } }), form({ reason: '더 밝게' }), null)).toBeNull()
  })

  it('overlap picks need every cell', () => {
    const cell = (x: number): OverlapCell => ({ layerId: 'body', frameId: 'f1', x, y: 1, base: null, ai: '#ffffff', mine: '#000000' })
    const cells = [cell(1), cell(2)]
    const keep = new Map<string, 'mine' | 'ai'>([['body/f1/1,1', 'mine']])
    expect(overlapPicks(cells, keep)).toBeNull()
    keep.set('body/f1/2,1', 'ai')
    expect(overlapPicks(cells, keep)).toEqual([
      { layerId: 'body', frameId: 'f1', x: 1, y: 1, keep: 'mine' },
      { layerId: 'body', frameId: 'f1', x: 2, y: 1, keep: 'ai' }
    ])
  })

  it('앞이 바뀜: 프레임 시간만 바뀐 판도 무엇이 바뀌었는지 말합니다(흠 24)', () => {
    expect(frameTimeChange({})).toBeNull()
    expect(frameTimeChange({ frameTimes: { before: [60, 100, 120], after: [60, 100, 110] } })).toBe('프레임 시간 바뀜(컷 3: 120→110ms)')
    expect(frameTimeChange({ frameTimes: { before: [60, 100, 120], after: [60, 100, 110] } }, true)).toBe('바뀐 프레임 시간(컷 3: 120→110ms)')
    expect(frameTimeChange({ frameTimes: { before: [1, 2, 3, 4], after: [5, 6, 7, 8] } })).toBe('프레임 시간 바뀜(컷 1: 1→5ms, 컷 2: 2→6ms, 컷 3: 3→7ms 외 1컷)')
    expect(frameTimeChange({ frameTimes: { before: [80, 80], after: [80, 80, 80] } })).toBe('컷 수 바뀜(2→3장)')
    expect(`마무리${wordJosa('마무리', '은', '는')}`).toBe('마무리는')
    expect(`v2${josa(2, '과', '와')}`).toBe('v2와')
  })

  it('brush, names and particles', () => {
    expect(brushCells({ x: 0, y: 0 }, 2, 4, 4)).toEqual([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }])
    expect(brushCells({ x: 3, y: 3 }, 4, 4, 4)).toHaveLength(4)
    expect(nameFromRequest('횃불을 든 고블린 정찰병. 옆모습이고')).toBe('횃불을 든 고블린 정찰병')
    expect(nameFromRequest('초록 망토를 두르고 등에 길쭉한 활을 멘 정찰병')).toBe('초록 망토를 두르고 등에')
    expect(nameFromRequest('초록 망토를 두르고 등에 활을 멘 정찰병')).toBe('초록 망토를 두르고 등에 활을')
    expect(nameFromRequest('아주길어도중간을자르면안되는이름')).toBe('아주길어도중간을자르면안되는이름')
    expect([1, 2, 3, 6, 10].map((n) => `v${n}${ro(n)}`)).toEqual(['v1로', 'v2로', 'v3으로', 'v6으로', 'v10으로'])
    expect([1, 2, 3].map((n) => `v${n}${josa(n, '이', '가')}`)).toEqual(['v1이', 'v2가', 'v3이'])
  })

  it('배경만 방 그림으로 안내하고 섞어 보내면 목적지별로 센다', () => {
    const background = '보냈습니다. 게임 작업실에서 방을 열고 「방 그림」에서 놓으세요'
    expect(sentText({ version: 1, exportVersion: 1, background: true })).toBe(background)
    expect(sentSuccess(2, 0)).toBe(background)
    expect(sentSuccess(2, 3)).toBe('게임 작업실에서 방을 열고 「방 그림」에서 배경 2개를 놓으세요. 「aixel에서 가져오기」에서 나머지 3개를 설치하세요.')
    expect(sentSuccess(0, 2)).toBe('보냈습니다. game-workbench의 「aixel에서 가져오기」에서 설치하세요')
  })

  it('names the motion version on confirm and send, with the particle the number takes', () => {
    expect(motionConfirmedText('walk', 2)).toBe('walk 2판을 확정했습니다.')
    expect(motionConfirmedText('walk', 3)).toBe('walk 3판을 확정했습니다.')
    expect(motionConfirmedText('걷기', null)).toBe('걷기를 확정했습니다.')
    expect(motionConfirmedText('점프 착지점', null)).toBe('점프 착지점을 확정했습니다.')
    expect(sentText({ version: 1, exportVersion: 3 }, { name: 'walk', version: 2 }))
      .toBe('walk 2판을 기준 그림 1판과 함께 게임에 보냈습니다 (3번째 보냄). 내보내기 폴더에 썼습니다.')
    expect(sentText({ version: 2, exportVersion: 4, olderSourceMotions: ['run v1'] }))
      .toBe('보냈습니다. game-workbench의 「aixel에서 가져오기」에서 설치하세요. 옛 기준 그림으로 확정한 동작도 함께 보냈습니다 (run v1).')
  })

  it('자세: 실행하면 AI가 네 자세를 그리고, 그린 뒤에는 필요한 그림이나 점만 편집', () => {
    const POSES = def('06-poses', '자세', { inputs: ['05-item'], editable: true, kindPanel: 'poses' })
    const panel = (finish: KindPanelView['finish']): KindPanelView => ({ panel: 'poses', firstRun: true, finish, suggestedCollision: null, tileSize: null, review: [] })
    const cell = (frameId: string) => ({ frameId, grip: null, tip: null })
    const drawn: KindPanelView['finish'] = { kind: 'poses', poses: { held: cell('p1'), raised: cell('p2'), swing_a: cell('p3'), swing_b: cell('p4') } }
    const empty = view(POSES, { kindPanel: panel(null) })
    expect(scopeText(empty, { kind: 'stage' }, '마무리 v1', '앱')).toBe('네 자세 그림과 점 · 마무리 v1에서 · 앱')
    expect(scopeText(empty, { kind: 'stage', drawPoses: true }, '마무리 v1', 'Codex')).toBe('네 자세 그림과 점 · 지금 작업본(마무리 v1에서 시작) · Codex')
    // W174: 「실행」 and a restart ask the AI for the four poses; the app turns the icon only when the task leaves drawPoses out.
    const first = firstTask(empty, 1)
    expect(first).toEqual({ kind: 'redo', redo: { kind: 'restart', reason: null }, drawPoses: true })
    expect(calculatesItemPoses(first)).toBe(false)
    expect(takesInputVersion(empty, first)).toBe(true)
    expect(scopeText(empty, first, '마무리 v1', 'Codex')).toBe('네 자세 그림과 점 · 마무리 v1에서 · Codex')
    const withPoses = view(POSES, { draft, kindPanel: panel(drawn) })
    expect(scopeText(withPoses, { kind: 'stage', drawPoses: true }, '마무리 v1', 'Codex')).toBe('네 자세의 점 · 그림은 그대로 · 지금 작업본(마무리 v1에서 시작) · Codex')
    expect(poseCuts(withPoses).map(({ frameId }) => frameId)).toEqual(['p1', 'p2', 'p3', 'p4'])
    expect(takesCuts(withPoses)).toBe(true)
    expect(redoBlock(withPoses, form({ kind: 'cuts', reason: '칼끝이 짧음' }), null)).toBe('다시 그릴 자세를 하나 이상 골라 주세요.')
    const task = redoTask(withPoses, form({ kind: 'cuts', reason: '칼끝이 짧음', cuts: ['p2', 'p3'] }))
    expect(task).toEqual({ kind: 'redo', redo: { kind: 'cuts', reason: '칼끝이 짧음', frameIds: ['p2', 'p3'] } })
    expect(scopeText(withPoses, task, null, 'Codex')).toBe('고른 컷 2장의 그림과 점 · 지금 작업본에서 · Codex')
    expect(takesCuts(view(TOUCH))).toBe(false)
    // The points are still empty: the plain redo marks them, no reason needed, as a stage run.
    expect(redoBlock(withPoses, form(), null)).toBeNull()
    expect(redoTask(withPoses, form())).toEqual({ kind: 'stage', drawPoses: true })
    expect(redoTask(withPoses, form({ kind: 'restart', reason: '날을 더 곧게' }))).toEqual({ kind: 'redo', redo: { kind: 'restart', reason: '날을 더 곧게' }, drawPoses: true })
    expect(redoTask(withPoses, form({ reason: '칼끝을 더 위로' }))).toEqual({ kind: 'redo', redo: { kind: 'reason', reason: '칼끝을 더 위로' } })
  })

  it('이펙트 프레임: 첫 컷을 고르면 보내기 전에 까닭과 함께 막습니다', () => {
    const FRAMES = def('04-frames', '프레임', { inputs: ['02-pixel'], editable: true, kindPanel: 'effect-frames' })
    const panel: KindPanelView = { panel: 'effect-frames', firstRun: false, finish: null, suggestedCollision: null, tileSize: null, review: [], firstCut: 'f1' }
    const frames = view(FRAMES, { draft, kindPanel: panel })
    expect(redoBlock(frames, form({ kind: 'cuts', reason: '더 빨리', cuts: ['f1', 'f2'] }), null)).toBe('첫 컷은 픽셀 단계에서 확정한 그림이라 다시 그리지 않습니다. 두 번째 이후 컷만 골라 주세요.')
    expect(redoBlock(frames, form({ kind: 'cuts', reason: '더 빨리', cuts: ['f2'] }), null)).toBeNull()
  })
})
