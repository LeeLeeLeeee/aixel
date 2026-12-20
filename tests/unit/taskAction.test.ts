import { afterEach, describe, expect, it, vi } from 'vitest'
import { skipCleanResult } from '../../src/renderer/stage/skipClean'
import type { CharacterTaskVersion, CharacterTaskView } from '../../src/shared/characterTasks'
import type { RunView } from '../../src/shared/runs'
import type { StageDef, StageView } from '../../src/shared/stages'
import { recordWho, taskActionFlags, taskActionKind, taskEntryStage, taskRecordRows, taskScreenFor, type TaskActionInput } from '../../src/renderer/stage/stageModel'
import { compareLine, compareSides, nextCompareMode } from '../../src/renderer/stage/tasks/TaskCompare'
import { canceledAction, innerStageName, taskActionWords, taskBasis, taskChip, taskRunPhase, taskSub } from '../../src/renderer/stage/words'

const def = (id: string): StageDef => ({ id, label: id, branch: 'base', runner: 'ai', inputs: [], candidates: false, editable: false, autoNext: null })
const stage = (id: string, state: StageView['state'] = 'empty'): StageView => ({
  assetId: 'a1', def: def(id), state, blocked: 0, versions: [], draft: null, upstream: [], design: null, checks: null, proposals: [],
  activeRunId: null, confirmWhy: null, redoWhy: null
})
const version = (n: number, inputs: CharacterTaskVersion['inputs'] = [], stale = false): CharacterTaskVersion => ({
  representative: { version: n, inputs, runId: null, committedAt: '2026-12-14T00:00:00Z', documentHash: `h${n}`, candidateId: null, exported: false, preview: null },
  inputs, problems: [], stale
})
const task = (id: CharacterTaskView['id'], stageIds: string[], extra: Partial<CharacterTaskView> = {}): CharacterTaskView => ({
  id, stageIds, representativeStageId: stageIds.at(-1) ?? '', versions: [], hasDraft: false, lockedWhy: null, confirmWhy: null, draftHash: null, confirmHash: null, ...extra
})
const DESIGN = task('design', ['01-design'])
const PIXEL = task('pixel', ['02-pixel', '03-clean', '04-touch'])
const POSE = task('pose', ['mannequin', '05-joints', '06-parts'])

function run(extra: Partial<RunView>): RunView {
  return {
    runId: 'r1', number: 1, target: { root: '/lib', assetId: 'a1', stageId: '03-clean' }, task: { kind: 'stage' },
    worker: { type: 'app' }, state: 'running', decision: null, createdAt: '2026-12-14T00:00:00Z', startedAt: null, endedAt: null, failure: null,
    ...extra
  } as RunView
}

describe('which screen a stage opens', () => {
  const view = { tasks: [DESIGN, PIXEL, POSE] }
  const graph = { kind: 'character', method: 'pixel', stages: [] }
  it('opens 디자인 고르기 and 픽셀 손질 on the task screen from any of their stages', () => {
    expect(taskScreenFor(view, '01-design')).toBe('design')
    expect(taskScreenFor(view, '02-pixel')).toBe('pixel')
    expect(taskScreenFor(view, '03-clean')).toBe('pixel')
    expect(taskScreenFor(view, '04-touch')).toBe('pixel')
  })
  it('opens 자세 확인 on the task screen from 모형, 관절 and 부위 (2차 B6p)', () => {
    expect(taskScreenFor(view, 'mannequin')).toBe('pose')
    expect(taskScreenFor(view, '05-joints')).toBe('pose')
    expect(taskScreenFor(view, '06-parts')).toBe('pose')
  })
  it('keeps directions, motions and assets without tasks (과도기 graphs) on the stage screen', () => {
    expect(taskScreenFor(view, '07-directions')).toBeNull()
    expect(taskScreenFor({ tasks: [] }, '04-touch')).toBeNull()
    expect(taskScreenFor(null, '01-design')).toBeNull()
  })
  it('opens a task on its first stage with work left, else on its representative stage', () => {
    expect(taskEntryStage(POSE, { graph, stages: [stage('mannequin', 'confirmed'), stage('05-joints', 'review'), stage('06-parts')] })).toBe('05-joints')
    expect(taskEntryStage(PIXEL, { graph, stages: [stage('02-pixel', 'confirmed'), stage('03-clean', 'confirmed'), stage('04-touch', 'confirmed')] })).toBe('04-touch')
    // A stage the graph does not have (no 모형) is passed over.
    expect(taskEntryStage(POSE, { graph, stages: [stage('05-joints', 'confirmed'), stage('06-parts', 'review')] })).toBe('06-parts')
  })
  it('opens a confirmed character pose in the workspace when the model is on an older touch version', () => {
    const stages = [stage('mannequin', 'upstream-changed'), stage('05-joints', 'confirmed'), stage('06-parts', 'confirmed')]
    const pose = { ...POSE, versions: [version(1, [], true)] }
    expect(taskEntryStage(pose, { graph, stages })).toBe('06-parts')
    expect(taskEntryStage(pose, { graph: { ...graph, kind: 'prop' }, stages })).toBe('mannequin')
  })
})

