import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { POSE_TASK_CONFIRM_WHY, type CharacterTasksView, type CharacterTaskView } from '../../src/shared/characterTasks'
import type { RunView } from '../../src/shared/runs'
import type { StageDef, StageGraph, StageView } from '../../src/shared/stages'
import { stageSituation, taskActionFlags, taskActionKind, taskCheckStage, taskStopped, titleLine, type TaskActionInput } from '../../src/renderer/stage/stageModel'
import { taskActionWords } from '../../src/renderer/stage/words'
import { PoseTaskLink } from '../../src/renderer/mannequin/ModelNextActions'
import { versionSource } from '../../src/renderer/stage/tasks/TaskPieces'
import { DesignCompare, designComparePair, type PreviewEntry } from '../../src/renderer/stage/tasks/DesignTask'
import { stoppedRetryLine } from '../../src/renderer/stage/Cards'

// W74 wfix 묶음 B: 써 보기에서 찾은 캐릭터 일 화면과 옛 단계 화면의 헷갈림.

const def = (id: string, label = id, extra: Partial<StageDef> = {}): StageDef => ({
  id, label, branch: 'base', runner: 'ai', inputs: [], candidates: false, editable: false, autoNext: null, ...extra
})
const version = (n: number, extra: Partial<StageView['versions'][number]> = {}): StageView['versions'][number] => ({
  version: n, inputs: [], runId: null, committedAt: '2026-12-14T00:00:00Z', documentHash: `h${n}`, candidateId: null, exported: false, preview: null, ...extra
})
const stage = (id: string, extra: Partial<StageView> = {}, label = id): StageView => ({
  assetId: 'a1', def: def(id, label), state: 'empty', blocked: 0, versions: [], draft: null, upstream: [], design: null, checks: null, proposals: [],
  activeRunId: null, confirmWhy: null, redoWhy: null, ...extra
})
const task = (id: CharacterTaskView['id'], stageIds: string[]): CharacterTaskView => ({
  id, stageIds, representativeStageId: stageIds.at(-1) ?? '', versions: [], hasDraft: false, lockedWhy: null, confirmWhy: null, draftHash: null, confirmHash: null
})
const run = (extra: Partial<RunView>): RunView => ({
  runId: 'r1', number: 3, target: { root: '/lib', assetId: 'a1', stageId: 'mannequin' }, task: { kind: 'stage' },
  worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }, state: 'failed', decision: null,
  queuedAt: '2026-12-14T00:00:00Z', startedAt: '2026-12-14T00:00:01Z', endedAt: '2026-12-14T00:01:00Z', failure: { reason: '로그인이 필요합니다.' },
  ...extra
}) as RunView
const draft = (extra: Partial<NonNullable<StageView['draft']>> = {}): StageView['draft'] => ({ documentHash: 'd', startedFrom: null, changedCells: 0, preview: null, ...extra })
const checks: StageView['checks'] = { subject: { kind: 'draft' }, documentHash: 'd', checkedAt: '2026-12-14T00:00:00Z', checks: [] }

describe('6. 가져온 그림 작업본의 머리글', () => {
  it('그림 세트 작업본은 「빈 그림에서 시작」이 아니라 가져온 그림을 말한다', () => {
    const graph: StageGraph = { kind: 'character', method: 'picture-set', stages: [] }
    const s = stage('01-pictures', { state: 'review', draft: draft(), pictureSetSize: { directions: 1, cuts: 1 } }, '가져오기')
    expect(titleLine(stageSituation(s, graph, [s], [], new Map()))).toBe('작업본 · 가져온 그림 · 방향 1 · 컷 1장 · 확정하면 1판이 됩니다')
  })
})

describe('11. 실패 뒤 다른 방법으로 확정한 일', () => {
  const pose = task('pose', ['mannequin', '05-joints', '06-parts'])
  it('실패한 실행 뒤에 확정한 판이 있으면 「막힘」으로 남기지 않는다', () => {
    const failed = run({})
    const before = [stage('mannequin'), stage('05-joints'), stage('06-parts')]
    expect(taskStopped(pose, before, [failed])?.runId).toBe('r1')
    const after = [stage('mannequin', { versions: [version(1, { committedAt: '2026-12-14T00:05:00Z' })] }), stage('05-joints'), stage('06-parts')]
    expect(taskStopped(pose, after, [failed])).toBeNull()
  })
  it('실패보다 먼저 확정한 판은 실패를 지우지 않는다', () => {
    const old = [stage('mannequin', { versions: [version(1, { committedAt: '2026-12-13T00:00:00Z' })] }), stage('05-joints'), stage('06-parts')]
    expect(taskStopped(pose, old, [run({})])?.runId).toBe('r1')
  })
})

