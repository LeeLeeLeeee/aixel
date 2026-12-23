import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildPastMotionReview, pickGoing, resumePickMotion, stopPickMotion, withRuns } from '../../src/main/motionPick'
import { pickStepWords } from '../../src/renderer/stage/pickCards'
import { type MotionView, type PickJob, type PickStep } from '../../src/shared/motions'
import { POSE_FIRST } from '../../src/shared/motionPlan'
import type { RunStartRequest } from '../../src/shared/runs'

const mock = vi.hoisted(() => ({
  open: vi.fn(), override: vi.fn(), read: vi.fn(), startPick: vi.fn(), resume: vi.fn(), replan: vi.fn(), note: vi.fn(),
  active: vi.fn(), start: vi.fn(), settled: vi.fn(), get: vi.fn(), cancel: vi.fn(),
  result: vi.fn(), accept: vi.fn(), discard: vi.fn(), claimed: vi.fn(),
  withStageClaim: <T>(target: unknown, work: () => Promise<T>): Promise<T> => {
    mock.claimed(target)
    return work()
  }
}))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../../src/core/stages/motionRuns', () => ({ buildPastPoseReview: mock.override }))
vi.mock('../../src/core/stages/motions', () => ({ openMotion: mock.open }))
vi.mock('../../src/core/stages/motionPick', () => ({
  readPick: mock.read, startPick: mock.startPick, resumePick: mock.resume, replanPick: mock.replan, notePickStop: mock.note
}))
vi.mock('../../src/main/runner/service', () => ({ runService: () => mock }))

const target = { root: '/library', assetId: 'hero' }
const options = { resourceRoot: '/app' }
const worker = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } } as const
const step = (stageId: string, state: PickStep['state'] = 'waiting', text = '짓기 전'): PickStep =>
  ({ stageId, dir: null, label: stageId, state, text })
const job: PickJob = {
  name: '걷기', motion: { id: 'walk', version: 1, template: 'humanoid-walk', values: null },
  stages: [{ stageId: 'walk', dir: null }, { stageId: 'walk-ne', dir: 'ne' }],
  later: [], startedAt: '2026-01-01T00:00:00.000Z', stop: null
}

function view(id: string, draftHash: string | null, picture: 'drawn' | 'parts' = 'parts') {
  return {
    picture, draftHash, sourceVersion: 1, selectedSourceVersion: 1, model: { template: true, blocks: [] },
    frames: [{ id: `${id}-1`, durationMs: 100, preview: '' }]
  } satisfies Pick<MotionView, 'picture' | 'draftHash' | 'sourceVersion' | 'selectedSourceVersion' | 'frames'> & { model: Pick<NonNullable<MotionView['model']>, 'template' | 'blocks'> }
}

function startWith(steps: PickStep[]) {
  const state = { ...job, steps }
  mock.startPick.mockResolvedValue({ job, resumed: false })
  mock.resume.mockResolvedValue({ job, resumed: true })
  mock.read.mockResolvedValue(state)
  mock.start.mockImplementation(async ({ task, target, worker }: RunStartRequest) => ({
    ok: true, run: { runId: `${target.stageId}-${task.kind === 'stage' && task.drawCuts ? 'draw' : 'pose'}`, task, worker, state: 'done', decision: 'waiting' }
  }))
  mock.result.mockResolvedValue({ aiHash: 'ai', draftHash: 'person' })
  mock.accept.mockResolvedValue({ ok: true })
  return state
}

const finished = () => vi.waitFor(() => expect(pickGoing(target, job.name)).toBe(false))

afterEach(() => vi.resetAllMocks())

