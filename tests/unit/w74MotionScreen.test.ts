import { describe, expect, it } from 'vitest'
import type { MotionView } from '../../src/shared/motions'
import { paintedCutIndex } from '../../src/renderer/workspace/assets/motionDrawing'

const frames: MotionView['frames'] = ['a', 'b', 'c'].map((id) => ({
  id, durationMs: 100, preview: '',
  drawn: { state: 'drawn', handEdited: false, poseChanged: false, pose: '' }
}))

describe('W74 써 보기 · 동작', () => {
  it('겹친 칸은 현재 보고 있는 컷과 무관하게 실행 대상 컷을 가리킨다', () => {
    expect(paintedCutIndex(frames, 'b')).toBe(1)
    expect(paintedCutIndex(frames, '없어진 컷')).toBe(-1)
  })
})
