import { expect, it } from 'vitest'
import { imageModerationBlocked, savedImageModerationBlocked } from '../../src/shared/errors'

it('저장된 실패 상세에서 명시적인 그림 차단만 표시한다', () => {
  const legacy = '1단계 이미지 생성에서 중단됐습니다. prompt.txt 전문을 전달했으나 image_gen 안전 필터가 출력을 차단했습니다(moderation_blocked). 생성된 PNG가 없습니다.'
  expect(savedImageModerationBlocked(legacy)).toBe(true)
  expect(imageModerationBlocked(legacy)).toBe(false)
  expect(savedImageModerationBlocked('Error: moderation_blocked')).toBe(true)
  for (const detail of [
    'moderation_blocked=false',
    '안전 필터가 출력을 차단했습니다(moderation_blocked=false).',
    '안전 필터가 출력을 차단하지 않았습니다(moderation_blocked).',
    'moderation_blocked가 원인인지 확인해 주세요.'
  ]) expect(savedImageModerationBlocked(detail)).toBe(false)
})
