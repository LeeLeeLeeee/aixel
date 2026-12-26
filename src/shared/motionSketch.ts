import { BODY_TURNS, type BodyTurn } from './bodyTurn'
import { MS_LIMIT, type MotionCut, type MotionDoc } from './mannequinMotion'
import type { BodyPlanRef } from './bodyPlan'
import { motionFileNameBad } from './motions'

/** W228 「AI 그림 8컷으로 시작」: one AI picture of a motion, four cuts across and two down, which its poses are read from. */
export const SKETCH = { cuts: 8, columns: 4, rows: 2 } as const
export const SKETCH_MS = { min: 200, max: 5000, value: 800 } as const

export interface MotionSketchAsk {
  name: string
  request: string
  /** Playing time of all the cuts together. */
  ms: number
  turn: BodyTurn
}

export interface SketchCut extends Pick<MotionCut, 'id' | 'label' | 'ms'> {
  air?: true
  /** W232: how far (0…360°) the body has gone over the picked way here, as the AI planned it before drawing. Forward and back only. */
  turned?: number
  /** A moment the person wants kept, checked first when the poses are read. */
  star?: true
  /** The picture is not used: the pose is filled in from the cuts beside it. */
  between?: true
}

export interface MotionSketch extends MotionSketchAsk {
  schemaVersion: 1
  /** The id of the run that drew it. */
  id: string
  createdAt: string
  cuts: SketchCut[]
}

/** `sheet`: the picture as a data URL. `poseId`: the copy its poses were read into. */
export interface MotionSketchView extends MotionSketch {
  sheet: string
  poseId?: string
}

export type MotionSketchAction =
  | { type: 'list' }
  | { type: 'save'; id: string; sketch: Pick<MotionSketch, 'name' | 'turn' | 'cuts'> }
  | { type: 'discard'; id: string }

/** Why the ask cannot be run, or null. */
export function sketchAskProblem({ name, request, ms, turn }: MotionSketchAsk): string | null {
  if (!name.trim() || name.trim().length > 80) return '새 동작 이름을 1~80자로 적어 주세요'
  if (motionFileNameBad(name)) return 'PNG 파일 이름으로 쓸 수 있는 동작 이름을 적어 주세요'
  if (!request.trim() || request.length > 1000) return '동작을 1~1000자로 설명해 주세요'
  if (!Number.isInteger(ms) || ms < SKETCH_MS.min || ms > SKETCH_MS.max) return `재생 시간은 ${SKETCH_MS.min / 1000}~${SKETCH_MS.max / 1000}초입니다`
  if (!BODY_TURNS.includes(turn)) return '도는 방향을 골라 주세요'
  return null
}

/** The first and the last cut hold the motion's ends, so their pictures are always read. */
export const canFill = (index: number): boolean => index > 0 && index < SKETCH.cuts - 1

/** Shares `total` ms among the cuts in the AI's proportions. */
export function shareTime(parts: readonly number[], total: number): number[] {
  const sum = parts.reduce((a, b) => a + b, 0)
  const times = parts.map((part) => Math.max(MS_LIMIT.min, Math.round(part / sum * total)))
  times[times.indexOf(Math.max(...times))] += total - times.reduce((a, b) => a + b, 0)
  return times
}

/** The motion the poses are read into: the sketch's cuts and times, with standing poses at the cuts whose picture is used. */
export function sketchMotion({ name, turn, cuts }: Pick<MotionSketch, 'name' | 'turn' | 'cuts'>, body: BodyPlanRef): MotionDoc {
  return {
    kind: 'motion', name, template: body.template, templateVersion: body.templateVersion, loop: false, travel: 0, hit: null, turn,
    cuts: cuts.map(({ id, label, ms, air }) => ({ id, label, ms, ...(air && { air }) })),
    keys: Object.fromEntries(cuts.filter(({ between }) => !between).map(({ id }) => [id, { pose: {}, ease: 'linear' as const }]))
  }
}
