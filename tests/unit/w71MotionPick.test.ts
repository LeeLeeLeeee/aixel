import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildPastMotionReview, pickGoing, pickMotion, resumePickMotion, stopPickMotion, withRuns } from '../../src/main/motionPick'
import { pickStepWords } from '../../src/renderer/stage/pickCards'
import { TEMPLATE_BUILD, type DrawnCutState, type MotionView, type PickInfo, type PickJob, type PickStep } from '../../src/shared/motions'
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
    const state = startWith([step('walk')])
    const start = mock.start.getMockImplementation()!
    const progress: PickInfo['jobs'][number]['progress'][] = []
    mock.start.mockImplementation(async (request: RunStartRequest) => {
      const answer = await start(request)
      const counts = request.task.kind === 'stage' && request.task.drawCuts ? { done: null, total: null } : { done: 3, total: 4 }
      mock.active.mockReturnValueOnce({ ...answer.run, state: 'running', progress: counts })
      progress.push(withRuns(target, state).progress)
      return answer
    })
    mock.open.mockResolvedValueOnce(view('walk', null)).mockResolvedValueOnce(view('walk', 'pose', 'missing', 'base'))
      .mockResolvedValueOnce(view('walk', 'drawn', 'drawn', 'base'))
    await pickMotion(target, request, worker, options)
    await finished()
    expect(mock.start.mock.calls.map(([request]) => [request.task, request.worker, request.seenDraftHash])).toEqual([
      [{ kind: 'stage', skipCutCleanup: false }, TEMPLATE_BUILD, null],
      [{ kind: 'stage', drawCuts: { cuts: ['walk-1'] } }, worker, 'pose']
    ])
    expect(mock.accept.mock.calls.map(([input]) => input.runId)).toEqual(['walk-pose', 'walk-draw'])
    const startedAt = progress[0]?.startedAt
    expect(startedAt).toEqual(expect.any(String))
    expect(progress).toEqual([
      { startedAt, phase: '자세 그림 짓는 중(3/4컷)' },
      { startedAt, phase: '컷 그리는 중(1컷)' }
    ])
    expect(withRuns(target, state).progress).toBeUndefined()
  })

  it('자세 그림만 지은 방향과 일부만 그린 방향을 남은 컷부터 잇는다', async () => {
    startWith([
      { ...step('walk', 'stopped', '자세 그림만 지음'), retry: true, drawn: { done: 1, total: 3 } },
      { ...step('walk-ne', 'stopped', '일부 컷 비어 있음'), retry: true, drawn: { done: 2, total: 3 } }
    ])
    mock.open.mockResolvedValueOnce(view('walk', 'pose', 'base', 'missing', 'missing'))
      .mockResolvedValueOnce(view('walk', 'drawn', 'base', 'drawn', 'drawn'))
      .mockResolvedValueOnce(view('walk-ne', 'partial', 'drawn', 'missing', 'base'))
      .mockResolvedValueOnce(view('walk-ne', 'drawn', 'drawn', 'drawn', 'base'))
    await resumePickMotion(target, job.name, worker, options)
    await finished()
    expect(mock.start.mock.calls.map(([{ target, task }]) => [target.stageId, task])).toEqual([
      ['walk', { kind: 'stage', drawCuts: { cuts: ['walk-2', 'walk-3'] } }],
      ['walk-ne', { kind: 'stage', drawCuts: { cuts: ['walk-ne-2'] } }]
    ])
  })

  it('다른 방향도 반복 경계에 막혀 있으면 다시 계획한 방향을 먼저 만든다', async () => {
    const boundary = { ...step('walk-e', 'stopped'), loop: ['first', 'last'] }
    startWith([step('walk', 'built'), boundary, step('walk-ne')])
    mock.replan.mockResolvedValue(true)
    mock.open.mockResolvedValue(view('walk-ne', 'ready', 'base'))

    const change = { stageId: 'walk-ne', hash: 'plan', keep: ['first', 'middle'] }
    await resumePickMotion(target, job.name, worker, options, change)
    await finished()
    expect(mock.open.mock.calls.map(([input]) => input.stageId)).toEqual(['walk-ne'])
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

  it('검토를 넘긴 방향의 빈 컷을 그린 뒤 남은 방향도 짓는다', async () => {
    startWith([{ ...step('walk', 'stopped'), retry: true }, step('walk-ne')])
    const rejected = { ...view('walk', null), name: job.name }
    const pose = view('walk', 'pose', 'missing')
    const drawn = view('walk', 'drawn', 'drawn')
    mock.open.mockImplementation(async ({ stageId }: { stageId: string }) => {
      if (stageId === 'walk-ne') return view('walk-ne', 'ready', 'base')
      if (mock.accept.mock.calls.length) return drawn
      return mock.override.mock.calls.length ? pose : rejected
    })
    mock.get.mockReturnValue({ worker })
    const here = { ...target, stageId: 'walk' }
    const input = { runId: 'refusal', seenDraftHash: null }
    await buildPastMotionReview(here, input, options)
    await finished()
    // review-runrace2 3: the build into a drawn motion's stage holds a claim, as the rig build does.
    expect(mock.claimed).toHaveBeenCalledWith(here)
    expect(mock.override).toHaveBeenCalledWith(here, input, options, expect.any(Function))
    expect(mock.open).toHaveBeenCalledWith({ ...target, stageId: 'walk-ne' })
    expect(mock.start).toHaveBeenCalledWith({
      target: here, task: { kind: 'stage', drawCuts: { cuts: ['walk-1'] } }, worker, seenDraftHash: 'pose'
    })
  })

  it.each(['drawn', 'parts'] as const)('짓기 기록 없는 %s 동작에서 검토를 넘길 때 진행 콜백을 넘긴다', async (picture) => {
    const here = { ...target, stageId: 'walk' }
    const input = { runId: 'refusal', seenDraftHash: null }
    const onProgress = vi.fn()
    mock.open.mockResolvedValue({ ...view('walk', null), picture, name: job.name })
    mock.read.mockResolvedValue(null)
    await buildPastMotionReview(here, input, options, onProgress)
    expect(mock.override).toHaveBeenCalledWith(here, input, options, onProgress)
    expect(mock.resume).not.toHaveBeenCalled()
  })

  it('결과에서 비워 둔 컷이 있으면 남은 방향을 시작하기 전에 멈춘다', async () => {
    startWith([step('walk'), step('walk-ne')])
    mock.open.mockResolvedValueOnce(view('walk', 'pose', 'missing', 'missing'))
      .mockResolvedValueOnce(view('walk', 'partial', 'drawn', 'missing'))
    await resumePickMotion(target, job.name, worker, options)
    await finished()
    expect(mock.start).toHaveBeenCalledOnce()
    expect(mock.note).toHaveBeenLastCalledWith(target, job.name, expect.objectContaining({
      text: expect.stringContaining('빈 컷 1개가 남았습니다.')
    }))
  })

  it('손질 때문에 받지 못한 결과를 버리고 다시 누르면 빈 컷만 보낸다', async () => {
    startWith([{ ...step('walk', 'stopped'), retry: true }])
    mock.open.mockResolvedValueOnce(view('walk', 'pose', 'missing', 'missing'))
      .mockResolvedValueOnce(view('walk', 'hand', 'drawn', 'missing'))
      .mockResolvedValueOnce(view('walk', 'finished', 'drawn', 'drawn'))
    mock.accept.mockResolvedValueOnce({ ok: false, error: '그사이 컷을 손질했습니다.' })
    mock.discard.mockResolvedValue({ ok: true })
    await resumePickMotion(target, job.name, worker, options)
    await finished()
    expect(mock.discard).toHaveBeenCalledWith('walk-draw')
    expect(mock.note).toHaveBeenLastCalledWith(target, job.name, expect.objectContaining({
      text: expect.stringMatching(/그사이 컷을 손질했습니다.*결과를 버렸습니다.*이어서 짓기/)
    }))
    await resumePickMotion(target, job.name, worker, options)
    await finished()
    expect(mock.start.mock.calls.map(([{ task }]) => task)).toEqual([
      { kind: 'stage', drawCuts: { cuts: ['walk-1', 'walk-2'] } },
      { kind: 'stage', drawCuts: { cuts: ['walk-2'] } }
    ])
  })

  it('결과를 읽거나 버리기 어려우면 그 방향의 버리기를 안내한다', async () => {
    startWith([step('walk')])
    mock.open.mockResolvedValue(view('walk', 'pose', 'missing'))
    mock.result.mockRejectedValue(new Error('미리보기 파일을 읽지 못했습니다.'))
    mock.discard.mockResolvedValue({ ok: false, error: '결과 처리 중입니다.' })
    await resumePickMotion(target, job.name, worker, options)
    await finished()
    expect(mock.discard).toHaveBeenCalledWith('walk-draw')
    expect(mock.note).toHaveBeenLastCalledWith(target, job.name, expect.objectContaining({
      stageId: 'walk', runId: 'walk-draw',
      text: expect.stringMatching(/미리보기 파일을 읽지 못했습니다.*이 방향을 열어 실행 결과에서 「버리기」/)
    }))
  })

  it('대기열의 컷 실행을 그리는 중으로 표시하지 않는다', () => {
    const state = startWith([step('walk')])
    mock.active.mockReturnValue({ task: { kind: 'stage', drawCuts: { cuts: ['walk-1'] } }, state: 'queued', worker, progress: { done: null, total: null } })
    expect(withRuns(target, state).steps[0].text).toBe('컷 그리기 대기 중')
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
    mock.active.mockReturnValue({ task: { kind: 'stage', drawCuts: { cuts: ['walk-1'] } }, state: 'running', worker, progress: { done: null, total: null } })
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
    expect(pickStepWords(step('walk', 'running', '자세 그림 짓는 중'))).toBe('자세 그림 만드는 중')
    expect(pickStepWords(step('walk', 'running', '컷 그리는 중'))).toBe('컷 그리는 중')
    expect(pickStepWords({ ...step('walk', 'stopped', '자세 그림만 지음'), drawn: { done: 1, total: 3 } })).toBe('자세 그림만 만듦')
    expect(pickStepWords({ ...step('walk', 'stopped', '일부 컷 비어 있음'), drawn: { done: 2, total: 3 } })).toBe('일부 컷 비어 있음')
    expect(pickStepWords(step('walk', 'built', '지음'))).toBe('만들기 완료')
  })
})
