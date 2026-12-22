import { describe, expect, it } from 'vitest'
import type { AiPlanCut, PlanCheck } from '../../src/shared/motionPlan'
import { planNoteChecks } from '../../src/renderer/workspace/checkList'

const cuts = ['a', 'b', 'c'].map((cutId): AiPlanCut => ({ cutId, durationMs: 100, poseText: '', grounded: true }))
const note = (cutId: string, text: string, more: Partial<PlanCheck> = {}): PlanCheck => ({ cutId, level: 'note', text, ...more })

describe('W143 동작 알림', () => {
  it('확인하지 못한 특징은 알림과 나누고, 실제로 다른 것을 찾은 알림은 그대로 둔다', () => {
    const rows = planNoteChecks([
      note('a', '특징 미확인 · 왼쪽 눈'), note('b', '기준 그림과 다른 특징을 확인해 주세요 · 왼쪽 눈'), note('c', '손질한 컷의 특징 미확인'), note('c', '바닥 아래 1칸')
    ], cuts)
    expect(rows.map(({ level, label }) => [level, label])).toEqual([
      ['unverified', '왼쪽 눈'], ['warn', '기준 그림과 다른 특징을 확인해 주세요 · 왼쪽 눈'], ['unverified', '손질한 컷의 특징'], ['warn', '바닥 아래 1칸']
    ])
  })
})
