import { describe, expect, it } from 'vitest'
import { heldStill, poseReviewPrompt } from '../../src/core/stages/motionRuns'
import { heldArmNote } from '../../src/shared/heldArm'

// W55b: the 자세 검토 refuses only a motion that does not read as asked; drawing flaws go in the note.
describe('W55b 자세 검토 질문', () => {
  const request = { name: '걷기', description: '라이브러리 동작 「걷기」 1판에서 짓습니다.' }

  it('요청한 동작으로 읽히는지만 거절 까닭으로 삼고, 그림 흠은 note에 적게 한다', () => {
    const prompt = poseReviewPrompt(request, false)
    expect(prompt).toContain('ok는 컷을 이어 보았을 때 요청한 동작으로 읽히는지만 판단합니다')
    expect(prompt).toContain('ok를 false로 하지 말고 note에 적으세요')
    expect(prompt).toContain('요청: 「걷기」 라이브러리 동작 「걷기」 1판에서 짓습니다.')
    expect(prompt).not.toContain('물건을 든 팔')
  })

  it('들고 있는 팔을 고정한 동작이면 그 팔이 흔들리지 않는 것은 문제가 아니라고 알린다', () => {
    expect(poseReviewPrompt(request, true)).toContain('물건을 든 팔은 일부러 그린 자세 그대로 둡니다')
  })

  it('컷 차례를 알려 주고, 자세를 알아볼 수 없을 만큼 깨진 것은 거절 까닭으로 남긴다', () => {
    const prompt = poseReviewPrompt(request, false, ['준비', '들어 올림', '내려 벰', '돌아옴'])
    expect(prompt).toContain('컷 차례: 1 준비, 2 들어 올림, 3 내려 벰, 4 돌아옴')
    expect(prompt).toContain('팔다리가 몸에서 크게 떨어지거나 뒤집혀 자세를 알아볼 수 없음')
    // 직접 설계의 빈 자세 글은 차례로 쓰지 않는다.
    expect(poseReviewPrompt(request, false, ['', ''])).not.toContain('컷 차례')
  })

  it('든 팔 안내는 그 팔을 실제로 고정한 동작(모형 알림에 든 팔 글이 있음)에만 붙는다', () => {
    const held = heldArmNote({ arm: 'right', guessed: false, item: '검' })!
    expect(heldStill({ model: { notes: [held] } as never })).toBe(true)
    // 공격처럼 든 팔을 움직이는 동작, 든 팔이 없는 캐릭터, 직접 설계에는 그 글이 없다.
    expect(heldStill({ model: { notes: ['모형에 없는 뼈 1개'] } as never })).toBe(false)
    expect(heldStill({})).toBe(false)
  })
})
