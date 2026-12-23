import { expect, it } from 'vitest'
import { imageModerationBlocked, savedImageModerationBlocked } from '../../src/shared/errors'

it('저장된 실패 상세에서 명시적인 그림 차단만 표시한다', () => {
  const legacy = '1단계 이미지 생성에서 중단됐습니다. prompt.txt 전문을 전달했으나 image_gen 안전 필터가 출력을 차단했습니다(moderation_blocked). 생성된 PNG가 없습니다.'
  expect(savedImageModerationBlocked(legacy)).toBe(true)
  expect(imageModerationBlocked(legacy)).toBe(false)
  expect(savedImageModerationBlocked('Error: moderation_blocked')).toBe(true)
  // W129's answer about a gun: the code stands in brackets with its reason.
  expect(savedImageModerationBlocked('생성 도구의 안전 검토가 시안 2장을 모두 차단해(moderation_blocked, 사유 illicit) 저장한 후보가 없습니다. - 호출 결과: 생성 명령은 지시대로 한 번 실행했습니다.')).toBe(true)
  expect(savedImageModerationBlocked('안전 검토가 시안 2장을 모두 차단해(`moderation_blocked`, 사유 `illicit`) 저장한 후보가 없습니다.')).toBe(true)
  for (const detail of [
    '', '시안을 만들지 않고 끝났습니다.', '사람이 실행을 멈췄습니다.', '안전 검토가 그림을 차단했을 수 있습니다.',
    'moderation_blocked=false',
    '안전 필터가 출력을 차단했습니다(moderation_blocked=false).',
    '안전 필터가 출력을 차단하지 않았습니다(moderation_blocked).',
    'moderation_blocked가 원인인지 확인해 주세요.'
  ]) expect(savedImageModerationBlocked(detail)).toBe(false)
})
