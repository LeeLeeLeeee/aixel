// 4판 4-6: 타일 16장마다 되풀이되던 같은 검사(팔레트, 떨어진 점)는 모든 컷이 통과하면 한 줄로 묶습니다.
import { expect, test } from 'vitest'
import { groupCuts } from '../../src/renderer/stage/cutChecks'
import type { StageCheck } from '../../src/shared/stages'

const check = (id: string, label: string, n: number, ok: boolean, amount: string): StageCheck => ({
  id, label: `${label} · ${n}번 컷`, level: 'notice', ok, text: '', amount, cells: [], cellCount: 0, frameId: `f${n}`, candidateId: null, proposalId: null
})

test('모든 컷이 통과한 검사는 한 줄, 지적이 있는 컷은 제 줄', () => {
  const items = [
    ...Array.from({ length: 16 }, (_, i) => check('stray', '떨어진 점', i + 1, i !== 4, i === 4 ? '2칸' : '0칸')),
    ...Array.from({ length: 16 }, (_, i) => check('palette', '팔레트', i + 1, true, '24색'))
  ].map((c, i) => ({ n: i + 1, check: c }))
  const rows = groupCuts(items)
  expect(rows.map((row) => row.kind === 'one' ? row.item.check.label : `${row.label} ${row.amount}`))
    .toEqual(['떨어진 점 · 15컷 모두 0칸', '떨어진 점 · 5번 컷', '팔레트 · 16컷 모두 24색'])
})

test('한 컷뿐인 검사와 컷이 없는 검사는 그대로', () => {
  const single = { n: 1, check: { ...check('stray', '떨어진 점', 1, true, '0칸'), label: '떨어진 점' } }
  const noFrame = { n: 2, check: { ...check('size', '크기', 1, true, '32px'), label: '크기', frameId: null } }
  expect(groupCuts([single, noFrame]).map((row) => row.kind)).toEqual(['one', 'one'])
})