describe('task card words', () => {
  it('says the lock condition, the draft or the representative version', () => {
    expect(taskSub(task('pixel', ['04-touch'], { lockedWhy: '디자인 고르기를 확정하면 열림' }))).toBe('디자인 고르기를 확정하면 열림')
    expect(taskSub(PIXEL)).toBe('아직 안 함')
    expect(taskSub({ ...PIXEL, hasDraft: true })).toBe('확정 전 · 작업본 있음')
    expect(taskSub({ ...PIXEL, versions: [version(4)] })).toBe('확정함 · 4판')
    expect(taskSub({ ...PIXEL, versions: [version(4)], hasDraft: true })).toBe('4판 · 작업본 있음')
  })
  it('names the earlier task version a stale task was built on', () => {
    const pixel = { ...PIXEL, versions: [version(4, [{ assetId: 'a1', stageId: '03-clean', version: 2, hash: 'c2' }, { assetId: 'a1', stageId: '01-design', version: 1, hash: 'd1' }], true)] }
    expect(taskBasis(pixel, [DESIGN, pixel, POSE])).toBe('디자인 고르기 1판 기준')
    expect(taskBasis(PIXEL, [DESIGN, PIXEL])).toBeNull()
  })
  it('puts a run in any inner stage before 최신 아님 and 할 일', () => {
    const stages = [stage('02-pixel'), stage('03-clean'), stage('04-touch')]
    expect(taskChip(PIXEL, stages, [run({})])).toEqual({ text: '작업 중', tone: 'work' })
    expect(taskChip(PIXEL, stages, [run({ state: 'queued' })])?.text).toBe('실행 기다림')
    expect(taskChip(PIXEL, stages, [run({ state: 'done', decision: 'waiting' })])?.text).toBe('확인 필요')
    expect(taskChip({ ...PIXEL, versions: [version(2, [], true)] }, stages, [])?.text).toBe('앞의 일 바뀜 · 최신 아님')
    expect(taskChip(PIXEL, stages, [])?.text).toBe('할 일')
    expect(taskChip({ ...PIXEL, versions: [version(2)] }, stages, [])).toBeNull()
    expect(taskChip({ ...PIXEL, lockedWhy: '잠김' }, stages, [run({})])).toBeNull()
  })
})

