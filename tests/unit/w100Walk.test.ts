import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { blankImage, decodePng } from '../../src/core/png'
import type { AiPlanCut } from '../../src/shared/motionPlan'
import { drawnSupport, turnedWalk, walkMask, walkMetrics, walkName, walkNotes } from '../../src/core/stages/walkChecks'

function oppositeSupport(...args: Parameters<typeof drawnSupport>): { raised: number; standing: number } | null {
  const drawn = drawnSupport(...args)
  return drawn?.opposite ? { raised: drawn.raised, standing: drawn.standing } : null
}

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

const feet: Record<string, { footY: (number | null)[]; supportFoot?: ('left' | 'right' | null)[]; feet?: { x: number; y: number }[][] }> = JSON.parse(readFileSync(join(images, 'feet.json'), 'utf8'))
const plan: AiPlanCut[] = JSON.parse(readFileSync(join(images, 'A3-plan.json'), 'utf8'))

// 정답은 확대한 그림에서 눈으로 읽었다(W140). A 8번처럼 가리기 어려운 컷은 보류한다.
it.each([['A', [4, 6]], ['B', [4]], ['A2', []], ['B2', [2, 3, 4, 6, 7, 8]], ['A3', [4, 7]]] as const)('%s 실제 계획과 받은 밑창이 반대인 컷만 찾는다', (name, wrong) => {
  const { footY, supportFoot } = feet[name]
  const swapped = footY.flatMap((y, i) => {
    if (y === null) return []
    const mask = walkMask(String(i + 1), decodePng(readFileSync(join(images, `${name}-final-${i + 1}.png`))))!
    const cut = supportFoot ? { grounded: true, supportFoot: supportFoot[i] ?? undefined } : plan[i]
    return oppositeSupport(mask, cut, { footY: y }, 62, 's') ? [i + 1] : []
  })
  expect(swapped).toEqual(wrong)
})

it('손과 가방 사이가 벌어진 W136 정면에서 반대로 디딘 1~4컷을 찾는다', () => {
  const { footY, supportFoot, feet: found } = feet.W136
  const read = footY.map((y, i) => drawnSupport(walkMask(String(i + 1), decodePng(readFileSync(join(images, `W136-final-${i + 1}.png`))))!,
    { grounded: true, supportFoot: supportFoot![i]! }, { footY: y!, feet: found![i] }, 54, 's')?.opposite)
  expect(read).toEqual([true, true, true, true, false, false])
})

it('정면과 뒷면은 좌우가 반대이고 측면, 대각선, 방향 미확인, 공중, 디딤발 미지정은 보류한다', () => {
  const mask = walkMask('4', decodePng(readFileSync(join(images, 'A3-final-4.png'))))!
  const cut = plan[3]
  const one = { footY: 59, feet: [{ x: 39, y: 59 }] }
  expect(oppositeSupport(mask, cut, one, 62, 's')).toEqual({ raised: 59, standing: 63 })
  expect(oppositeSupport(mask, { ...cut, supportFoot: 'right' }, one, 62, 'n')).toBeTruthy()
  for (const dir of ['n', 'e', 'se', undefined] as const) expect(oppositeSupport(mask, cut, one, 62, dir)).toBeNull()
  expect(oppositeSupport(mask, { ...cut, grounded: false }, one, 62, 's')).toBeNull()
  expect(oppositeSupport(mask, { grounded: true }, one, 62, 's')).toBeNull()
  expect(oppositeSupport(mask, cut, {}, 62, 's')).toBeNull()
})

function legs(bottom = 14, raised = 10, mirror = false) {
  const width = 18
  const data = new Uint8Array(width * (bottom + 1))
  for (let y = 0; y <= bottom; y++) {
    const row = data.subarray(y * width, (y + 1) * width)
    row.fill(1, 2, 7)
    if (y <= raised) row.fill(1, 11, 16)
    if (mirror) row.reverse()
  }
  return { cutId: '4', width, bottom, height: bottom + 1, legs: data }
}

