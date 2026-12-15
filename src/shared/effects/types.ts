import type { ValueLayerSampling, ValueTouch } from './touches'
import type { StrokeBody } from './paths'

export type ProceduralStyle = 'ring' | 'dust' | 'sparks' | 'trail' | 'slash' | 'lines' | 'orb' | 'streak'
export type EffectStyle = ProceduralStyle | StrokeBody['style']

export interface RingParams { color: string; lifeMs: number; startRadius: number; endRadius: number; thickness: number; squash: number }
export interface DustParams { color: string; lifeMs: number; count: number; spread: number; rise: number; size: number }
export interface SparksParams {
  /** fixed = `colors`; target = the hit character's own vivid colours (falls back to `colors`). */
  colorSource: 'fixed' | 'target'
  colors: string[]
  lifeMs: number; count: number; speed: number; gravity: number; spreadDeg: number; size: number
  /** star = four-point twinkle that shrinks; square = flying chip. */
  shape: 'square' | 'star'
}
export interface TrailParams { lifeMs: number; count: number; gapMs: number; alpha: number; tint: string; tintAmount: number }
// E5 새 재료(물결 3). 각도는 0° = 바라보는 앞, +는 아래로(화면 y가 아래로 늘어남).
/** 휘두르기 궤적: fromDeg에서 toDeg로 쓸고 지나가는 호. 수명의 sweep%에 끝까지 쓸고, 남은 시간에 꼬리부터 줄어든다. */
export interface SlashParams { color: string; lifeMs: number; radius: number; thickness: number; fromDeg: number; toDeg: number; sweep: number; squash: number }
/** 충격선: 한 점에서 바깥으로 뻗어 나가며 짧아지는 선. */
export interface LinesParams { color: string; lifeMs: number; count: number; inner: number; length: number; speed: number; spreadDeg: number }
/** 투사체 몸통: 공격 물체 자리의 둥근 덩어리. 가운데 색(core)과 맥동. */
export interface OrbParams { color: string; core: string; lifeMs: number; radius: number; pulse: number; pulseMs: number }
/** 투사체 꼬리: 나아가는 방향 뒤로 끌리는 줄. 끝으로 갈수록 옅어진다. */
export interface StreakParams { color: string; lifeMs: number; length: number; thickness: number; fade: number }
export type EffectBody =
  | { style: 'ring'; params: RingParams }
  | { style: 'dust'; params: DustParams }
  | { style: 'sparks'; params: SparksParams }
  | { style: 'trail'; params: TrailParams }
  | { style: 'slash'; params: SlashParams }
  | { style: 'lines'; params: LinesParams }
  | { style: 'orb'; params: OrbParams }
  | { style: 'streak'; params: StreakParams }
  | StrokeBody

export const EFFECT_PALETTES = ['game'] as const
export type EffectTrigger = 'inherit'
export type EffectPalette = typeof EFFECT_PALETTES[number]
export type EffectColor = string | { palette: EffectPalette; index: number }
export type EffectPalettes = Partial<Record<EffectPalette, readonly string[]>>
export interface CurvePoint { t: number; value: number }
export interface ColorStop { t: number; color: EffectColor }

export type EffectLayer = EffectBody & {
  id: string; trigger: EffectTrigger; delayMs: number; follow: 'world' | 'anchor'
  order: number; offsetX: number; offsetY: number; scale: number
  curves?: { size?: CurvePoint[]; opacity?: CurvePoint[] }; colorRamp?: ColorStop[]
  hidden?: true
}

export interface EffectFile {
  version: 2
  id: string
  name: string
  description: string
  layers: EffectLayer[]
  seed?: number
  touches?: ValueTouch[]
  sampling?: ValueLayerSampling[]
}
