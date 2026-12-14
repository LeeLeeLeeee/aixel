import { describe, expect, it } from 'vitest'
import { fitNotes } from '../../src/core/stages/drawnCuts'

// W74f (확인 보고 권고 2): cuts that followed their pose overlapped it 74–91%; the one that missed it, 67%.
describe('그린 컷 맞추기 알림', () => {
  it('자세 그림과 겹친 비율이 70% 아래면 알린다', () => {
    expect(fitNotes({ number: 1, drawn: true, overlap: 0.666 })).toEqual(['자세 그림과 겹친 비율이 67%입니다'])
    expect(fitNotes({ number: 2, drawn: true, overlap: 0.74 })).toEqual([])
  })
})
