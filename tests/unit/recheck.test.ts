import { describe, expect, it } from 'vitest'
import { blankImage, setPixel } from '../../src/core/png'
import { blockingChecks, staleChecks } from '../../src/core/stages/recheck'
import type { StageCheck } from '../../src/shared/stages'

const judged = (id: string, level: StageCheck['level'], extra: Partial<StageCheck> = {}): StageCheck => ({
  id, label: id, level, ok: true, text: '', amount: '1칸', cells: [{ x: 0, y: 0 }], cellCount: 1, frameId: 'f1', candidateId: null, proposalId: null, ...extra
})

describe('04 검사를 편집 뒤에 다시', () => {
  it('막는 검사는 다시 하고, 다시 하지 못한 막는 검사는 확정을 막는다', () => {
    const image = blankImage(4, 4)
    setPixel(image, 0, 1, '#112233')
    setPixel(image, 2, 2, '#112233')
    image.data[(2 * 4 + 2) * 4 + 3] = 128
    const fresh = blockingChecks(image, { width: 4, height: 4 })
    expect(fresh.map(({ id, ok }) => [id, ok])).toEqual([['body', true], ['canvas', true], ['padding', false], ['alpha', false]])
    const rows = staleChecks([judged('palette', 'block'), judged('padding', 'block'), judged('future', 'block'), judged('strayPixels', 'notice', { proposalId: 'p1' }), judged('clusters', 'notice', { proposalId: 'gone' })], fresh, new Set(['p1']))
    expect(rows.map(({ id }) => id)).toEqual(['padding', 'future', 'strayPixels', 'clusters'])
    expect(rows[0]).toMatchObject({ ok: false, cells: [{ x: 0, y: 1 }] })
    expect(rows[1]).toMatchObject({ ok: false, amount: '다시 검사 필요', text: '작업본이 바뀜 · 다시 검사 후 확정' })
    expect(rows[2]).toMatchObject({ ok: true, amount: '다시 검사 필요', text: '다시 검사 필요 · 직전 검사 1픽셀', cells: [], proposalId: 'p1' })
    expect(rows[3].proposalId).toBeNull()
  })

  it('바닥 소품은 맨 아래 줄을 여백으로 보지 않고 바닥에 닿았는지 본다', () => {
    const image = blankImage(4, 4)
    setPixel(image, 1, 3, '#112233')
    setPixel(image, 2, 3, '#112233')
    const floor = blockingChecks(image, { width: 4, height: 4 }, 'floor')
    expect(floor.map(({ id, ok }) => [id, ok])).toEqual([['body', true], ['canvas', true], ['padding', true], ['alpha', true], ['floor', true]])
    expect(blockingChecks(image, { width: 4, height: 4 }).find(({ id }) => id === 'padding')).toMatchObject({ ok: false, cellCount: 2 })
    const raised = blankImage(4, 4)
    setPixel(raised, 1, 2, '#112233')
    setPixel(raised, 0, 3, '#112233')
    const corner = blockingChecks(raised, { width: 4, height: 4 }, 'floor')
    expect(corner.find(({ id }) => id === 'padding')).toMatchObject({ ok: false, cellCount: 1 })
    expect(corner.find(({ id }) => id === 'floor')).toMatchObject({ ok: true, amount: '닿음' })
    setPixel(raised, 0, 3, null)
    expect(blockingChecks(raised, { width: 4, height: 4 }, 'floor').find(({ id }) => id === 'floor')).toMatchObject({ ok: false, amount: '떨어짐' })
  })
})
