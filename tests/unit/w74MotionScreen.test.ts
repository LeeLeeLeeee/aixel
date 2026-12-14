import { describe, expect, it } from 'vitest'
import type { MotionView, PickInfo } from '../../src/shared/motions'
import type { RunView } from '../../src/shared/runs'
import { activeMotionBuild, drawingReceipt, drawingRetries, paintedCutIndex } from '../../src/renderer/stage/MotionScreen'

const stageId = 'motion-00000000-0000-0000-0000-000000000001'
const frames: MotionView['frames'] = ['a', 'b', 'c'].map((id) => ({
  id, durationMs: 100, preview: '',
  drawn: { state: 'drawn', handEdited: false, poseChanged: false, pose: '' }
}))

function drawing(runId: string, cuts: string[], decision: RunView['decision'], state: RunView['state'] = 'done'): RunView {
  return {
    runId, number: 1, target: { root: '/lib', assetId: 'a', stageId },
    task: { kind: 'stage', drawCuts: { cuts } }, worker: { type: 'app', job: 'render', name: '컷 그리기' }, state, decision,
    stopping: false, ahead: null, queuedAt: '2026-11-03T00:00:00Z', startedAt: null, endedAt: null,
    progress: { done: null, total: null, lastLine: '', lastLineAt: null },
    message: null, failure: null, cancelReason: null, baseHash: null, refused: [], lateResultRefused: false
  }
}

describe('W74 써 보기 · 동작', () => {
  it('겹친 칸은 현재 보고 있는 컷과 무관하게 실행 대상 컷을 가리킨다', () => {
    expect(paintedCutIndex(frames, 'b')).toBe(1)
    expect(paintedCutIndex(frames, '없어진 컷')).toBe(-1)
  })

  it('실행 대상으로 보낸 컷 중에서만 받은 컷과 비어 온 컷을 나눈다', () => {
    const run = drawing('partial', ['a', 'c'], 'waiting')
    const drawnHistory = { since: '2026-11-02T00:00:00Z', received: { partial: ['a'] } }
    expect(drawingReceipt({ drawnHistory }, run)).toEqual({ received: ['a'], empty: ['c'] })
    expect(drawingReceipt({ drawnHistory }, drawing('old', ['b'], 'waiting'))).toBeNull()
  })

  it('받은 뒤의 이어 짓기는 비어 온 컷과 실패한 컷을 구별하고 손질한 컷을 뺀다', () => {
    const drawnHistory = { since: '2026-11-02T00:00:00Z', received: { partial: ['a'] } }
    const view = { stageId, frames, drawnHistory }
    const runs = [drawing('failed', ['b'], null, 'failed'), drawing('partial', ['a', 'c'], 'accepted')]
    expect(drawingRetries(view, runs)).toEqual({
      cuts: ['b', 'c'], empty: ['c'], failed: ['b'], latestReceipt: { received: ['a'], empty: ['c'] }
    })
    const edited = { ...view, frames: frames.map((f) => f.id === 'c' ? { ...f, drawn: { ...f.drawn!, handEdited: true } } : f) }
    expect(drawingRetries(edited, runs).cuts).toEqual(['b'])
  })

  it('새 동작에서는 최근 완료 작업을 자동 선택하지 않고 명시한 작업은 보여 준다', () => {
    const old: PickInfo['jobs'][number] = {
      name: '걷기', motion: { id: 'walk', version: 1, template: null, values: null }, stages: [{ stageId, dir: null }],
      later: [], startedAt: '2026-11-03', stop: null, steps: [{ stageId, dir: null, label: '기본', text: '', state: 'built' }]
    }
    const stopped = { ...old, name: '달리기', startedAt: '2026-11-02', stop: { stageId, text: '멈춤', at: '2026-11-03' } }
    expect(activeMotionBuild([old], null)).toBeNull()
    expect(activeMotionBuild([stopped, old], null)).toBeNull()
    expect(activeMotionBuild([stopped], null)).toBe(stopped)
    expect(activeMotionBuild([stopped, old], old.name)).toBe(old)
  })

  it('이어서 짓는 작업은 더 최근에 완료된 작업보다 먼저 자동 선택한다', () => {
    const completed: PickInfo['jobs'][number] = {
      name: '걷기', motion: { id: 'walk', version: 1, template: null, values: null }, stages: [{ stageId, dir: null }],
      later: [], startedAt: '2026-11-03', stop: null, steps: [{ stageId, dir: null, label: '기본', text: '', state: 'built' }]
    }
    const running = { ...completed, name: '달리기', startedAt: '2026-11-02', running: true }
    expect(activeMotionBuild([running, completed], null)).toBe(running)
    expect(activeMotionBuild([completed, running], null)).toBe(running)
    expect(activeMotionBuild([running, completed], completed.name)).toBe(completed)
  })
})
