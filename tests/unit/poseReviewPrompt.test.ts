import { describe, expect, it } from 'vitest'
import { poseReviewPrompt } from '../../src/core/stages/motionRuns'

// W55b: the 자세 검토 refuses only a motion that does not read as asked; drawing flaws go in the note.
describe('W55b 자세 검토 질문', () => {
  const request = { name: '걷기', description: '라이브러리 동작 「걷기」 v1에서 짓습니다.' }

  it('요청한 동작으로 읽히는지만 거절 까닭으로 삼고, 그림 흠은 note에 적게 한다', () => {
    const prompt = poseReviewPrompt(request, false)
    expect(prompt).toContain('ok는 컷을 이어 보았을 때 요청한 동작으로 읽히는지만 판단합니다')
    expect(prompt).toContain('ok를 false로 하지 말고 note에 적으세요')
    expect(prompt).toContain('요청: 「걷기」 라이브러리 동작 「걷기」 v1에서 짓습니다.')
    expect(prompt).not.toContain('물건을 든 팔')
  })

  it('들고 있는 팔을 고정한 동작이면 그 팔이 흔들리지 않는 것은 문제가 아니라고 알린다', () => {
    expect(poseReviewPrompt(request, true)).toContain('물건을 든 팔은 일부러 그린 자세 그대로 둡니다')
  })
})