describe('12. 픽셀 손질 검사 카드가 보는 단계', () => {
  const pixel = task('pixel', ['02-pixel', '03-clean', '04-touch'])
  it('손질에 검사가 없으면 검사가 있는 확정 전 작업본의 단계를 본다', () => {
    const stages = [stage('02-pixel', { state: 'review', draft: draft(), checks }), stage('03-clean', { state: 'review', draft: draft(), checks }), stage('04-touch')]
    expect(taskCheckStage(pixel, stages)?.def.id).toBe('02-pixel')
  })
  it('손질에 검사가 있으면 손질을 본다', () => {
    const stages = [stage('02-pixel', { state: 'review', draft: draft(), checks }), stage('04-touch', { state: 'review', draft: draft(), checks })]
    expect(taskCheckStage(pixel, stages)?.def.id).toBe('04-touch')
  })
  it('볼 검사가 없으면 대표 단계', () => {
    expect(taskCheckStage(pixel, [stage('02-pixel'), stage('04-touch')])?.def.id).toBe('04-touch')
  })
})

describe('23. 판 카드의 출처', () => {
  it('입력 없는 1판만 「처음 판」, 입력 없는 2판부터는 앞 판을 직접 고친 판', () => {
    expect(versionSource(version(1), new Map())).toBe('처음 판')
    expect(versionSource(version(2), new Map())).toBe('앞 판을 직접 고침')
  })
})

describe('26. 실패 카드의 다시 요청 안내', () => {
  it('AI 실행이 실패하면 다시 누를 단추를 말한다', () => {
    const redo = { card: '다시 요청', button: 'Codex에 다시 요청' }
    expect(stoppedRetryLine(run({}), redo)).toBe('같은 요청을 다시 보내려면 아래 「다시 요청」에서 「Codex에 다시 요청」을 누릅니다.')
    expect(stoppedRetryLine(run({ worker: { type: 'app', job: 'script', name: '정리' } }), redo)).toBeNull()
  })
})

describe('14. 디자인 시안과 확정 판 견주기', () => {
  const view = (preview: string) => ({ preview, gameSize: { width: 16, height: 16 } }) as unknown as Extract<PreviewEntry, { state: 'done' }>['view']
  const done = (preview: string): PreviewEntry => ({ state: 'done', token: 1, size: '', view: view(preview) })
  const cand = (id: string, number: number) => ({ id, number }) as NonNullable<StageView['design']>['candidates'][number]
  const design = (confirmed: { version: number; candidateId: string }[]): StageView['design'] => ({ candidates: [cand('c1', 1), cand('c2', 2)], pickedId: null, confirmed })
  const entries = { c1: done('one.png'), c2: done('two.png') }
  it('확정한 판이 없으면 견주지 않는다', () => {
    expect(designComparePair(design([]), entries, 'c2', undefined)).toBeNull()
  })
  it('다른 시안을 고르면 확정 판이 아래, 고른 시안이 위', () => {
    expect(designComparePair(design([{ version: 1, candidateId: 'c1' }]), entries, 'c2', done('one.png'))).toEqual({
      before: { name: '확정 1판 · 시안 1', src: 'one.png' }, after: { name: '고른 시안 2', src: 'two.png' }, missing: null, sizeNote: null
    })
  })
  it('확정한 시안을 고른 채면 확정 판만 보이고 까닭을 말한다', () => {
    expect(designComparePair(design([{ version: 1, candidateId: 'c1' }]), entries, 'c1', done('one.png'))).toMatchObject({ after: null, missing: expect.any(String) })
    expect(designComparePair(design([{ version: 1, candidateId: 'c1' }]), { c1: done('one.png') }, 'c2', done('one.png'))).toMatchObject({ after: { src: null }, missing: expect.any(String) })
  })
})

// ── 바깥 리뷰 반영 ──