describe('「지금 할 일」 shows one card, in the plan order', () => {
  const base: TaskActionInput = {
    task: { versions: [], lockedWhy: null, hasDraft: false, confirmHash: null }, viewing: null, run: null, stopped: false, clash: false,
    saveError: null, upstream: false, checksBlock: false
  }
  const everything: TaskActionInput = {
    task: { versions: [version(1), version(2)], lockedWhy: '잠김', hasDraft: true, confirmHash: 'c' }, viewing: 1,
    run: { state: 'running', decision: null }, stopped: true, clash: true, saveError: '쓰기 실패', upstream: true, checksBlock: true
  }
  it('walks from 옛 판 down to 할 일 as each earlier state goes away', () => {
    const order: [Partial<TaskActionInput>, string][] = [
      [{}, 'old-version'],
      [{ viewing: null }, 'running'],
      [{ run: { state: 'queued', decision: null } }, 'queued'],
      [{ run: null }, 'clash'],
      [{ clash: false, run: { state: 'done', decision: 'waiting' } }, 'result'],
      [{ run: null }, 'stopped'],
      [{ stopped: false }, 'save-failed'],
      [{ saveError: null }, 'upstream'],
      [{ upstream: false }, 'locked'],
      [{ task: { ...everything.task, lockedWhy: null } }, 'blocked'],
      [{ checksBlock: false }, 'confirm'],
      [{ task: { ...everything.task, lockedWhy: null, confirmHash: null } }, 'todo'],
      [{ task: { versions: [version(1), version(2)], lockedWhy: null, hasDraft: false, confirmHash: null } }, 'done']
    ]
    let input: TaskActionInput = { ...everything, viewing: 1 }
    for (const [change, kind] of order) {
      input = { ...input, ...change }
      expect(taskActionKind(input)).toBe(kind)
    }
  })
  it('자세 확인은 막힘과 앞 판 바뀜을 view.pose로 판단한다(B6p)', () => {
    const blocked = { ...stage('mannequin', 'review'), draft: {} as StageView['draft'], blocked: 1 }
    const changed = stage('05-joints', 'upstream-changed')
    const pose = { status: 'fit', recut: null, upstream: null, confirmReason: null } as const
    // The 모형 before fitting fails its checks: still the first step, and a reason passes a check later (confirmReason).
    expect(taskActionFlags('pose', { pixel: null, pixelUpstream: null, pose }, [blocked, changed])).toEqual({ clash: false, upstream: false, checksBlock: false })
    const used = { assetId: 'a1', stageId: '04-touch', version: 1, hash: 'h1' }
    const asking = { ...pose, upstream: { sourceHash: 's', used, latest: { ...used, version: 2 }, asking: true } }
    expect(taskActionFlags('pose', { pixel: null, pixelUpstream: null, pose: asking }, [blocked]).upstream).toBe(true)
    // 「이전 판 그대로」 answered: the stage may still say upstream-changed, the task no longer asks.
    expect(taskActionFlags('pose', { pixel: null, pixelUpstream: null, pose: { ...asking, upstream: { ...asking.upstream, asking: false } } }, [changed]).upstream).toBe(false)
    expect(taskActionFlags('design', { pixel: null, pixelUpstream: null, pose: null }, [blocked, changed])).toEqual({ clash: false, upstream: true, checksBlock: true })
  })
  // fix5 (W2-01): 확정한 디자인 판만 있고 픽셀 원본이 없을 때는 막힘이 아니라 할 일(픽셀 원본 만들기)이다.
  it('픽셀 원본을 만들 디자인 판이 있으면 막힘 대신 할 일로 보이고 카드도 열린다', () => {
    const waiting = { ...base, task: { ...base.task, lockedWhy: '확정한 디자인 1판으로 픽셀 원본을 만들어 주세요.', fromDesign: 1 } }
    expect(taskActionKind(waiting)).toBe('todo')
    expect(taskActionKind({ ...waiting, task: { ...waiting.task, fromDesign: null } })).toBe('locked')
    const pixel = { ...PIXEL, lockedWhy: '확정한 디자인 1판으로 픽셀 원본을 만들어 주세요.', fromDesign: 1 }
    expect(taskChip(pixel, [stage('02-pixel')], [])).toEqual({ text: '할 일', tone: 'mine' })
    // 리뷰 1: a waiting result of the pixel run comes first on the card too.
    expect(taskChip(pixel, [stage('02-pixel')], [run({ target: { root: '/lib', assetId: 'a1', stageId: '02-pixel' }, state: 'done', decision: 'waiting' })])).toEqual({ text: '확인 필요', tone: 'mine' })
  })
  it('treats the newest version as the draft, not as 옛 판', () => {
    expect(taskActionKind({ ...base, task: { ...base.task, versions: [version(1), version(2)] }, viewing: 2 })).toBe('done')
    expect(taskActionKind(base)).toBe('todo')
  })
  it('names the task and the viewed version in words', () => {
    const c = { task: 'pixel' as const, latest: 4, viewing: 2, confirmWhy: null, lockedWhy: null, saveError: '디스크가 가득 찼습니다.', runWhat: null }
    expect(taskActionWords('old-version', c).title).toBe('픽셀 손질 2판 보는 중')
    expect(taskActionWords('confirm', c).title).toBe('픽셀 손질 확정')
    expect(taskActionWords('save-failed', c).text).toBe('디스크가 가득 찼습니다. · 작업본 보관됨 · 다시 확정 가능')
    expect(taskActionWords('done', { ...c, task: 'design', latest: 1 }).title).toBe('디자인 고르기 1판 확정')
  })
})

