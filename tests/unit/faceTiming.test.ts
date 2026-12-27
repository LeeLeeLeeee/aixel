import { describe, expect, it } from 'vitest'
import { faceChoice, FACE_LIMITS, FACE_TIMINGS, suggestedTiming, FACE_STARTERS, type FaceValues } from '../../src/shared/face'
import { changedParts, earLength, earTip, faceArea, faceCurve, insetEar, swingEar, tiltHead } from '../../src/shared/faceShape'
import { drawnCut, dropCut, earJump, EAR_STEP, faceMotion, moveEdge, splitCut, suddenTears } from '../../src/shared/faceTiming'
import faces from '../fixtures/faces.json'

const size = { width: 192, height: 192 }
// unknown: the JSON's points are number[] to TypeScript.
const { fox, witch } = faces as unknown as { fox: Record<'rest' | 'angry', FaceValues>; witch: Record<'rest' | 'laugh', FaceValues> }
const total = (cuts: { ms: number }[]): number => cuts.reduce((sum, { ms }) => sum + ms, 0)

describe('W245 처음 박자', () => {
  it('W271 이름에 맞는 박자를 권하고 놀람은 짧게 눈을 떴다가 정점에 머문다', () => {
    for (const { name, timing } of FACE_STARTERS) expect(suggestedTiming(name)).toBe(timing)
    expect(suggestedTiming('깜짝 놀람')).toBe('surprise')
    expect(suggestedTiming('분노')).toBe('angry')
    const { cuts, peak } = faceMotion(fox.rest, fox.angry, 'surprise', size)
    const at = cuts.findIndex(cut => cut.id === peak)
    expect(total(cuts.slice(0, at))).toBe(470)
    expect(cuts[at].ms).toBe(640)
  })
  const angry = faceMotion(fox.rest, fox.angry, 'angry', size)
  it('여우 화남은 4→5컷과 12→13컷에 사이 컷이 들어가고 2,000ms 그대로다', () => {
    const ids = angry.cuts.map(({ id }) => id)
    expect(ids.slice(3, 6)).toEqual(['c4', 'm1', 'c5'])
    expect(ids.slice(ids.indexOf('c9') + 0, ids.indexOf('c10') + 1)).toEqual(['c9', 'm2', 'c10'])
    expect(total(angry.cuts)).toBe(2000)
    expect(angry.cuts.length).toBe(16)
  })
  it('귀는 한 컷에 길이의 3분의 1 이상 움직이지 않는다', () => {
    const shown = angry.cuts.map((cut) => angry.values[cut.same ?? cut.id])
    for (let i = 1; i < shown.length; i++) expect(earJump(shown[i - 1], shown[i])).toBeLessThan(EAR_STEP)
  })
  it('모든 박자가 모두 평온에서 시작해 평온으로 끝나고 한도 안에 든다', () => {
    for (const timing of FACE_TIMINGS) for (const { rest, peak } of [{ rest: fox.rest, peak: fox.angry }, { rest: witch.rest, peak: witch.laugh }]) {
      const made = faceMotion(rest, peak, timing, size), [first, last] = [made.cuts[0], made.cuts.at(-1)!]
      expect(made.values[first.id]).toBe(rest)
      expect(last.same).toBe(first.id)
      expect(made.values[made.peak]).toBe(peak)
      expect(Object.keys(made.values).length).toBeLessThanOrEqual(FACE_LIMITS.pictures)
      expect(made.cuts.length).toBeLessThanOrEqual(FACE_LIMITS.cuts)
      expect(Math.min(...made.cuts.map(({ ms }) => ms))).toBeGreaterThanOrEqual(FACE_LIMITS.ms)
      const known = new Set(Object.keys(made.values))
      expect(made.cuts.every(({ id, same }) => known.has(same ?? id))).toBe(true)
      for (const values of Object.values(made.values)) for (const line of values.eyes.flatMap(({ upper, lower }) => [upper, lower])) expect(line.flat().every(Number.isFinite)).toBe(true)
    }
  })
  it('80ms 두 컷 사이에 넣으면 50, 60, 50이 되고, 빼면 앞뒤가 시간을 나눠 갖는다', () => {
    const base = { ...angry, cuts: angry.cuts.map((cut, i) => i === 1 || i === 2 ? { ...cut, ms: 80 } : cut) }
    const split = splitCut(base, base.cuts[1].id, size)
    expect(split.cuts.slice(1, 4).map(({ ms }) => ms)).toEqual([50, 60, 50])
    const back = dropCut(split, split.cuts[2].id)
    expect(total(back.cuts)).toBe(total(base.cuts))
    expect(Object.keys(back.values).sort()).toEqual(Object.keys(base.values).sort())
    expect(() => dropCut(split, split.peak)).toThrow('정점')
  })
  it('머무는 정점 옆에 넣은 컷은 짧게 지나가고 정점이 머무는 시간이 남는다', () => {
    const sad = faceMotion(fox.rest, { ...fox.angry, ears: fox.rest.ears.map((ear, i) => swingEar(ear, [i ? 185 : 5, 170])) } as FaceValues, 'sad', size)
    expect(total(sad.cuts)).toBe(3000)
    expect(sad.cuts.find(({ id }) => id === sad.peak)!.ms).toBeGreaterThan(500)
    // Turned past level, the outline by the root does not fold into the head.
    for (const { ears } of Object.values(sad.values)) for (const [i, ear] of ears.entries()) for (const [x] of ear) expect(i ? x > 90 : x < 100).toBe(true)
  })
  it('화남은 눈을 감지 않고 눈썹부터 풀린다', () => {
    const { cuts, values, peak } = faceMotion(fox.rest, fox.angry, 'angry', size), back = values.c9
    const open = ({ eyes }: FaceValues): number => { const { upper, lower } = eyes[1]; return Math.max(...lower.map(([, y]) => y)) - Math.min(...upper.map(([, y]) => y)) }
    for (const { id } of cuts.slice(cuts.findIndex((cut) => cut.id === 'c9'))) if (values[id]) expect(open(values[id])).toBeGreaterThanOrEqual(open(values[peak]) - 1)
    const gone = (pick: (one: FaceValues) => number): number => (pick(back) - pick(values[peak])) / (pick(values.c1) - pick(values[peak]))
    expect(gone(({ eyes }) => eyes[1].brow[0][1])).toBeGreaterThan(gone(({ eyes }) => eyes[1].upper[0][1] + eyes[1].upper[1][1]))
    expect(back.wrinkle).toEqual([])
  })
  it('슬픔은 돌아올 때 눈이 다시 감기지 않고 귀가 차례로 올라온다', () => {
    const { cuts, values, peak } = faceMotion(fox.rest, { ...fox.angry, ears: fox.rest.ears.map((ear, i) => swingEar(ear, [i ? 185 : 5, 170])) } as FaceValues, 'sad', size)
    const back = cuts.slice(cuts.map(drawnCut).lastIndexOf(peak)).map((cut) => values[drawnCut(cut)])
    const open = ({ eyes }: FaceValues): number => { const { upper, lower } = eyes[1]; return Math.max(...lower.map(([, y]) => y)) - Math.min(...upper.map(([, y]) => y)) }
    const tip = ({ ears }: FaceValues): number => Math.min(...ears.slice(1).flat().map(([, y]) => y))
    for (const one of back) expect(open(one)).toBeGreaterThanOrEqual(open(back[0]) - 1)
    for (let i = 1; i < back.length; i++) expect(tip(back[i])).toBeLessThanOrEqual(tip(back[i - 1]) + 1)
    expect(back.at(-1)).toEqual(values.c1)
  })
  it('눈물은 처음 박자에서 자라며 나오고, 한 컷에 통째로 나오면 알린다', () => {
    const peak = { ...fox.angry, drops: [[[90, 100], [88, 108], [90, 112]]] } as FaceValues
    const sad = faceMotion(fox.rest, peak, 'sad', size)
    expect(suddenTears(sad)).toEqual([])
    const values = { ...sad.values, c4: { ...sad.values.c4, drops: [] } }
    expect(suddenTears({ cuts: sad.cuts, values })).toEqual(['m1'])
  })
  it('경계를 끌면 두 컷이 나눠 갖고 40ms 밑으로 가지 않는다', () => {
    const cuts = [{ id: 'a', ms: 100 }, { id: 'b', ms: 100 }]
    expect(moveEdge(cuts, 0, 130).map(({ ms }) => ms)).toEqual([130, 70])
    expect(moveEdge(cuts, 0, 500).map(({ ms }) => ms)).toEqual([160, 40])
  })
})

