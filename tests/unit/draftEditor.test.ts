import { describe, expect, it } from 'vitest'
import { draftConfirmWhy } from '../../src/renderer/common/draftConfirmWhy'

const matching = {
  draft: { documentHash: 'current', startedFrom: null, changedCells: 0, preview: null },
  confirmWhy: null
}
const blocked = { ...matching, confirmWhy: '검사에서 막혔습니다.' }
const needsReason = { ...blocked, confirmReason: { checks: ['edge'], text: '가장자리 확인' } }
const older = { ...needsReason, draft: { ...matching.draft, documentHash: 'older' } }
const noDraft = { ...needsReason, draft: null }

describe('draft confirmation', () => {
  it.each([
    ['saving takes precedence before any read completes', true, null, null, true, '작업본 저장 중'],
    ['waits for a draft view before showing a pending edit', false, null, older, true, '상태 읽는 중'],
    ['waits for the stage view', false, 'current', null, false, '상태 읽는 중'],
    ['shows a pending scene edit before a stale stage', false, 'current', older, true, '저장 또는 Esc 먼저'],
    ['checks the stage hash before asking for a reason', false, 'current', older, false, '상태 읽는 중'],
    ['waits for a stage view with a draft', false, 'current', noDraft, false, '상태 읽는 중'],
    ['shows the notice about writing a reason before the stage blocker', false, 'current', needsReason, false, '검사 알림 · 단계 화면에서 까닭을 적고 확정'],
    ['relays the stage blocker', false, 'current', blocked, false, '검사에서 막혔습니다.'],
    ['allows a matching draft without a blocker', false, 'current', matching, false, null]
  ] as const)('%s', (_title, busy, hash, stage, pending, why) => {
    expect(draftConfirmWhy(busy, hash, stage, pending)).toBe(why)
  })
})