describe('W71 짓기', () => {
  it('AI가 컷을 그리던 옛 동작은 짓지 않고 자세를 먼저 정하라고 남긴다', async () => {
    startWith([step('walk')])
    mock.open.mockResolvedValue(view('walk', 'pose', 'drawn'))
    await resumePickMotion(target, job.name, worker, options)
    await finished()
    expect(mock.start).not.toHaveBeenCalled()
    expect(mock.note).toHaveBeenLastCalledWith(target, job.name, expect.objectContaining({ stageId: 'walk', text: `walk · ${POSE_FIRST}` }))
  })

  it('다른 방향도 반복 경계에 막혀 있으면 다시 계획한 방향을 먼저 만든다', async () => {
    const boundary = { ...step('walk-e', 'stopped'), loop: ['first', 'last'] }
    startWith([step('walk', 'built'), boundary, step('walk-ne')])
    mock.replan.mockResolvedValue(true)
    mock.open.mockResolvedValue(view('walk-ne', 'ready'))

    const change = { stageId: 'walk-ne', hash: 'plan', keep: ['first', 'middle'] }
    await resumePickMotion(target, job.name, worker, options, change)
    await finished()
    expect(new Set(mock.open.mock.calls.map(([input]) => input.stageId))).toEqual(new Set(['walk-ne']))
    expect(mock.note).toHaveBeenLastCalledWith(target, job.name, expect.objectContaining({ stageId: boundary.stageId }))
  })

  it.each(['queued', 'running', 'waiting'] as const)('컷 재요청 %s 중에는 짓기 기록을 그대로 둔다', async (state) => {
    const stopped = { ...step('walk', 'stopped', '일부 컷 비어 있음'), retry: true }
    const job = startWith([stopped])
    mock.active.mockReturnValue({
      task: { kind: 'redo', redo: { kind: 'cuts', frameIds: ['walk-3'] } },
      state: state === 'waiting' ? 'done' : state,
      decision: state === 'waiting' ? 'waiting' : null
    })

    expect(withRuns(target, job)).toMatchObject({
      running: false, steps: [{ ...stopped, redo: { state, frameId: 'walk-3' } }]
    })
    await expect(resumePickMotion(target, job.name, worker, options)).rejects.toThrow('컷 재요청을 마치고')
    await finished()
    expect(mock.resume).not.toHaveBeenCalled()
    expect(mock.note).not.toHaveBeenCalled()
  })

  it.each(['drawn', 'parts'] as const)('짓기 기록 없는 %s 동작에서 검토를 넘길 때 진행 콜백을 넘긴다', async (picture) => {
    const here = { ...target, stageId: 'walk' }
    const input = { runId: 'refusal', seenDraftHash: null }
    const onProgress = vi.fn()
    mock.open.mockResolvedValue({ ...view('walk', null), picture, name: job.name })
    mock.read.mockResolvedValue(null)
    await buildPastMotionReview(here, input, options, onProgress)
    // review-runrace2 3: the build into the motion's stage holds a claim.
    expect(mock.claimed).toHaveBeenCalledWith(here)
    expect(mock.override).toHaveBeenCalledWith(here, input, options, onProgress)
    expect(mock.resume).not.toHaveBeenCalled()
  })

  it('실행 준비 중 멈추면 그 실행을 취소하고 다음 방향을 시작하지 않는다', async () => {
    startWith([step('walk'), step('walk-ne')])
    mock.open.mockResolvedValue(view('walk', null))
    type Started = { ok: true; run: { runId: string; state: 'running' } }
    let finishStart!: (value: Started) => void
    mock.start.mockReturnValue(new Promise<Started>((resolve) => { finishStart = resolve }))
    mock.settled.mockResolvedValue({ state: 'canceled' })
    await resumePickMotion(target, job.name, worker, options)
    await vi.waitFor(() => expect(mock.start).toHaveBeenCalledOnce())
    await stopPickMotion(target, job.name)
    finishStart({ ok: true, run: { runId: 'walk-pose', state: 'running' } })
    await finished()
    expect(mock.cancel).toHaveBeenCalledWith('walk-pose', '사람이 멈춤')
    expect(mock.start).toHaveBeenCalledOnce()
    expect(mock.open).toHaveBeenCalledOnce()
    expect(mock.accept).not.toHaveBeenCalled()
    expect(mock.note).toHaveBeenLastCalledWith(target, job.name, expect.objectContaining({
      stageId: 'walk', text: '사람이 멈춤', person: true
    }))
  })

  it('방향의 단계와 컷 진행 상태를 표시한다', () => {
    expect(pickStepWords(step('walk', 'running', '자세 그림 짓는 중'))).toBe('자세 그림 만드는 중')
    expect(pickStepWords(step('walk', 'running', '컷 그리는 중'))).toBe('컷 그리는 중')
    expect(pickStepWords({ ...step('walk', 'stopped', '자세 그림만 지음'), drawn: { done: 1, total: 3 } })).toBe('자세 그림만 만듦')
    expect(pickStepWords({ ...step('walk', 'stopped', '일부 컷 비어 있음'), drawn: { done: 2, total: 3 } })).toBe('일부 컷 비어 있음')
    expect(pickStepWords(step('walk', 'built', '지음'))).toBe('만들기 완료')
  })
})
