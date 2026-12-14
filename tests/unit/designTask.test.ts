import { describe, expect, it } from 'vitest'
import { designConfirmWhy, previewOrder, type PreviewEntry } from '../../src/renderer/stage/tasks/DesignTask'

describe('디자인 고르기: 게임 크기 미리보기', () => {
  it('고른 시안을 먼저, 나머지는 줄 순서대로 계산한다', () => {
    expect(previewOrder(['a', 'b', 'c'], 'c')).toEqual(['c', 'a', 'b'])
    expect(previewOrder(['a', 'b'], null)).toEqual(['a', 'b'])
    expect(previewOrder(['a', 'b'], 'gone')).toEqual(['a', 'b'])
  })

  it('고른 시안의 미리보기가 끝나야 확정할 수 있다', () => {
    const busy: PreviewEntry = { state: 'busy', token: 1, size: '', since: 0 }
    const failed: PreviewEntry = { state: 'failed', token: 2, size: '', error: '변환 실패' }
    const done = { state: 'done', token: 3, size: '', view: {} } as PreviewEntry
    expect(designConfirmWhy(null, undefined, 'h')).toBe('시안을 하나 고르면 확정할 수 있습니다.')
    expect(designConfirmWhy('a', undefined, 'h')).toContain('계산하는 중')
    expect(designConfirmWhy('a', busy, 'h')).toContain('계산하는 중')
    expect(designConfirmWhy('a', failed, 'h')).toContain('다시 계산')
    expect(designConfirmWhy('a', done, 'h')).toBeNull()
  })

  it('다른 그림 칸 크기로 계산한 미리보기로는 확정하지 않는다', () => {
    const auto = { state: 'done', token: 3, size: '', view: {} } as PreviewEntry
    expect(designConfirmWhy('b', auto, 'h', '32×32')).toContain('계산하는 중')
    expect(designConfirmWhy('b', { ...auto, size: '32×32' } as PreviewEntry, 'h', '32×32')).toBeNull()
  })
})
