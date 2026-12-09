import { describe, expect, it } from 'vitest'
import { confirmWhy, stageState, type ConfirmFacts, type DraftFacts } from '../../src/core/stages/stageStatus'

const none: DraftFacts = { upstreamChanged: false, restart: false, ready: false, draft: false, confirmed: false, candidates: 0, newCandidate: false, sameDocument: false }
const ready: DraftFacts = { ...none, ready: true, draft: true }
const confirmed: DraftFacts = { ...ready, confirmed: true, sameDocument: true }

describe('단계 상태', () => {
  it.each<[string, DraftFacts, ReturnType<typeof stageState>]>([
    ['아무것도 없음', none, 'empty'],
    ['작업본', ready, 'review'],
    ['실행을 기다리는 작업본', { ...none, draft: true }, 'empty'],
    ['시안만 있음', { ...none, candidates: 2 }, 'review'],
    ['확정한 판 그대로', confirmed, 'confirmed'],
    ['확정 뒤 작업본 없음', { ...none, confirmed: true }, 'confirmed'],
    ['확정 뒤 새 시안', { ...confirmed, candidates: 3, newCandidate: true }, 'review'],
    ['확정 뒤 새 앞 판에서 다시', { ...confirmed, restart: true }, 'review'],
    ['바뀐 앞 판이 가장 먼저', { ...confirmed, upstreamChanged: true }, 'upstream-changed']
  ])('%s', (_name, facts, state) => expect(stageState(facts)).toBe(state))
})

describe('확정 막힘 까닭', () => {
  const base: ConfirmFacts = { ...ready, design: false, duplicateScript: false, rigBodyWhy: null, blocked: 0, confirmReason: false }
  it.each<[string, ConfirmFacts, string | null]>([
    ['확정할 수 있음', base, null],
    ['바뀐 앞 판', { ...base, upstreamChanged: true, restart: true }, '바뀐 앞 판을 어떻게 쓸지 골라 주세요.'],
    ['새 앞 판에서 다시', { ...base, restart: true, ready: false }, '새 앞 판에서 실행하고 결과를 받아들인 뒤 확정해 주세요.'],
    ['작업본 없음', { ...base, ready: false }, '확정할 작업본이 없습니다.'],
    ['시안 안 고름', { ...base, ready: false, design: true }, '시안을 골라야 확정할 수 있습니다.'],
    ['같은 스크립트 결과', { ...base, duplicateScript: true, sameDocument: true }, '같은 결과라 새 판을 만들지 않았습니다.'],
    ['이미 확정', { ...base, sameDocument: true, blocked: 1 }, '이미 확정한 판입니다.'],
    ['몸 틀 검사가 먼저', { ...base, rigBodyWhy: '몸 틀과 다릅니다', blocked: 2 }, '몸 틀과 다릅니다'],
    ['막는 검사', { ...base, blocked: 1 }, '확정을 막는 검사 문제를 고쳐 주세요.'],
    ['까닭 적고 확정', { ...base, blocked: 1, confirmReason: true }, null]
  ])('%s', (_name, facts, why) => expect(confirmWhy(facts)).toBe(why))
})
