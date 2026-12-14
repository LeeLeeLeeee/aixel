/**
 * W75 size (plan-size.md 3): a body plan's game size, `gameSize` — which side measure (키 or 몸길이 from the side) is how
 * many times the game's person height. A plan without it (사람형, 네발) is 키 ×1, as before: the picture's height is the
 * game's person height. A character takes the measure when it is made (`StageDefaults.bodySize`), so a plan changed
 * later never resizes a character already made.
 */

export type BodyMeasure = 'height' | 'length'

export interface BodyGameSize {
  measure: BodyMeasure
  times: number
}

/** The character's measure in cells, worked out when it was made from its plan's `gameSize` and the person height. */
export interface BodySize extends BodyGameSize {
  cells: number
  /** The game's person height the multiple was taken of (리뷰 4: not a height typed for this one character). */
  personHeight: number
}

export const MEASURE_WORDS: Record<BodyMeasure, string> = { height: '키', length: '몸길이' }

/** The 배수 a plan or a new character may take (a whale is 4 people long; a small fish half a person). */
export const GAME_SIZE_TIMES = [0.1, 8] as const

export function gameSizeProblem(size: { measure: unknown; times: unknown }): string | null {
  if (size.measure !== 'height' && size.measure !== 'length') return '잴 곳은 키나 몸길이입니다'
  const times = size.times
  if (typeof times !== 'number' || !Number.isFinite(times) || times < GAME_SIZE_TIMES[0] || times > GAME_SIZE_TIMES[1]) {
    return `사람 키의 배수는 ${GAME_SIZE_TIMES[0]}–${GAME_SIZE_TIMES[1]}입니다`
  }
  return null
}

/** A plan's raw `gameSize`, checked; undefined when the plan has none. */
export function readGameSize(raw: unknown, fail: (why: string) => never): BodyGameSize | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) fail('gameSize: { measure, times }로 적습니다')
  const { measure, times } = raw as Record<string, unknown>
  const why = gameSizeProblem({ measure, times })
  if (why) fail(`gameSize: ${why}`)
  return { measure: measure as BodyMeasure, times: times as number }
}

export function bodySizeCells(personHeight: number, times: number): number {
  return Math.max(1, Math.round(personHeight * times))
}

/** 「1배」, 「0.5배」, 「1.5배」. */
export function timesText(times: number): string {
  return `${Number(times.toFixed(2))}배`
}

/** The new-asset line: 「몸 틀 물개 · 몸길이를 사람 키의 1배(48칸)로 맞춥니다」. */
export function bodySizeLine(planLabel: string, size: BodyGameSize, personHeight: number): string {
  const word = MEASURE_WORDS[size.measure]
  return `몸 틀 ${planLabel} · ${word}를 사람 키의 ${timesText(size.times)}(${bodySizeCells(personHeight, size.times)}칸)로 맞춥니다`
}

/** W75real2-10: the folded 「더 정하기」 line of a plan with a game size: 「몸길이는 사람 키의 1배(48px)」. */
export function bodySizeSummary(size: BodyGameSize, personHeight: number): string {
  return `${MEASURE_WORDS[size.measure]}는 사람 키의 ${timesText(size.times)}(${bodySizeCells(personHeight, size.times)}px)`
}