// W74 t-dp 흠 5: a run the person canceled is not a failure; 「지금 할 일」 keeps the next thing to do.
describe('취소한 실행', () => {
  const confirm = { chip: { text: '할 일', tone: 'mine' as const }, text: '후보를 고르고 확정합니다.' }
  it('says 「취소함」 and the run before the next thing to do', () => {
    expect(canceledAction('confirm', confirm, 'Codex · 실행 1')).toEqual({
      chip: { text: '취소함', tone: 'wait' }, text: '실행을 취소했습니다 (Codex · 실행 1). 작업본은 그대로입니다. 후보를 고르고 확정합니다.'
    })
    expect(canceledAction('todo', { ...confirm, text: null }, 'Codex · 실행 1').text).toBe('실행을 취소했습니다 (Codex · 실행 1). 작업본은 그대로입니다.')
  })
  it('keeps 막힘 for failing checks and leaves the other cards alone', () => {
    const blocked = { chip: { text: '막힘', tone: 'blocked' as const }, text: '검사를 고쳐 주세요.' }
    expect(canceledAction('blocked', blocked, 'Codex · 실행 1')).toEqual({ chip: blocked.chip, text: '실행을 취소했습니다 (Codex · 실행 1). 작업본은 그대로입니다. 검사를 고쳐 주세요.' })
    expect(canceledAction('save-failed', blocked, 'Codex · 실행 1')).toBe(blocked)
    expect(canceledAction('confirm', confirm, null)).toBe(confirm)
  })
})

