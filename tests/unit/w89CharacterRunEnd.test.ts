import { describe, expect, it } from 'vitest'
import type { CharacterTasksView } from '../../src/shared/characterTasks'
import type { PickInfo } from '../../src/shared/motions'
import type { RunView } from '../../src/shared/runs'
import { touchStageId } from '../../src/renderer/editor/StagePanels'
import { directionsToDraw, motionRunEnd, pressEnd, pressResults, resultToOpen, runEndWhy } from '../../src/renderer/workspace/assets/motionRunEnd'
import { RUN_END_WORDS } from '../../src/renderer/workspace/runEndWords'

type Job = PickInfo['jobs'][number]
const base = 'motion-00000000-0000-0000-0000-000000000001'
const east = 'motion-00000000-0000-0000-0000-000000000002'
const west = 'motion-00000000-0000-0000-0000-000000000003'

function run(runId: string, stageId: string, patch: Partial<RunView> = {}): RunView {
  return {
    runId, number: 1, target: { root: '/lib', assetId: 'a', stageId },
    task: { kind: 'stage', drawCuts: { cuts: ['c1'] } }, worker: { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } },
    state: 'done', decision: 'waiting', stopping: false, ahead: null, queuedAt: '2026-12-18T00:00:00Z', startedAt: null, endedAt: null,
    progress: { done: null, total: null, lastLine: '', lastLineAt: null },
    message: null, failure: null, cancelReason: null, baseHash: 'h1', refused: [], lateResultRefused: false, ...patch
  }
}

function job(patch: Partial<Job> = {}): Job {
  return {
    name: '쓰러짐', motion: { id: 'm', version: 1, template: null, values: null },
    stages: [{ stageId: base, dir: null }, { stageId: east, dir: 'e' }, { stageId: west, dir: 'w' }],
    later: [], startedAt: '2026-12-18T00:00:00Z', stop: null, steps: [], ...patch
  }
}

describe('W89 a1 · 캐릭터 작업 화면의 실행 끝 상태', () => {
  it('1 · 크기·잘림 검사로 멈춘 컷 결과는 「검사에서 멈춤」, 보던 방향 결과를 먼저 열고 여러 방향을 센다', () => {
    const stopped = job({ stop: { stageId: east, text: '오른쪽 · 컷 그리기 멈춤: 그림 크기나 잘림을 확인해 주세요.', at: 'now', runId: 'r-east' } })
    const runs = [run('r-east', east), run('r-west', west, { baseHash: 'h2' }), run('r-base', base, { decision: 'accepted' })]
    const results = pressResults(stopped, runs)
    expect(results.map(({ stageId, checkStopped }) => [stageId, checkStopped])).toEqual([[east, true], [west, false]])
    expect(pressEnd(stopped, runs)).toBe('checkStopped')
    expect(RUN_END_WORDS[pressEnd(stopped, runs)!]).toBe('검사에서 멈춤')
    // The direction shown first, else the press's first result.
    expect(resultToOpen(results, 'w')?.stageId).toBe(west)
    expect(resultToOpen(results, null)?.stageId).toBe(east)
    // Not stopped on a check: the result only waits.
    expect(pressEnd(job(), [run('r-west', west)])).toBe('waiting')
    // A press still going takes its own results; a result of another kind (컷 다시 요청) is not the press's.
    expect(pressResults({ ...stopped, running: true }, runs)).toEqual([])
    expect(pressResults(job(), [run('redo', east, { task: { kind: 'redo', redo: { kind: 'cuts', frameIds: ['c1'], reason: '' } } })])).toEqual([])
  })

  it('2 · 계획 검사와 자세 검토 거절은 실행 전후 모두 「검사에서 멈춤」', () => {
    const plan = job({ stop: { stageId: base, text: '기준 방향 · 계획 검사에서 막힘: 6번이 1번과 같음', at: 'now' } })
    expect(pressEnd(plan, [])).toBe('checkStopped')
    const refusedRun = run('r-ref', base, { state: 'failed', decision: null, failure: { reason: '자세 검토 거절', detail: '공격으로 읽히지 않음', kind: 'pose-refused' } })
    expect(pressEnd(job({ stop: { stageId: base, text: '거절', at: 'now', runId: 'r-ref' } }), [refusedRun])).toBe('checkStopped')
    expect(pressEnd(job({ steps: [{ stageId: base, dir: null, label: '기준 방향', state: 'stopped', text: '거절', refused: true }] }), [])).toBe('checkStopped')
    // The motion's own refusal is its check state, not 「실행 실패」.
    expect(motionRunEnd([refusedRun], 'h1')).toBeNull()
  })

  it('3 · 방향을 더 그리는 캐릭터는 방향 그림 판이 없으면 그 단계가 다음 일', () => {
    const tasks = (ids: string[], confirmed: string[]): Pick<CharacterTasksView, 'graph' | 'stages'> => ({
      graph: { stages: ids.map((id) => ({ id })) } as unknown as CharacterTasksView['graph'], // only the ids are read
      stages: ids.map((id) => ({ def: { id }, versions: confirmed.includes(id) ? [{}] : [] })) as unknown as CharacterTasksView['stages']
    })
    expect(directionsToDraw(tasks(['05-joints', '06-parts', '07-directions'], ['06-parts']))).toBe(true)
    expect(directionsToDraw(tasks(['05-joints', '06-parts', '07-directions'], ['07-directions']))).toBe(false)
    expect(directionsToDraw(tasks(['05-joints', '06-parts'], []))).toBe(false)
  })

  it('4 · 동작은 일반 단계로 읽지 않고, 일반 단계는 그대로 읽는다', () => {
    expect(touchStageId(base)).toBeNull()
    expect(touchStageId('06-parts')).toBe('06-parts')
    expect(touchStageId('motion-없는-단계')).toBe('motion-없는-단계')
    expect(touchStageId(undefined)).toBe('04-touch')
  })

  it('5 · 실패와 그만둠은 지금 작업본의 마지막 그리기만, 지나간 것은 가리지 않는다', () => {
    const failed = run('f', base, { state: 'failed', decision: null, failure: { reason: 'Codex가 그림을 만들지 않고 끝났습니다', detail: null } })
    expect(motionRunEnd([failed], 'h1')).toEqual({ end: 'failed', run: failed })
    expect(runEndWhy(failed)).toBe('Codex가 그림을 만들지 않고 끝났습니다')
    const canceled = run('c', base, { state: 'canceled', decision: null, cancelReason: '사람이 멈춤' })
    expect(motionRunEnd([canceled], 'h1')?.end).toBe('canceled')
    // Drawn or taken since: past. A later check run does not hide it; a later good drawing does.
    expect(motionRunEnd([failed], 'h-new')).toBeNull()
    expect(motionRunEnd([run('k', base, { task: { kind: 'check', question: '검토' }, state: 'done', decision: 'accepted' }), failed], 'h1')?.end).toBe('failed')
    expect(motionRunEnd([run('ok', base, { decision: 'accepted' }), failed], 'h1')).toBeNull()
    // The press: the person's 그만두기, or its failed run.
    expect(pressEnd(job({ stop: { stageId: base, text: '사람이 멈춤', at: 'now', person: true } }), [])).toBe('canceled')
    expect(pressEnd(job({ stop: { stageId: base, text: '실패', at: 'now', runId: 'f' } }), [failed])).toBe('failed')
  })
})
