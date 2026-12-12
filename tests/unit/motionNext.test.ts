import { describe, expect, it } from 'vitest'
import type { RunView } from '../../src/shared/runs'
import { motionRuns } from '../../src/renderer/stage/words'

const run = (kind: 'stage' | 'poseNote' | 'check', state: RunView['state']): RunView =>
  ({ runId: kind, number: 1, state, target: { root: '/lib', assetId: 'a', stageId: 'motion-00000000-0000-4000-8000-000000000001' }, task: { kind } }) as RunView

describe('W56a 리뷰 흠 1: 동작 화면 「할 일」', () => {
  it('자세 검토 알림 실행이 도는 동안에도 「짓는 중」으로 보지 않는다', () => {
    const built = run('stage', 'done')
    expect(motionRuns([run('poseNote', 'running'), built, run('check', 'running')])).toEqual([built])
  })
})