describe('안에 남은 기록', () => {
  const at = (n: number, inputs: StageView['versions'][number]['inputs'] = []): StageView['versions'][number] =>
    ({ version: n, inputs, runId: null, committedAt: '2026-12-14T00:00:00Z', documentHash: `h${n}`, candidateId: null, exported: false, preview: `p${n}` })
  const withDef = (id: string, inputs: string[], versions: StageView['versions'], extra: Partial<StageView> = {}): StageView =>
    ({ ...stage(id), def: { ...def(id), inputs }, versions, ...extra })
  const ref = (stageId: string, v: number) => ({ assetId: 'a1', stageId, version: v, hash: `h${v}` })
  it('lists the inner versions the shown version really used, not each stage\'s newest', () => {
    const stages = [
      withDef('02-pixel', ['01-design'], [at(1, [ref('01-design', 1)]), at(3, [ref('01-design', 2)])]),
      withDef('03-clean', ['02-pixel'], [at(2, [ref('02-pixel', 3)]), at(5, [ref('02-pixel', 3)])]),
      withDef('04-touch', ['03-clean'], [at(4, [ref('03-clean', 2)])])
    ]
    const shown = version(4, [ref('03-clean', 2), ref('02-pixel', 3), ref('01-design', 2)])
    const rows = taskRecordRows(PIXEL, stages, shown)
    expect(rows.map(({ stageId, version, from }) => [stageId, version, from?.stageId, from?.version])).toEqual([
      ['02-pixel', 3, '01-design', 2], ['03-clean', 2, '02-pixel', 3], ['04-touch', 4, '03-clean', 2]
    ])
  })
  it('shows the drafts before the first 확정, and leaves out a stage with none', () => {
    const draft = (n: number) => ({ documentHash: `d${n}`, startedFrom: null, changedCells: n, preview: null })
    const rows = taskRecordRows(PIXEL, [withDef('02-pixel', [], [], { draft: draft(0) }), withDef('03-clean', [], []), withDef('04-touch', [], [], { draft: draft(4) })], null)
    expect(rows.map(({ stageId, version, changedCells }) => [stageId, version, changedCells])).toEqual([['02-pixel', null, 0], ['04-touch', null, 4]])
  })
  it('shows inner versions an older asset confirmed without 손질, and a draft that differs from them', () => {
    const draft = (n: number, matchesLatest: boolean) => ({ documentHash: `d${n}`, startedFrom: null, changedCells: n, preview: null, matchesLatest })
    const stages = [
      withDef('02-pixel', ['01-design'], [at(2, [ref('01-design', 1)])], { draft: draft(0, true) }),
      withDef('03-clean', ['02-pixel'], [at(1, [ref('02-pixel', 2)])], { draft: draft(3, false) }),
      withDef('04-touch', ['03-clean'], [], { draft: draft(5, false) })
    ]
    const rows = taskRecordRows(PIXEL, stages, null)
    expect(rows.map(({ stageId, version }) => [stageId, version])).toEqual([['02-pixel', 2], ['03-clean', 1], ['03-clean', null], ['04-touch', null]])
  })
  it('keeps the shown version\'s inputs and adds a new 작업본 after them, but not while an old version is viewed', () => {
    const stages = [
      withDef('02-pixel', ['01-design'], [at(3, [ref('01-design', 2)])]),
      withDef('03-clean', ['02-pixel'], [at(2, [ref('02-pixel', 3)])]),
      withDef('04-touch', ['03-clean'], [at(4, [ref('03-clean', 2)])], { draft: { documentHash: 'd', startedFrom: null, changedCells: 2, preview: null, matchesLatest: false } })
    ]
    const shown = version(4, [ref('03-clean', 2), ref('02-pixel', 3), ref('01-design', 2)])
    expect(taskRecordRows(PIXEL, stages, shown).map(({ stageId, version }) => [stageId, version])).toEqual([['02-pixel', 3], ['03-clean', 2], ['04-touch', 4], ['04-touch', null]])
    expect(taskRecordRows(PIXEL, stages, shown, false).map(({ version }) => version)).toEqual([3, 2, 4])
  })
  it('says who made a confirmed version: a person, the app, or an AI', () => {
    const day = () => '12월 14일'
    const run = (runId: string, worker: RunView['worker']) => ({ runId, worker }) as RunView
    const runs = [run('r1', { type: 'app', job: 'script', name: '픽셀 변환' }), run('r2', { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } } as RunView['worker'])]
    expect(recordWho({ runId: null, committedAt: 'x' }, runs, day)).toBe('사람이 확정 · 12월 14일')
    expect(recordWho({ runId: 'r1', committedAt: 'x' }, runs, day)).toBe('앱이 만든 것을 사람이 확정 · 12월 14일')
    expect(recordWho({ runId: 'r2', committedAt: null }, runs, day)).toMatch(/^AI\(.+\) 결과를 받아 사람이 확정 · 시각 없음$/)
    expect(recordWho({ runId: 'gone', committedAt: 'x' }, runs, day)).toBe('실행 결과를 받아 사람이 확정 · 12월 14일')
  })
  it('says what each stage does before its name', () => {
    expect(innerStageName('03-clean', '정리')).toBe('바꿀 칸 고르기 (정리)')
    expect(innerStageName('07-directions', '방향')).toBe('방향')
  })
})