describe('W245 얼굴 선', () => {
  it('귀를 눕혀도 길이가 같고, 가장자리에 두 칸을 남긴다', () => {
    const ear = fox.rest.ears[0]!, root = ear[0]
    const swung = swingEar(ear, [root[0] - 60, root[1]])
    expect(earLength(swung)).toBeCloseTo(earLength(ear), 0)
    const xs = faceCurve(insetEar(swung, size)).map(([x]) => x)
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(1.9)
    expect(swung[0]).toEqual(root)
  })
  it('귀 하나를 옮기면 그 귀만 바뀐 부위이고, 바뀌는 곳은 다른 귀와 눈에 닿지 않는다', () => {
    const ears = fox.angry.ears as [FaceValues['jaw'][0], FaceValues['jaw'][0]], tip = ears[0][earTip(ears[0])]
    const moved = { ...fox.angry, ears: [swingEar(ears[0], [tip[0], tip[1] + 7]), ears[1]] } as FaceValues
    expect(changedParts(fox.angry, moved)).toEqual(['ear_l'])
    const area = faceArea(size, [fox.angry, moved], ['ear_l'])
    const at = ([x, y]: [number, number]): number => area[Math.round(y) * 192 + Math.round(x)]
    expect(at(tip)).toBe(1)
    expect(at(ears[1][earTip(ears[1])])).toBe(0)
    expect(at(fox.angry.nose)).toBe(0)
  })
  it('고개를 돌렸다 되돌리면 고개만 바뀌었다고 하고 선이 제자리로 온다', () => {
    const tilted = tiltHead(fox.angry, [2, -1, 6])
    expect(changedParts(fox.angry, tilted)).toEqual(['head'])
    const back = tiltHead(tilted, [0, 0, 0])
    expect(Math.hypot(back.nose[0] - fox.angry.nose[0], back.nose[1] - fox.angry.nose[1])).toBeLessThan(0.3)
  })
  it('부푼 볼의 바깥선이 바뀌는 곳에 든다', () => {
    const puffed = { ...fox.angry, puff: [5, 5] } as FaceValues, [x, y] = fox.rest.jaw[1][2]
    expect(faceArea(size, [fox.rest, puffed])[Math.round(y) * 192 + Math.round(x) + 4]).toBe(1)
  })
})

it('W245 표정은 고르지 않으면 Opus 높음으로 그리고, 고른 것과 시안은 그대로 둔다', () => {
  const none = { tool: 'claude', account: null, model: null, effort: null } as const
  expect(faceChoice({ type: 'peak', id: 'a' }, none)).toMatchObject({ model: 'opus', effort: 'high' })
  expect(faceChoice({ type: 'peak', id: 'a' }, { ...none, model: 'sonnet', effort: 'medium' })).toMatchObject({ model: 'sonnet', effort: 'medium' })
  expect(faceChoice({ type: 'cuts', id: 'a' }, { ...none, tool: 'codex' })).toMatchObject({ model: null, effort: 'high' })
  expect(faceChoice({ type: 'concept', id: 'a' }, { ...none, tool: 'codex' })).toEqual({ ...none, tool: 'codex' })
})
