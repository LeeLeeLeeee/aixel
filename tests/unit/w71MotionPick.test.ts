import { afterEach, describe, expect, it, vi } from 'vitest'
import { pickGoing, pickMotion, resumePickMotion, stopPickMotion, withRuns } from '../../src/main/motionPick'
import { pickStepWords } from '../../src/renderer/stage/pickCards'
import { TEMPLATE_BUILD, type DrawnCutState, type MotionView, type PickJob, type PickStep } from '../../src/shared/motions'
import type { RunStartRequest } from '../../src/shared/runs'

const mock = vi.hoisted(() => ({
  open: vi.fn(), read: vi.fn(), startPick: vi.fn(), resume: vi.fn(), note: vi.fn(),
  active: vi.fn(), start: vi.fn(), settled: vi.fn(), get: vi.fn(), cancel: vi.fn(),
  result: vi.fn(), accept: vi.fn(), discard: vi.fn()
}))
vi.mock('../../src/core/stages/motions', () => ({ openMotion: mock.open }))
vi.mock('../../src/core/stages/motionPick', () => ({
  readPick: mock.read, startPick: mock.startPick, resumePick: mock.resume, notePickStop: mock.note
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
const request = { name: job.name, motion: { kind: 'library', id: 'walk', version: 1 } } as const

function view(id: string, draftHash: string | null, ...states: DrawnCutState[]) {
  return {
    picture: 'drawn', draftHash, sourceVersion: 1, selectedSourceVersion: 1, model: { template: true, blocks: [] },
    frames: states.map((state, n) => ({
      id: `${id}-${n + 1}`, durationMs: 100, preview: '', drawn: { state, pose: '', handEdited: false, poseChanged: false }
    }))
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
  it('자세 그림부터 받은 다음 컷을 그리고 기본 동작의 자세 검토 알림을 요청하지 않는다', async () => {
    startWith([step('walk')])
    mock.open.mockResolvedValueOnce(view('walk', null)).mockResolvedValueOnce(view('walk', 'pose', 'missing', 'base'))
    await pickMotion(target, request, worker, options)
    await finished()
    expect(mock.start.mock.calls.map(([request]) => [request.task, request.worker, request.seenDraftHash])).toEqual([
      [{ kind: 'stage', skipCutCleanup: false }, TEMPLATE_BUILD, null],
      [{ kind: 'stage', drawCuts: { cuts: ['walk-1'] } }, worker, 'pose']
    ])
    expect(mock.accept.mock.calls.map(([input]) => input.runId)).toEqual(['walk-pose', 'walk-draw'])
  })

  it('자세 그림만 지은 방향과 일부만 그린 방향을 남은 컷부터 잇는다', async () => {
    startWith([
      { ...step('walk', 'stopped', '자세 그림만 지음'), retry: true, drawn: { done: 1, total: 3 } },
      { ...step('walk-ne', 'stopped', '일부 컷 비어 있음'), retry: true, drawn: { done: 2, total: 3 } }
    ])
    mock.open.mockResolvedValueOnce(view('walk', 'pose', 'base', 'missing', 'missing'))
      .mockResolvedValueOnce(view('walk-ne', 'partial', 'drawn', 'missing', 'base'))
    await resumePickMotion(target, job.name, worker, options)
    await finished()
    expect(mock.start.mock.calls.map(([{ target, task }]) => [target.stageId, task])).toEqual([
      ['walk', { kind: 'stage', drawCuts: { cuts: ['walk-2', 'walk-3'] } }],
      ['walk-ne', { kind: 'stage', drawCuts: { cuts: ['walk-ne-2'] } }]
    ])
  })

  it('실행 준비 중 멈추면 그 실행을 취소하고 다음 방향을 시작하지 않는다', async () => {
    const state = startWith([step('walk'), step('walk-ne')])
    mock.open.mockResolvedValue(view('walk', 'pose', 'missing'))
    type Started = { ok: true; run: { runId: string; state: 'running' } }
    let finishStart!: (value: Started) => void
    mock.start.mockReturnValue(new Promise<Started>((resolve) => { finishStart = resolve }))
    mock.settled.mockResolvedValue({ state: 'canceled' })
    await resumePickMotion(target, job.name, worker, options)
    await vi.waitFor(() => expect(mock.start).toHaveBeenCalledOnce())
    mock.active.mockReturnValue({ task: { kind: 'stage', drawCuts: { cuts: ['walk-1'] } }, state: 'running', worker })
    expect(withRuns(target, state).steps[0].text).toBe('컷 그리는 중')
    await stopPickMotion(target, job.name)
    finishStart({ ok: true, run: { runId: 'walk-draw', state: 'running' } })
    await finished()
    expect(mock.cancel).toHaveBeenCalledWith('walk-draw', '사람이 멈춤')
    expect(mock.start).toHaveBeenCalledOnce()
    expect(mock.open).toHaveBeenCalledOnce()
    expect(mock.accept).not.toHaveBeenCalled()
    expect(mock.note).toHaveBeenLastCalledWith(target, job.name, expect.objectContaining({
      stageId: 'walk', text: '사람이 멈춤', person: true
    }))
  })

  it('방향의 단계와 컷 진행 상태를 표시한다', () => {
    expect(pickStepWords(step('walk', 'running', '자세 그림 짓는 중'))).toBe('자세 그림 짓는 중')
    expect(pickStepWords(step('walk', 'running', '컷 그리는 중'))).toBe('컷 그리는 중')
    expect(pickStepWords({ ...step('walk', 'stopped', '자세 그림만 지음'), drawn: { done: 1, total: 3 } })).toBe('자세 그림만 지음')
    expect(pickStepWords({ ...step('walk', 'stopped', '일부 컷 비어 있음'), drawn: { done: 2, total: 3 } })).toBe('일부 컷 비어 있음')
    expect(pickStepWords(step('walk', 'built', '지음'))).toBe('지음')
  })
})