describe('정리 없이 넘기기', () => {
  const target = { root: '/test', assetId: 'a1', stageId: '03-clean' }
  afterEach(() => { vi.unstubAllGlobals() })

  it('대기 결과를 버리지 못하면 정리 판을 만들지 않는다', async () => {
    const discardRun = vi.fn().mockResolvedValue({ ok: false, error: '결과가 바뀌었습니다.' })
    const skipClean = vi.fn()
    vi.stubGlobal('window', { aixelRuns: { discardRun }, aixelStages: { skipClean } })
    await expect(skipCleanResult(target, 'run1')).resolves.toEqual({ ok: false, stage: null, error: '결과가 바뀌었습니다.' })
    expect(discardRun).toHaveBeenCalledWith('run1')
    expect(skipClean).not.toHaveBeenCalled()
  })

  it('대기 결과가 없으면 해당 정리 단계에서 바로 넘긴다', async () => {
    const skipClean = vi.fn().mockResolvedValue({ ok: true, stage: stage('03-clean', 'confirmed') })
    vi.stubGlobal('window', { aixelStages: { skipClean } })
    await expect(skipCleanResult(target)).resolves.toMatchObject({ ok: true })
    expect(skipClean).toHaveBeenCalledWith(target)
  })
})

describe('task comparison row', () => {
  it('turns the comparison off when the mode that is on is pressed again', () => {
    expect(nextCompareMode('wipe', 'wipe')).toBeNull()
    expect(nextCompareMode('wipe', 'overlay')).toBe('overlay')
    expect(nextCompareMode(null, 'split')).toBe('split')
  })
  it('names the sides and what is compared with what', () => {
    expect(compareSides('overlay')).toEqual(['아래', '위'])
    expect(compareSides('wipe')).toEqual(['왼쪽', '오른쪽'])
    expect(compareLine('wipe', '원본', '최종 작업본', 8)).toBe('비교: 원본 ↔ 최종 작업본 · 다른 칸 8개 · 가운데 선을 끌어 봅니다. 켠 방식을 다시 누르면 비교가 꺼집니다.')
    expect(compareLine(null, '원본', '최종 작업본', 8)).toBe('비교가 꺼져 있습니다. 최종 작업본만 보입니다. 「바뀐 칸만」도 함께 꺼집니다.')
    expect(compareLine('overlay', '원본', '최종 작업본', null)).toBe('비교: 원본 ↔ 최종 작업본 · 최종 작업본을 위에 겹쳤습니다. 줄 끝의 투명도 막대로 조절합니다.')
  })
})

// W75real2-06: 디자인과 모형 맞추기 실행 중 「지금 할 일」은 「Codex · 실행 25」만 보였다. 하는 일을 제목으로, 누가 하는지는 아래 줄로.
describe('지금 할 일 while a run goes', () => {
  const design = { ...def('01-design'), label: '디자인', candidates: true }
  const words = (kind: 'running' | 'queued', runPhase: string | null) => taskActionWords(kind, {
    task: 'design', latest: null, viewing: null, confirmWhy: null, lockedWhy: null, saveError: null, runWhat: 'Codex · 실행 25', runPhase
  })
  it('says what the run does, for each task', () => {
    expect(taskRunPhase(design, run({ worker: { type: 'cli' } as RunView['worker'] }))).toBe('디자인 시안을 그리는 중')
    expect(taskRunPhase({ ...def('mannequin'), label: '모형' }, run({ worker: { type: 'cli' } as RunView['worker'] }))).toBe('모형 맞추는 중')
    expect(taskRunPhase({ ...def('03-clean'), label: '정리' }, run({}))).toBe('정리 스크립트가 도는 중')
    expect(taskRunPhase(design, run({ state: 'queued' }))).toBe('실행 대기 중')
  })
  it('puts the phase in the title and keeps the worker and run number below', () => {
    expect(words('running', '디자인 시안을 그리는 중')).toMatchObject({ title: '디자인 시안을 그리는 중', text: 'Codex · 실행 25' })
    expect(words('queued', '실행 대기 중')).toMatchObject({ title: '실행 대기 중', text: 'Codex · 실행 25' })
  })
  it('keeps the old words when no phase is given', () => {
    expect(words('running', null)).toMatchObject({ title: 'Codex · 실행 25', text: null })
  })
})