it('양발을 모두 검출하면 footY는 낮은 발이며 양발의 위치와 바닥을 대조한다', () => {
  const both = { footY: 14, feet: [{ x: 13, y: 10 }, { x: 4, y: 14 }] }
  expect(oppositeSupport(legs(), plan[3], both, 14, 's')).toEqual({ raised: 10, standing: 14 })
  expect(oppositeSupport(legs(), plan[3], { footY: 14 }, 14, 's')).toBeTruthy()
  expect(oppositeSupport(legs(), plan[3], { footY: 10 }, 14, 's')).toBeNull()
  expect(oppositeSupport(legs(14, 10, true), plan[3], both, 14, 's')).toBeNull()
  expect(oppositeSupport(legs(14, 10, true), plan[6], { footY: 14, feet: [{ x: 4, y: 10 }, { x: 13, y: 14 }] }, 14, 's')).toBeTruthy()
  expect(oppositeSupport(legs(14, 13), plan[3], { footY: 14 }, 14, 's')).toBeNull()
  expect(oppositeSupport(legs(14, 12), plan[3], { footY: 14, feet: [{ x: 4, y: 14 }, { x: 13, y: 12 }] }, 14, 's')).toBeTruthy()
})

it('양발이 10행에 닿거나 11행에 뜨고 소품만 아래로 이어지면 보류한다', () => {
  expect(oppositeSupport(legs(), plan[3], { footY: 10 }, 10, 's')).toBeNull()
  const prop = legs(15, 11)
  expect(oppositeSupport(prop, plan[3], { footY: 11 }, 15, 's')).toBeNull()
  prop.legs.subarray(-prop.width).fill(1, 1, 8)
  const both = { footY: 11, feet: [{ x: 4, y: 11 }, { x: 13, y: 11 }] }
  expect(oppositeSupport(prop, plan[3], both, 15, 's')).toBeNull()
})

it('밑창이 끊기거나 가는 선이나 다른 물체가 있으면 보류한다', () => {
  for (const [row, left, right, value] of [[12, 2, 7, 0], [13, 2, 6, 0], [14, 15, 16, 1]]) {
    const mask = legs()
    mask.legs.subarray(row * mask.width).fill(value, left, right)
    expect(oppositeSupport(mask, plan[3], { footY: 14, feet: [{ x: 4, y: 14 }, { x: 13, y: 10 }] }, 14, 's')).toBeNull()
  }
})

it('다리 위쪽이 붙거나 손과 몸 사이가 벌어져도 밑창부터 읽는다', () => {
  const both = { footY: 14, feet: [{ x: 4, y: 14 }, { x: 13, y: 10 }] }
  const mask = legs()
  mask.legs.subarray(5 * mask.width).fill(1, 7, 11)
  expect(oppositeSupport(mask, plan[3], both, 14, 's')).toBeTruthy()
  // 두 발의 자리가 윤곽과 어긋나면 보류한다.
  expect(oppositeSupport(mask, plan[3], { footY: 14, feet: [{ x: 13, y: 14 }, { x: 4, y: 10 }] }, 14, 's')).toBeNull()
  expect(drawnSupport(mask, plan[6], both, 14, 's')).toEqual({ opposite: false, raised: 10, standing: 14 })
})

it('읽은 컷이 모두 반대이고 두 발이 번갈아 디디면 절뚝이지 않는 걸음으로 본다', () => {
  const cuts = (opposite: (boolean | undefined)[]) => opposite.map((value, i) => ({ supportFoot: i < 3 ? 'left' as const : 'right' as const, opposite: value }))
  expect(turnedWalk(cuts([true, true, true, true, true, true]))).toBe(true)
  expect(turnedWalk(cuts([true, true, true, true, false, false]))).toBe(false)
  expect(turnedWalk(cuts([true, undefined, true, true, true, true]))).toBe(true)
  expect(turnedWalk(cuts([true, undefined, undefined, true, undefined, undefined]))).toBe(false)
  expect(turnedWalk(cuts([true, true, true]))).toBe(false)
  expect(turnedWalk([])).toBe(false)
})
