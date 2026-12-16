import { expect, it } from 'vitest'
import { editorError } from '../../src/main/editorErrors'
import { bodyGroup } from '../../src/renderer/workspace/assets/PartRows'
import { dragGuide, newGuideShape } from '../../src/renderer/editor/useRigTools'
import { guideSpans } from '../../src/shared/partGuides'

it('관절과 부위는 같은 쪽 팔다리끼리 묶는다', () => {
  expect(['arm_r', 'arm_r_lo', 'hand_r'].map(bodyGroup)).toEqual(['오른팔', '오른팔', '오른팔'])
  expect(['leg_l_up', 'foot_l', 'head', 'pelvis'].map(bodyGroup)).toEqual(['왼다리', '왼다리', '머리', '몸통'])
  expect(['fl_near_up', 'hl_far_foot'].map(bodyGroup)).toEqual(['가까운 앞다리', '먼 뒷다리'])
})

it('울타리 세 도형이 덮는 픽셀과 원통 끝 손잡이의 이동', () => {
  const from = { x: 1, y: 1 }, to = { x: 2, y: 1 }
  expect(guideSpans([newGuideShape('rect', to, from)], 4, 4)).toEqual([[1, 1, 2]])
  expect(guideSpans([newGuideShape('circle', from, to)], 4, 4)).toEqual([[0, 1, 1], [1, 0, 2], [2, 1, 1]])
  const capsule = newGuideShape('capsule', from, to)
  if (capsule.kind !== 'capsule') throw new Error('원통 생성 실패')
  expect(guideSpans([{ ...capsule, thickness: 1 }], 4, 4)).toEqual([[1, 1, 2]])
  expect(dragGuide(capsule, 'to', { x: 1, y: 2 }, { x: -1, y: 1 })).toEqual({ ...capsule, to: { x: 1, y: 2 } })
})

it('울타리 거절은 고칠 방법을 알리고 원문과 경로는 자세한 오류에만 둔다', () => {
  const why = '손으로 고친 픽셀이 잘립니다. 울타리를 넓혀 주세요.'
  expect(editorError(new Error(why), false)).toEqual({ error: '손으로 고친 픽셀이 잘림 · 울타리 넓히기', errorDetail: why })
  expect(editorError(new Error(why + ' /tmp/asset'), false).error).not.toContain('/tmp')
})