describe('리뷰 1. 디자인 비교의 확정 판은 확정 당시 크기로 바꾼 그림', () => {
  const view = (preview: string, width = 16, height = 16) => ({ preview, gameSize: { width, height } }) as unknown as Extract<PreviewEntry, { state: 'done' }>['view']
  const done = (preview: string, width?: number, height?: number): PreviewEntry => ({ state: 'done', token: 1, size: '', view: view(preview, width, height) })
  const cand = (id: string, number: number) => ({ id, number }) as NonNullable<StageView['design']>['candidates'][number]
  const design: StageView['design'] = { candidates: [cand('c1', 1), cand('c2', 2)], pickedId: null, confirmed: [{ version: 1, candidateId: 'c1', logicalSize: { width: 16, height: 16 } }] }
  it('시안 목록의 자동 크기 그림이 아니라 따로 계산한 확정 당시 그림을 아래에 둔다', () => {
    const pair = designComparePair(design, { c1: done('auto.png', 20, 24), c2: done('two.png') }, 'c2', done('kept.png'))
    expect(pair).toEqual({ before: { name: '확정 1판 · 시안 1', src: 'kept.png' }, after: { name: '고른 시안 2', src: 'two.png' }, missing: null, sizeNote: null })
  })
  it('확정 당시 그림을 아직 계산 중이면 그렇게 말한다', () => {
    expect(designComparePair(design, { c2: done('two.png') }, 'c2', undefined)).toMatchObject({ before: { src: null }, missing: expect.any(String) })
  })
  it('두 그림의 게임 크기가 다르면 다른 칸을 세지 않는다고 말한다', () => {
    expect(designComparePair(design, { c2: done('two.png', 20, 24) }, 'c2', done('kept.png'))?.sizeNote)
      .toBe('확정 판은 16×16칸, 고른 시안은 20×24칸이라 다른 칸은 세지 않습니다.')
  })
})

describe('리뷰 2. 다른 단계의 확정은 실패를 지우지 않는다', () => {
  const pixel = task('pixel', ['02-pixel', '03-clean', '04-touch'])
  it('손질 실행이 실패한 뒤 픽셀 원본만 확정해도 실패가 남는다', () => {
    const failed = run({ target: { root: '/lib', assetId: 'a1', stageId: '04-touch' } })
    const stages = [stage('02-pixel', { versions: [version(1, { committedAt: '2026-12-14T00:05:00Z' })] }), stage('03-clean'), stage('04-touch')]
    expect(taskStopped(pixel, stages, [failed])?.runId).toBe('r1')
  })
  it('실패한 단계에 새 판이 확정되면 지운다', () => {
    const failed = run({ target: { root: '/lib', assetId: 'a1', stageId: '04-touch' } })
    const stages = [stage('02-pixel'), stage('03-clean'), stage('04-touch', { versions: [version(1, { committedAt: '2026-12-14T00:05:00Z' })] })]
    expect(taskStopped(pixel, stages, [failed])).toBeNull()
  })
})

// W74 fix9 리뷰 4: a canceled run is no failure; confirming the task afterwards clears it, also when 픽셀 손질 used the
// 픽셀 and 정리 versions it had (only 손질 got a new version).
describe('fix9 리뷰 4. 취소한 실행은 일을 확정하면 지운다', () => {
  const pixel = task('pixel', ['02-pixel', '03-clean', '04-touch'])
  const canceled = run({ target: { root: '/lib', assetId: 'a1', stageId: '02-pixel' }, state: 'canceled' })
  it('픽셀 실행을 취소한 뒤 손질만 새 판이 되어도 지운다', () => {
    const stages = [stage('02-pixel'), stage('03-clean'), stage('04-touch', { versions: [version(1, { committedAt: '2026-12-14T00:05:00Z' })] })]
    expect(taskStopped(pixel, stages, [canceled])).toBeNull()
  })
  it('그 뒤 아무 판도 없으면 취소가 남는다', () => {
    expect(taskStopped(pixel, [stage('02-pixel'), stage('03-clean'), stage('04-touch')], [canceled])?.runId).toBe('r1')
  })
})

