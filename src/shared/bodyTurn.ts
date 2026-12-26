import type { MannequinPose } from './mannequin'
import type { MotionDoc } from './mannequinMotion'

/** W228: which way the whole body turns in a motion, as the person picked it. It decides how the cuts between keys are filled. */
export const BODY_TURNS = ['none', 'forward', 'back', 'left', 'right'] as const
export type BodyTurn = (typeof BODY_TURNS)[number]
export const TURN_WORDS: Record<BodyTurn, string> = { none: '안 돎', forward: '앞으로', back: '뒤로', left: '왼쪽', right: '오른쪽' }

const TURN_KEYS = ['root.pitch', 'root.yaw'] as const
type TurnKey = (typeof TURN_KEYS)[number]
const WAY: Record<BodyTurn, { key: TurnKey; sign: 1 | -1 } | null> = {
  none: null,
  forward: { key: 'root.pitch', sign: 1 }, back: { key: 'root.pitch', sign: -1 },
  left: { key: 'root.yaw', sign: 1 }, right: { key: 'root.yaw', sign: -1 }
}
/** Less than this is a lean, not a turn. */
const LEAN = 45

/** An angle written within ±180°. */
export const wrapTurn = (angle: number): number => Math.abs(angle) <= 180 ? angle : angle - 360 * Math.round(angle / 360)

type TurnSource = Pick<MotionDoc, 'cuts' | 'keys' | 'loop' | 'turn'>
type Segment = { from: number; to: number; between: number } & Record<TurnKey, number>

/**
 * How far the body turns from each key to the next. Crossing 180° goes on instead of unwinding. A motion without `turn`
 * keeps its 돌기 values as they are, because older ones spin fully by going from -180 to 180.
 */
function turnSegments({ cuts, keys, turn }: TurnSource): Segment[] {
  const keyed = cuts.flatMap((cut, i) => keys[cut.id] ? [i] : [])
  const way = turn ? WAY[turn] : null
  const step = (key: TurnKey, from: MannequinPose, to: MannequinPose): number => {
    const raw = (to[key] ?? 0) - (from[key] ?? 0)
    if (key === 'root.yaw' && !turn) return raw
    if (way?.key === key && Math.abs(raw) === 180) return 180 * way.sign
    return Math.abs(raw) > 180 ? raw - 360 * Math.sign(raw) : raw
  }
  const segments = keyed.slice(1).map((to, i) => {
    const from = keyed[i]
    const [a, b] = [keys[cuts[from].id].pose, keys[cuts[to].id].pose]
    return { from, to, between: to - from - 1, 'root.pitch': step('root.pitch', a, b), 'root.yaw': step('root.yaw', a, b) }
  })
  if (!way) return segments
  // The keys alone can hide the turn when the cuts that show it are filled in: the longest filled stretch makes it.
  // One that already goes that way is left alone, since a turn and a half within it means the keys are wrong.
  const total = segments.reduce((sum, segment) => sum + segment[way.key], 0)
  const longest = segments.reduce<Segment | null>((best, segment) =>
    segment.between > (best?.between ?? 0) && segment[way.key] * way.sign <= 0 ? segment : best, null)
  if (Math.abs(total) < LEAN && longest) longest[way.key] += 360 * way.sign
  return segments
}

/** The turn from the key at `from` to the key at `to`, or null for the way back to the first key of a loop. */
export function turnBetween(motion: TurnSource, from: number, to: number): Record<TurnKey, number> | null {
  return turnSegments(motion).find((segment) => segment.from === from && segment.to === to) ?? null
}

/** Why the poses do not turn the way the person picked, or null. */
export function turnMismatch(motion: TurnSource): string | null {
  const { turn } = motion
  if (!turn) return null
  const segments = turnSegments(motion)
  const total = (key: TurnKey): number => segments.reduce((sum, segment) => sum + segment[key], 0)
  const words = (key: TurnKey): string => {
    const way = BODY_TURNS.find((name) => WAY[name]?.key === key && WAY[name]?.sign === Math.sign(total(key)))
    return way === 'left' || way === 'right' ? `${TURN_WORDS[way]}으로` : way ? TURN_WORDS[way] : ''
  }
  const way = WAY[turn]
  if (!way) {
    const key = TURN_KEYS.find((name) => Math.abs(total(name)) >= 180)
    return key ? `「안 돎」을 골랐는데 자세는 ${words(key)} 돕니다` : null
  }
  if (total(way.key) * way.sign >= LEAN) return null
  if (total(way.key) * way.sign <= -LEAN) return `도는 방향은 「${TURN_WORDS[turn]}」인데 자세는 ${words(way.key)} 돕니다`
  return `도는 방향은 「${TURN_WORDS[turn]}」인데 자세는 돌지 않습니다`
}

/** The same motion turning the other way: the picked axis' turned values change sign, leans stay. */
export function reverseTurn(motion: MotionDoc): MotionDoc {
  const way = motion.turn ? WAY[motion.turn] : null
  if (!way) return motion
  const keys = Object.fromEntries(Object.entries(motion.keys).map(([id, key]) => {
    const value = key.pose[way.key] ?? 0
    return [id, Math.abs(value) < LEAN ? key : { ...key, pose: { ...key.pose, [way.key]: -value } }]
  }))
  return { ...motion, keys }
}
