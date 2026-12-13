import { describe, expect, it } from 'vitest'
import type { CharacterTaskVersion, CharacterTaskView } from '../../src/shared/characterTasks'
import type { RunView } from '../../src/shared/runs'
import type { StageDef, StageView } from '../../src/shared/stages'
import { taskEntryStage, taskScreenFor } from '../../src/renderer/stage/stageModel'
import { taskBasis, taskChip, taskSub } from '../../src/renderer/stage/words'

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
  it('opens 디자인 고르기 and 픽셀 손질 on the task screen from any of their stages', () => {
    expect(taskScreenFor(view, '01-design')).toBe('design')
    expect(taskScreenFor(view, '02-pixel')).toBe('pixel')
    expect(taskScreenFor(view, '03-clean')).toBe('pixel')
    expect(taskScreenFor(view, '04-touch')).toBe('pixel')
  })
  it('keeps 자세 확인, directions, motions and assets without tasks on the stage screen in 1차', () => {
    expect(taskScreenFor(view, '05-joints')).toBeNull()
    expect(taskScreenFor(view, '07-directions')).toBeNull()
    expect(taskScreenFor({ tasks: [] }, '04-touch')).toBeNull()
    expect(taskScreenFor(null, '01-design')).toBeNull()
  })
  it('opens a task on its first stage with work left, else on its representative stage', () => {
    expect(taskEntryStage(POSE, [stage('mannequin', 'confirmed'), stage('05-joints', 'review'), stage('06-parts')])).toBe('05-joints')
    expect(taskEntryStage(PIXEL, [stage('02-pixel', 'confirmed'), stage('03-clean', 'confirmed'), stage('04-touch', 'confirmed')])).toBe('04-touch')
    // A stage the graph does not have (no 모형) is passed over.
    expect(taskEntryStage(POSE, [stage('05-joints', 'confirmed'), stage('06-parts', 'review')])).toBe('06-parts')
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
