import { describe, expect, it } from 'vitest'
import type { CharacterTasksView } from '../../src/shared/characterTasks'
import type { PickInfo } from '../../src/shared/motions'
import { runNeedsLogin, type RunView } from '../../src/shared/runs'
import { touchStageId } from '../../src/renderer/editor/StagePanels'
import { DRAWN_FIT_STOP } from '../../src/shared/motions'
import { directionsToDraw, liveStop, motionRunEnd, pressEnd, pressResult, pressRun, pressStopStage, runEndWhy, stillAtMotionStart } from '../../src/renderer/workspace/assets/motionRunEnd'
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
  it('새 동작 화면은 고른 이름과 방향의 실행만 보여 주고, 이어 만들기는 중단된 실행을 찾는다', () => {
    const active = job({ running: true })
    const running = run('live', west, { state: 'running', decision: null })
    const failed = run('login', east, { state: 'failed', decision: null, failure: { reason: 'not logged in', detail: null } })
    const runs = [running, run('later', east), failed]
    expect(pressRun(active, '걷기', 'w', runs)).toBeUndefined()
    expect(pressRun(active, active.name, 'e', runs)).toBeUndefined()
    expect(pressRun(active, active.name, 'w', runs)).toBe(running)
    const stopped = job({ stop: { stageId: east, text: '로그인 실패', at: 'now', runId: failed.runId } })
    expect(pressRun(stopped, stopped.name, 'e', runs)).toBe(failed)
    expect(runNeedsLogin(pressRun(stopped, stopped.name, 'e', runs))).toBe(true)
    expect(pressRun(stopped, stopped.name, null, runs)).toBeUndefined()
  })

  it('keeps the motion the person opened while the start request was delayed', () => {
    const newMotion = { kind: 'new', name: '쓰러짐' }
    expect(stillAtMotionStart(newMotion, newMotion, null, null)).toBe(true)
    const otherMotion = { kind: 'motion', name: '걷기', stageId: west }
    expect(stillAtMotionStart(newMotion, otherMotion, null, null)).toBe(false)
    expect(stillAtMotionStart(newMotion, newMotion, null, 'e')).toBe(false)
  })

  it('selects the later failed direction after the base direction has finished', () => {
    const failed = run('login', east, { state: 'failed', failure: { reason: 'not logged in', detail: null } })
    const runs = [failed, run('built', base, { decision: 'accepted' })]
    const stopped = job({ stop: { stageId: east, text: '실패', at: 'now', runId: failed.runId } })
    const direction = pressStopStage(stopped, runs)
    expect(direction).toEqual({ dir: 'e', stageId: east })
    expect(runNeedsLogin(pressRun(stopped, stopped.name, direction?.dir ?? null, runs))).toBe(true)
  })

  it('ignores past authentication failures and generation counts for a stop before the run starts', () => {
    const prior = run('old', east, { state: 'failed', failure: { reason: 'not logged in', detail: null } })
    prior.progress.generation = { count: 2, limit: 1 }
    const stopped = job({ stop: { stageId: east, text: '계획 검사', at: 'now' } })
    expect(pressRun(stopped, stopped.name, 'e', [prior])).toBeUndefined()
  })

  it('1 · 멈춘 만들기의 결과는 그 만들기가 멈춘 실행으로만 찾고, 상태는 그 결과를 따른다', () => {
    const stopped = job({ stop: { stageId: east, text: `오른쪽 · 컷 그리기 멈춤: ${DRAWN_FIT_STOP}`, at: 'now', runId: 'r-east' } })
    const runs = [run('r-east', east), run('r-west', west, { baseHash: 'h2' }), run('r-base', base, { decision: 'accepted' })]
    expect(pressResult(stopped, runs)).toEqual({ stageId: east, dir: 'e', runId: 'r-east', checkStopped: true })
    expect(RUN_END_WORDS[pressEnd(stopped, runs)!]).toBe('검사에서 멈춤')
    // 리뷰 1: 동쪽 만들기가 실패한 뒤 서쪽을 따로 그려 둔 결과는 이 만들기의 것이 아니다.
    const failedEast = job({ stop: { stageId: east, text: '오른쪽 · 실패', at: 'now', runId: 'f-east' } })
    const eastFailed = run('f-east', east, { state: 'failed', decision: null, failure: { reason: 'Codex가 그림을 만들지 않고 끝났습니다', detail: null } })
    expect(pressResult(failedEast, [eastFailed, run('r-west', west)])).toBeNull()
    expect(pressEnd(failedEast, [eastFailed, run('r-west', west)])).toBe('failed')
    // 크기·잘림이 아닌 까닭으로 남은 결과는 「결과 받기 전」.
    expect(pressEnd(job({ stop: { stageId: east, text: '받기 실패', at: 'now', runId: 'r-east' } }), runs)).toBe('waiting')
    // 아직 만드는 중이면 결과는 만들기가 받는다.
    expect(pressResult({ ...stopped, running: true }, runs)).toBeNull()
  })

  it('1 · 리뷰 7: 멈춘 결과를 받거나 버리면 그 멈춤은 끝난 것으로 본다', () => {
    const stopped = job({ stop: { stageId: east, text: `오른쪽 · 컷 그리기 멈춤: ${DRAWN_FIT_STOP}`, at: 'now', runId: 'r-east' } })
    for (const decision of ['discarded', 'accepted'] as const) {
      const runs = [run('r-east', east, { decision })]
      expect(pressResult(stopped, runs)).toBeNull()
      expect(liveStop(stopped, runs)).toBeNull()
      expect(pressEnd(stopped, runs)).toBeNull()
    }
    expect(liveStop(stopped, [run('r-east', east)])).toEqual(stopped.stop)
  })

  it('2 · 계획 검사와 자세 검토 거절은 실행 전후 모두 「검사에서 멈춤」', () => {
    const plan = job({ stop: { stageId: base, text: '기준 방향 · 계획 검사에서 막힘: 6번이 1번과 같음', at: 'now' } })
    expect(pressEnd(plan, [])).toBe('checkStopped')
    const refusedRun = run('r-ref', base, { state: 'failed', decision: null, failure: { reason: '자세 검토 거절', detail: '공격으로 읽히지 않음', kind: 'pose-refused' } })
    expect(pressEnd(job({ stop: { stageId: base, text: '거절', at: 'now', runId: 'r-ref' } }), [refusedRun])).toBe('checkStopped')
    expect(pressEnd(job({ steps: [{ stageId: base, dir: null, label: '기준 방향', state: 'stopped', text: '거절', refused: true }] }), [])).toBe('checkStopped')
    // The motion's own refusal is its check state, not 「실행 실패」.
    expect(motionRunEnd([refusedRun], 'h1', true)).toBeNull()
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

  it('5 · 실패와 그만둠은 보이는 것에 대한 마지막 그리기만, 지나간 것은 가리지 않는다', () => {
    const cutsRun = (patch: Partial<RunView>) => run('f', base, { state: 'failed', decision: null, failure: { reason: 'Codex가 그림을 만들지 않고 끝났습니다', detail: null }, ...patch })
    const failed = cutsRun({})
    expect(motionRunEnd([failed], 'h1', false)).toEqual({ end: 'failed', run: failed })
    expect(runEndWhy(failed)).toBe('Codex가 그림을 만들지 않고 끝났습니다')
    const canceled = run('c', base, { state: 'canceled', decision: null, cancelReason: '사람이 멈춤' })
    expect(motionRunEnd([canceled], 'h1', false)?.end).toBe('canceled')
    // Drawn or taken since: past. A later check run does not hide it; a later good drawing does.
    expect(motionRunEnd([failed], 'h-new', false)).toBeNull()
    expect(motionRunEnd([run('k', base, { task: { kind: 'check', question: '검토' }, state: 'done', decision: 'accepted' }), failed], 'h1', false)?.end).toBe('failed')
    expect(motionRunEnd([run('ok', base, { decision: 'accepted' }), failed], 'h1', false)).toBeNull()
    // 리뷰 3: 첫 만들기의 baseHash는 새 작업본의 것이라 작업본(없음)과 비교하지 않는다. 만들기가 아직 필요하면 지금 일.
    const build = cutsRun({ task: { kind: 'stage' }, baseHash: 'ai-draft' })
    expect(motionRunEnd([build], null, true)?.end).toBe('failed')
    expect(motionRunEnd([build], 'h1', false)).toBeNull()
    // The press: the person's 그만두기, or its failed run.
    expect(pressEnd(job({ stop: { stageId: base, text: '사람이 멈춤', at: 'now', person: true } }), [])).toBe('canceled')
    expect(pressEnd(job({ stop: { stageId: base, text: '실패', at: 'now', runId: 'f' } }), [failed])).toBe('failed')
  })
})
