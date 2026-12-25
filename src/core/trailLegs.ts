/** W222: the legs of a walk: read from a file, kept while the body's picture changes, first set, and checked. */
import { asArray, asInt, asRecord } from '../shared/json'
import { opaqueBox } from '../shared/mannequinHandles'
import {
  firstLegs, isWalkCount, legLengths, WALK_COUNTS, WALK_FOOT_MAX, WALK_REACH, WALK_STRIDE,
  type TrailDoc, type TrailIssue, type TrailPoint, type WalkDoc, type WalkLeg
} from '../shared/trail'
import type { Rgba } from './png'

interface Size { width: number; height: number }

/** 「왼쪽 1번째 다리」, counted from the front. */
export const legName = (leg: number): string => `${leg % 2 ? '오른쪽' : '왼쪽'} ${Math.floor(leg / 2) + 1}번째 다리`

function readPair(value: unknown, what: string): TrailPoint {
  const point = asArray(value, what)
  if (point.length !== 2) throw new Error(`${what}: 자리는 [x, y]입니다`)
  return [asInt(point[0], what), asInt(point[1], what)]
}

export function readLegs(value: unknown, body: Size | undefined): WalkLeg[] {
  const legs = asArray(value, '다리')
  if (!legs.length) return []
  if (!isWalkCount(legs.length)) throw new Error(`다리는 ${WALK_COUNTS.join(', ')}개 중 하나입니다`)
  if (!body) throw new Error('몸통 그림이 없으면 다리를 붙일 수 없습니다')
  return legs.map((leg, i) => {
    const raw = asRecord(leg, legName(i))
    const [hip, foot] = [readPair(raw.hip, legName(i)), readPair(raw.foot, legName(i))]
    if (hip[0] < 0 || hip[1] < 0 || hip[0] >= body.width || hip[1] >= body.height) throw new Error(`${legName(i)}: 몸통에 붙는 자리가 몸통 그림 밖에 있습니다`)
    if (foot.some((v) => Math.abs(v) > WALK_FOOT_MAX)) throw new Error(`${legName(i)}: 발은 몸통에서 ${WALK_FOOT_MAX}px 안에 있어야 합니다`)
    if (raw.bend !== 1 && raw.bend !== -1) throw new Error(`${legName(i)}: 무릎을 굽히는 쪽이 올바르지 않습니다`)
    return { hip, foot, bend: raw.bend }
  })
}

export function readStride(value: unknown): number {
  const stride = asInt(value, '보폭', WALK_STRIDE.min)
  if (stride > WALK_STRIDE.max) throw new Error(`보폭은 ${WALK_STRIDE.min}~${WALK_STRIDE.max}px입니다`)
  return stride
}

const within = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v))

/** The legs on another picture of the body: `carry` keeps them on their pixel, else the middles of the two meet. */
export function movedLegs(legs: WalkLeg[], from: Size, to: Size, carry?: (point: TrailPoint) => TrailPoint): WalkLeg[] {
  const [dx, dy] = [Math.round((to.width - from.width) / 2), Math.round((to.height - from.height) / 2)]
  const move = carry ?? (([x, y]: TrailPoint): TrailPoint => [x + dx, y + dy])
  return legs.map(({ hip, foot, bend }) => {
    const [[hx, hy], [fx, fy]] = [move(hip), move(foot)]
    return {
      hip: [within(hx, 0, to.width - 1), within(hy, 0, to.height - 1)], bend,
      foot: [within(fx, -WALK_FOOT_MAX, WALK_FOOT_MAX), within(fy, -WALK_FOOT_MAX, WALK_FOOT_MAX)]
    }
  })
}

/**
 * Four legs and a stride once all three pictures are there. `hip`: where 06/08 carries the picked leg; the pair nearest
 * to it starts there, on both sides.
 */
export function withFirstLegs(doc: WalkDoc, body: Rgba, hip: TrailPoint | null): WalkDoc {
  const { left, top, right, bottom } = opaqueBox(body) ?? { left: 0, top: 0, right: body.width - 1, bottom: body.height - 1 }
  const edge = (x: number): [number, number] => {
    const column = Array.from({ length: body.height }, (_, y) => y).filter((y) => body.data[(y * body.width + x) * 4 + 3])
    return column.length ? [column[0], column.at(-1)!] : [top, bottom]
  }
  const legs = firstLegs(doc.parts, 4, { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }, edge)
  if (hip) {
    const near = legs.reduce((best, leg, i) => Math.abs(leg.hip[0] - hip[0]) < Math.abs(legs[best].hip[0] - hip[0]) ? i : best, 0)
    const pair = near - near % 2
    const [up, down] = [Math.min(hip[1], top + bottom - hip[1]), Math.max(hip[1], top + bottom - hip[1])]
    for (const i of [pair, pair + 1]) {
      const [leg, y] = [legs[i], within(i % 2 ? down : up, 0, body.height - 1)]
      legs[i] = { ...leg, hip: [hip[0], y], foot: [leg.foot[0] + hip[0] - leg.hip[0], leg.foot[1] + y - leg.hip[1]] }
    }
  }
  const [upper, lower] = legLengths(doc.parts)
  return { ...doc, legs, stride: within(Math.round((upper + lower) / 2), WALK_STRIDE.min, WALK_STRIDE.max) }
}

/**
 * What the game changes about the legs (`walk_trail.gd`): a foot at rest farther than `WALK_REACH` of the leg, or nearer
 * than the two parts fold, is moved in; a stride some leg cannot take is shortened for all of them.
 */
export function legIssues({ parts, legs, stride }: WalkDoc): TrailIssue[] {
  const [upper, lower] = legLengths(parts)
  const [near, far] = [Math.abs(upper - lower), (upper + lower) * WALK_REACH]
  const issues: TrailIssue[] = []
  const limits = legs.map(({ hip, foot }, leg) => {
    const [dx, dy] = [foot[0] - hip[0], foot[1] - hip[1]]
    const length = Math.hypot(dx, dy)
    const used = within(length, near, far)
    // Half a pixel: joints are whole pixels.
    if (Math.abs(used - length) > 0.5) {
      issues.push({ id: `leg-${leg}`, part: 'head', leg, block: false, text: `${legName(leg)}의 발이 ${length > far ? '다리가 닿는 곳보다 멉니다' : '몸에 너무 가깝습니다'}. 게임에서는 닿는 자리로 옮겨집니다.` })
    }
    const [x, y] = length ? [dx * used / length, dy * used / length] : [0, used]
    return 4 * (Math.sqrt((upper + lower) ** 2 - y ** 2) - Math.abs(x))
  })
  const limit = Math.floor(Math.min(...limits))
  if (stride > limit) {
    const leg = limits.indexOf(Math.min(...limits))
    issues.push({ id: 'stride', part: 'head', leg, block: false, text: `보폭 ${stride}px은 ${legName(leg)}가 딛지 못해 게임에서 ${limit}px로 줄어듭니다.` })
  }
  return issues
}

export const legsMissing = (doc: TrailDoc): doc is WalkDoc => doc.kind === 'walk' && !doc.legs.length && !!doc.parts.head && !!doc.parts.body && !!doc.parts.tail
