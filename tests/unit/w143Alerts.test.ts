import { describe, expect, it, vi } from 'vitest'
import type { AiPlanCut, PlanCheck } from '../../src/shared/motionPlan'
import { arrangeChecks, blockCheck, planNoteChecks } from '../../src/renderer/workspace/checkList'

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

  it('막힘, 고칠 단추가 있는 알림, 나머지, 확인하지 못한 특징 순서로 놓고 같은 내용은 한 줄로 묶는다', () => {
    const redraw = vi.fn()
    const rows = arrangeChecks([
      ...planNoteChecks([
        note('a', '특징 미확인 · 왼쪽 눈'), note('a', '바닥 아래 1칸'), note('b', '특징 미확인 · 왼쪽 눈'),
        note('c', '바닥 아래 1칸'), note('b', '기준 그림과 다른 특징을 확인해 주세요 · 왼쪽 눈'),
        note('c', '캔버스에 맞추려고 옆으로 3칸 옮김 · 재생하면 몸이 밀려 보임', { wide: 4 }),
        note('c', '디딤발이 계획과 반대', { redrawReason: '고쳐 주세요' }), note('b', '디딤발이 계획과 반대', { redrawReason: '고쳐 주세요' })
      ], cuts, redraw),
      blockCheck('2번 컷 · 크기 규격 오류', 0, cuts)
    ])
    expect(rows.map(({ level, label, where }) => [level, label, where])).toEqual([
      ['block', '크기 규격 오류', '컷 2'],
      ['warn', '캔버스에 맞추려고 옆으로 3칸 옮김 · 재생하면 몸이 밀려 보임', '컷 3'],
      ['warn', '디딤발이 계획과 반대', '컷 2, 3'],
      ['warn', '바닥 아래 1칸', '컷 1, 3'],
      ['warn', '기준 그림과 다른 특징을 확인해 주세요 · 왼쪽 눈', '컷 2'],
      ['unverified', '왼쪽 눈', '컷 1, 2']
    ])
    expect(rows[2].cuts?.map(({ spot }) => spot?.frameId)).toEqual(['b', 'c'])
    rows[2].cuts![1].redraw!()
    expect(redraw).toHaveBeenCalledWith('c', '고쳐 주세요')
  })

  it('작은 특징은 컷마다 곳 수가 달라도 한 줄이고 컷별 곳 수를 남긴다', () => {
    const [row, ...rest] = arrangeChecks(planNoteChecks([
      note('a', '특징 미확인 · 기준 그림의 작은 특징 15곳'), note('b', '특징 미확인 · 기준 그림의 작은 특징 3곳')
    ], cuts))
    expect(rest).toEqual([])
    expect(row.label).toBe('기준 그림의 작은 특징')
    expect(row.cuts?.map(({ cut }) => cut)).toEqual([{ number: 1, note: '15곳' }, { number: 2, note: '3곳' }])
  })

  it('컷을 모르는 막힘은 말을 그대로 두고 묶지 않는다', () => {
    const blocks = ['계획이 없습니다', '계획이 없습니다'].map((text, i) => blockCheck(text, i, cuts))
    expect(arrangeChecks(blocks)).toEqual(blocks)
  })
})