describe('리뷰 3. 막힌 작업본의 검사가 예전 확정 판의 검사보다 먼저', () => {
  const pixel = task('pixel', ['02-pixel', '03-clean', '04-touch'])
  const versionChecks: StageView['checks'] = { ...checks!, subject: { kind: 'version', version: 1 } }
  it('손질이 확정 판 검사만 가졌고 픽셀 작업본이 막혔으면 픽셀 검사를 본다', () => {
    const stages = [stage('02-pixel', { state: 'review', draft: draft(), checks, blocked: 1 }), stage('03-clean'),
      stage('04-touch', { state: 'confirmed', versions: [version(1)], checks: versionChecks })]
    expect(taskCheckStage(pixel, stages)?.def.id).toBe('02-pixel')
  })
  it('할 일에서 연 검사는 그 단계의 검사', () => {
    const stages = [stage('02-pixel', { state: 'review', draft: draft(), checks }), stage('03-clean', { state: 'review', draft: draft(), checks }),
      stage('04-touch', { state: 'review', draft: draft(), checks })]
    expect(taskCheckStage(pixel, stages, '03-clean')?.def.id).toBe('03-clean')
    expect(taskCheckStage(pixel, stages, '01-design')?.def.id).toBe('04-touch')
  })
})

describe('리뷰 5. 다시 자르기 물음이 이전 실패보다 먼저', () => {
  const input: TaskActionInput = {
    task: { versions: [], lockedWhy: null, hasDraft: true, confirmHash: null }, viewing: null, run: null, stopped: true, clash: false,
    saveError: null, upstream: false, checksBlock: false
  }
  it('물음이 있으면 「지금 할 일」은 물음', () => {
    expect(taskActionKind({ ...input, asking: true })).toBe('asking')
    expect(taskActionKind(input)).toBe('stopped')
    const words = taskActionWords('asking', { task: 'pose', latest: null, viewing: null, confirmWhy: null, lockedWhy: null, saveError: null, runWhat: null, asking: '직접 칠한 부위를 어떻게 할까요' })
    expect(words).toMatchObject({ chip: { text: '확인 필요' }, title: '직접 칠한 부위를 어떻게 할까요' })
  })
  it('자세 확인에 다시 자르기 물음이 있으면 flags가 알린다', () => {
    const recut = { kind: 'choice', sourceHash: 's' } as unknown as NonNullable<CharacterTasksView['pose']>['recut']
    const pose = { status: 'fit', recut, upstream: null, confirmReason: null } as NonNullable<CharacterTasksView['pose']>
    expect(taskActionFlags('pose', { pixel: null, pixelUpstream: null, pose }, []).asking).toBe(true)
  })
})

describe('리뷰 6. 옛 모형 편집기에서 자세 확인으로 가는 단추', () => {
  it('자세 확인에서 함께 확정하는 작업본이면 단추를 보인다', () => {
    const html = renderToStaticMarkup(createElement(PoseTaskLink, { confirmWhy: POSE_TASK_CONFIRM_WHY, onPoseTask: () => {} }))
    expect(html).toContain('자세 확인으로 가기')
    expect(renderToStaticMarkup(createElement(PoseTaskLink, { confirmWhy: '검사가 확정을 막습니다.', onPoseTask: () => {} }))).toBe('')
    expect(renderToStaticMarkup(createElement(PoseTaskLink, { confirmWhy: POSE_TASK_CONFIRM_WHY }))).toBe('')
  })
})

describe('리뷰 7. 실패 카드는 화면에 있는 단추를 안내한다', () => {
  it('모형 단계는 「AI에게 보내기」, 다시 요청 카드가 없으면 안내하지 않는다', () => {
    expect(stoppedRetryLine(run({}), { card: 'AI에게 모형 맞추기 요청', button: 'AI에게 보내기' }))
      .toBe('같은 요청을 다시 보내려면 아래 「AI에게 모형 맞추기 요청」에서 「AI에게 보내기」를 누릅니다.')
    expect(stoppedRetryLine(run({}), null)).toBeNull()
  })
})

describe('리뷰 8. 디자인 비교 단추는 일 화면의 공통 비교 막대', () => {
  it('밀어 보기와 겹쳐 보기를 공통 .seg 단추로 그리고 따로 크기를 정하지 않는다', () => {
    const pair = { before: { name: '확정 1판 · 시안 1', src: 'a.png' }, after: { name: '고른 시안 2', src: 'b.png' }, missing: null, sizeNote: null }
    const html = renderToStaticMarkup(createElement(DesignCompare, { pair }))
    expect(html).toMatch(/<div class="seg" role="group" aria-label="비교 방식">.*밀어 보기.*겹쳐 보기/)
    expect(html).not.toMatch(/style="[^"]*height/)
  })
})
