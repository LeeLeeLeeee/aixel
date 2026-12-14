import { describe, expect, it } from 'vitest'
import type { CharacterTaskView } from '../../src/shared/characterTasks'
import type { RunView } from '../../src/shared/runs'
import type { StageDef, StageGraph, StageView } from '../../src/shared/stages'
import { stageSituation, taskCheckStage, taskStopped, titleLine } from '../../src/renderer/stage/stageModel'
import { versionSource } from '../../src/renderer/stage/tasks/TaskPieces'
import { designComparePair, type PreviewEntry } from '../../src/renderer/stage/tasks/DesignTask'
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
    expect(stoppedRetryLine(run({}))).toBe('같은 요청을 다시 보내려면 아래 「다시 요청」에서 「Codex에 다시 요청」을 누릅니다.')
    expect(stoppedRetryLine(run({ worker: { type: 'app', job: 'script', name: '정리' } }))).toBeNull()
  })
})

describe('14. 디자인 시안과 확정 판 견주기', () => {
  const view = (preview: string) => ({ preview }) as unknown as Extract<PreviewEntry, { state: 'done' }>['view']
  const done = (preview: string): PreviewEntry => ({ state: 'done', token: 1, size: '', view: view(preview) })
  const cand = (id: string, number: number) => ({ id, number }) as NonNullable<StageView['design']>['candidates'][number]
  const design = (confirmed: { version: number; candidateId: string }[]): StageView['design'] => ({ candidates: [cand('c1', 1), cand('c2', 2)], pickedId: null, confirmed })
  const entries = { c1: done('one.png'), c2: done('two.png') }
  it('확정한 판이 없으면 견주지 않는다', () => {
    expect(designComparePair(design([]), entries, 'c2')).toBeNull()
  })
  it('다른 시안을 고르면 확정 판이 아래, 고른 시안이 위', () => {
    expect(designComparePair(design([{ version: 1, candidateId: 'c1' }]), entries, 'c2')).toEqual({
      before: { name: '확정 1판 · 시안 1', src: 'one.png' }, after: { name: '고른 시안 2', src: 'two.png' }, missing: null
    })
  })
  it('확정한 시안을 고른 채면 확정 판만 보이고 까닭을 말한다', () => {
    expect(designComparePair(design([{ version: 1, candidateId: 'c1' }]), entries, 'c1')).toMatchObject({ after: null, missing: '다른 시안을 고르면 확정한 시안 1과 견줍니다.' })
    expect(designComparePair(design([{ version: 1, candidateId: 'c1' }]), { c1: done('one.png') }, 'c2')).toMatchObject({ missing: '고른 시안의 게임 크기 미리보기를 계산하는 중입니다.' })
  })
})
