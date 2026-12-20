import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { blankImage, decodePng } from '../../src/core/png'
import type { AiPlanCut } from '../../src/shared/motionPlan'
import { oppositeSupport, walkMask, walkMetrics, walkName, walkNotes } from '../../src/core/stages/walkChecks'

it('걷기만 검사하고 알파 128 미만의 빈 컷을 건너뛴다', () => {
  expect(['사람형 걷기', '걸음', 'Walk', '뛰기', '대기'].map(name => walkName.test(name))).toEqual([true, true, true, false, false])
  const image = blankImage(2, 5)
  image.data.fill(127)
  expect(walkMask('empty', image)).toBeNull()
  image.data[3] = image.data[39] = 128
  const mask = walkMask('first', image)!
  expect(mask.height).toBe(5)
  expect([...mask.legs]).toEqual([0, 0, 0, 0, 0, 1])
  expect(walkNotes([mask, mask], true)).toEqual([])
})

it('밑창 기준으로 짧은 쪽을 비교하며 반복일 때만 마지막과 처음을 잇는다', () => {
  const frames = [[1, 1, 1, 0], [1, 1], [0, 1]].map((legs, i) => ({ cutId: String(i), legs: Uint8Array.from(legs), height: i === 0 ? 8 : 5 }))
  expect(walkMetrics(frames, false)).toEqual({ bounce: 3, change: 50 })
  expect(walkMetrics(frames, true)).toEqual({ bounce: 3, change: 67 })
  expect(walkNotes(frames, true)).toEqual([{ cutId: '0', level: 'note', text: expect.stringContaining('67%') }])
})

const images = join(__dirname, '../fixtures/w100-walk')
it.each([
  ['A', 7, 4, 25, []],
  ['B', 8, 4, 29, []],
  ['A2', 8, 1, 48, ['위아래 흔들림', '다리 모양 변화']],
  ['B2', 8, 5, 46, ['다리 모양 변화']],
  ['A3', 8, 3, 36, []]
] as const)('%s 실제 최종 컷의 걷기 검사', (name, count, bounce, change, notes) => {
  const frames = Array.from({ length: 8 }, (_, i) => {
    const image = name === 'A' && i === 2 ? blankImage(64, 64) : decodePng(readFileSync(join(images, `${name}-final-${i + 1}.png`)))
    return walkMask(String(i + 1), image)
  }).filter(frame => frame !== null)
  expect(frames).toHaveLength(count)
  expect(walkMetrics(frames, true)).toEqual({ bounce, change })
  expect(walkNotes(frames, true)).toEqual(notes.map(text => ({ cutId: '1', level: 'note', text: expect.stringContaining(text) })))
})

const feet: Record<string, { footY: (number | null)[]; supportFoot?: ('left' | 'right' | null)[] }> = JSON.parse(readFileSync(join(images, 'feet.json'), 'utf8'))
const plan: AiPlanCut[] = JSON.parse(readFileSync(join(images, 'A3-plan.json'), 'utf8'))

it.each(['A', 'B', 'A2', 'B2', 'A3'])('%s 실제 계획과 받은 밑창이 반대인 컷만 찾는다', name => {
  const { footY, supportFoot } = feet[name]
  const swapped = footY.flatMap((y, i) => {
    if (y === null) return []
    const mask = walkMask(String(i + 1), decodePng(readFileSync(join(images, `${name}-final-${i + 1}.png`))))!
    const cut = supportFoot ? { grounded: true, supportFoot: supportFoot[i] ?? undefined } : plan[i]
    return oppositeSupport(mask, cut, y) ? [i + 1] : []
  })
  expect(swapped).toEqual(name === 'A3' ? [4, 7] : [])
})

it('옆모습, 공중, 디딤발 미지정, 발 위치 미확인, 밑창 1행 차이는 보류한다', () => {
  const mask = walkMask('4', decodePng(readFileSync(join(images, 'A3-final-4.png'))))!
  const cut = plan[3]
  expect(oppositeSupport(mask, cut, 59, 's')).toBe(true)
  expect(oppositeSupport(mask, cut, 59, 'n')).toBe(false)
  expect(oppositeSupport(mask, { ...cut, supportFoot: 'right' }, 59, 'n')).toBe(true)
  expect(oppositeSupport(mask, cut, 59, 'e')).toBe(false)
  expect(oppositeSupport(mask, { ...cut, grounded: false }, 59)).toBe(false)
  expect(oppositeSupport(mask, { grounded: true }, 59)).toBe(false)
  expect(oppositeSupport(mask, cut)).toBe(false)
  const short = { ...mask, bottom: 60, legs: mask.legs.slice(0, -3 * mask.width) }
  expect(oppositeSupport(short, cut, 59)).toBe(false)
})

it('2행 차이부터 판정하고 신발의 끊김, 가는 선, 소품은 보류한다', () => {
  const mask = walkMask('4', decodePng(readFileSync(join(images, 'A3-final-4.png'))))!
  const two = { ...mask, bottom: 61, legs: mask.legs.slice(0, -2 * mask.width) }
  expect(oppositeSupport(two, plan[3], 59)).toBe(true)
  const bottom = two.legs.subarray(-two.width)
  bottom.fill(0)
  expect(oppositeSupport(two, plan[3], 59)).toBe(false)
  bottom.fill(1, 24, 26)
  expect(oppositeSupport(two, plan[3], 59)).toBe(false)
  bottom.fill(1, 26, 31)
  bottom[50] = 1
  expect(oppositeSupport(two, plan[3], 59)).toBe(false)
})
