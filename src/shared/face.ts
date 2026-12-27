/** W245 표정: an upper body or a face drawn in several expressions, each one a motion that starts and ends on 평온. */
import type { CharacterComposition } from './initialPose'
import type { PinnedInput } from './motions'
import type { RunChoice } from './runs'

export type FacePoint = [number, number]
/** Points the curve goes through in order, in cells of the picture. */
export type FaceLine = FacePoint[]
/** Middle x and y, half width, half height. */
export type FaceOval = [number, number, number, number]

/** `upper` and `lower` share both ends. A shut eye has both on one line. */
export interface FaceEye { upper: FaceLine; lower: FaceLine; iris: FaceOval; brow: FaceLine }
/** What lines cannot say, one line each: the fur over the eyes, the wrinkles, the cheeks, the feel of the mouth. */
export type FaceNotes = Partial<Record<'brow' | 'nose' | 'cheek' | 'mouth', string>>

/**
 * 모형: where the parts of one picture are. Pairs go left to right on the screen. Every place is where the part is in
 * the picture itself, with the head's own move already in it.
 */
export interface FaceValues {
  eyes: [FaceEye, FaceEye]
  nose: FacePoint
  chin: FacePoint
  /** One line: shut. Two lines sharing both ends: open. */
  mouth: FaceLine[]
  cheeks: [FaceOval, FaceOval]
  /** How strong the blush is; 평온 is 1. */
  blush: number
  axis: [FacePoint, FacePoint]
  teeth: FaceLine[]
  tongue: FaceLine[]
  drops: FaceLine[]
  wrinkle: FaceLine[]
  /** Each cheek's outline in 평온, from beside the eye down to the chin. */
  jaw: [FaceLine, FaceLine]
  /** Cells each cheek's outline stands out past `jaw`. */
  puff: [number, number]
  notes: FaceNotes
  /** Root, tip, root along the outline; none for a person's ears. The same points in the same order in every picture. */
  ears: [] | [FaceLine, FaceLine]
  /** How far the whole head (hat and hair with it) is from 평온: cells right, cells down, degrees clockwise. */
  head: [number, number, number]
  /** From the picture's left edge to its right: what is above goes with the head, the rest with the shoulders. */
  neck: FaceLine
  /** Cells the shoulders are lower than in 평온. */
  shoulder: number
}

export const FACE_PARTS = ['eye_l', 'eye_r', 'brow_l', 'brow_r', 'mouth', 'cheek_l', 'cheek_r', 'ear_l', 'ear_r', 'head'] as const
export type FacePart = (typeof FACE_PARTS)[number]
/** Left and right are the screen's. */
export const FACE_PART_LABELS: Record<FacePart, string> = {
  eye_l: '왼쪽 눈', eye_r: '오른쪽 눈', brow_l: '왼쪽 눈썹', brow_r: '오른쪽 눈썹', mouth: '입',
  cheek_l: '왼쪽 볼', cheek_r: '오른쪽 볼', ear_l: '왼쪽 귀', ear_r: '오른쪽 귀', head: '고개'
}

/** `pictures`: drawn cuts of one expression. `cuts`: cuts it plays, the reused ones too. `colors`: 평온 and every expression. */
export const FACE_LIMITS = { pictures: 24, cuts: 48, ms: 40, colors: 48, name: 20, request: 200 } as const

export const FACE_TIMINGS = ['smile', 'laugh', 'angry', 'sad', 'contempt', 'surprise'] as const
/** Whose timing an expression plays with. */
export type FaceTiming = (typeof FACE_TIMINGS)[number]
export const FACE_STARTERS: readonly { timing: FaceTiming; name: string; request: string }[] = [
  { timing: 'smile', name: '웃음', request: '입꼬리가 올라가고 눈이 부드럽게 휘는 반가운 웃음' },
  { timing: 'laugh', name: '폭소', request: '눈을 꼭 감고 입을 크게 벌려 터뜨리는 웃음' },
  { timing: 'angry', name: '화남', request: '눈썹이 가운데로 몰리고 눈을 부릅뜬 화난 얼굴' },
  { timing: 'sad', name: '슬픔', request: '눈썹 안쪽이 올라가고 눈물이 고인 슬픈 얼굴' },
  { timing: 'contempt', name: '경멸', request: '눈을 반쯤 내리깔고 한쪽 입꼬리만 올린 깔보는 얼굴' }
]

export const FACE_MOVES = [...FACE_STARTERS, { timing: 'surprise', name: '놀람' }] as const

export function suggestedTiming(name: string): FaceTiming {
  const word = name.trim()
  if (/놀라|놀람|깜짝|당황|경악|충격/.test(word)) return 'surprise'
  if (/폭소|빵 터|깔깔/.test(word)) return 'laugh'
  if (/화남|화난|분노|짜증|성난/.test(word)) return 'angry'
  if (/슬픔|슬픈|울음|눈물|우울/.test(word)) return 'sad'
  if (/경멸|비웃|무시/.test(word)) return 'contempt'
  return 'smile'
}

/** One cut as it plays. `same`: shows that drawn cut's picture again; a drawn cut has none. */
export interface FaceCut { id: string; ms: number; same?: string }

/** Kept with the expression's motion (`motion.json`) when it is confirmed. */
export interface FaceMotion {
  name: string
  request: string
  concept: string
  /** The drawn cut that is the peak. */
  peak: string
  cuts: FaceCut[]
  /** By drawn cut. */
  values: Record<string, FaceValues>
  /** The first and the last cut of the stretch the expression is held for. The bundle stores the index of the last one. */
  hold: [string, string]
}

/** Bounds of the face without ears, with one cell around the confirmed guides. */
export function portraitBounds(width: number, height: number, rest: FaceValues, frames: FaceValues[]) {
  const points = [rest, ...frames].flatMap(v => [
    ...v.eyes.flatMap(e => [...e.upper, ...e.lower, ...e.brow]), v.chin, v.nose, ...v.jaw.flat(), ...v.mouth.flat(),
    ...v.cheeks.flatMap(([x, y, w, h]): FacePoint[] => [[x - w, y - h], [x + w, y + h]])
  ])
  const xs = points.map(p => p[0]), ys = points.map(p => p[1])
  const x = Math.max(0, Math.floor(Math.min(...xs)) - 1), y = Math.max(0, Math.floor(Math.min(...ys)) - 1)
  const right = Math.min(width, Math.ceil(Math.max(...xs)) + 1), bottom = Math.min(height, Math.ceil(Math.max(...ys)) + 1)
  if (right <= x || bottom <= y) return
  const offset = rest.nose[0] - (rest.axis[0][0] + rest.axis[1][0]) / 2
  return { face: [x, y, right - x, bottom - y], facing: Math.abs(offset) <= 1 ? 'front' : offset < 0 ? 'left' : 'right' }
}

export interface FaceCheck { level: 'block' | 'notice'; text: string; /** The drawn cut it is about. */ cut?: string }

// ── 화면이 읽는 것 ─────────────────────────────────────────

export interface FaceRestView {
  values: FaceValues
  confirmed: boolean
}
export interface FacePeakView {
  /** Data URL. */
  picture: string
  /** The lines the picture was drawn from. */
  values: FaceValues
  /** Lines moved since: the picture has to be drawn again, or the change undone, before it can be confirmed. */
  edited?: FaceValues
  /** 바뀌는 곳 as a data URL: white where cells may change, clear elsewhere. For `edited` when there is one. */
  area: string
  checks: FaceCheck[]
  confirmed: boolean
}
export interface FaceMotionView {
  cuts: FaceCut[]
  peak: string
  hold: [string, string]
  /** By drawn cut. */
  values: Record<string, FaceValues>
  /** Data URLs by drawn cut. A cut without one waits to be drawn. */
  pictures: Record<string, string>
  /** 바뀌는 곳 by drawn cut, as in the peak. */
  areas: Record<string, string>
  checks: FaceCheck[]
  /** The confirmed 판, and whether it still is what is shown. */
  version: number | null
  confirmed: boolean
}
export interface FaceExpressionView {
  id: string
  name: string
  request: string
  timing: FaceTiming
  /** Made along with the others; an unticked one is left as it is. */
  use: boolean
  concepts: { id: string; picture: string }[]
  /** The picked 시안. */
  concept: string | null
  peak: FacePeakView | null
  motion: FaceMotionView | null
}
export interface FaceView {
  /** Why no expression can be made here (glasses, a beak, no confirmed 손질), or null. */
  why: string | null
  /** 손질 was confirmed again after the 얼굴 자리 were read. */
  stale: boolean
  picture: string
  width: number
  height: number
  front: boolean
  rest: FaceRestView | null
  expressions: FaceExpressionView[]
  /** Colours of 평온 and every expression together. */
  colors: number
}

// ── 화면이 시키는 것 ───────────────────────────────────────

/** What is done at once. Every one answers with the new `FaceView`. */
export type FaceAction =
  | { type: 'open' }
  | { type: 'rest-save'; values: FaceValues }
  | { type: 'rest-confirm' }
  | { type: 'add'; name: string; request: string; timing?: FaceTiming }
  | { type: 'remove'; id: string }
  | { type: 'change'; id: string; use?: boolean; concept?: string; timing?: FaceTiming }
  | { type: 'peak-save'; id: string; values: FaceValues }
  | { type: 'peak-cancel'; id: string }
  /** Also sets every one's first timing, in-betweens for the ears included. */
  | { type: 'peaks-confirm'; ids: string[] }
  | { type: 'cuts-save'; id: string; cuts: FaceCut[] }
  /** Puts a cut to draw between this one and the next; the two share their time with it. */
  | { type: 'cut-add'; id: string; after: string }
  | { type: 'cut-remove'; id: string; cut: string }
  | { type: 'cut-values'; id: string; cut: string; values: FaceValues }
  | { type: 'motions-confirm'; ids: string[] }

/** What an AI does, as the run task `{ kind: 'face', job }` on 04-touch. One run per expression: one that fails leaves the others. */
export type FaceJob =
  | { type: 'rest' }
  /** Codex only. */
  | { type: 'concept'; id: string; reason?: string }
  /** Reads the values off the 시안, then draws the peak. */
  | { type: 'peak'; id: string }
  /** Draws again what `edited` moved, and nothing else. */
  | { type: 'redraw'; id: string }
  /** 말로 고치기: one line about one spot of the peak, or of a cut. */
  | { type: 'word'; id: string; at: FacePoint; text: string; cut?: string }
  /** Draws the motion's cuts that wait, or these. */
  | { type: 'cuts'; id: string; cuts?: string[] }

/** The work of the source this book was read from. */
export type FaceSource = PinnedInput

/** Expressions are made for a visible face seen from the front or at an angle, drawn close. */
export const takesFaces = (composition?: CharacterComposition): boolean =>
  !!composition && composition.range !== 'full' && composition.face === 'visible' && composition.view !== 'side'

/**
 * The AI a face step runs on when the person picked no model: the pictures accepted in W245 were all made with Opus on
 * high. A 시안 is one image generation, so it keeps the app's own defaults.
 */
export const faceChoice = (job: FaceJob, choice: RunChoice): RunChoice => job.type === 'concept' ? choice
  : { ...choice, model: choice.model ?? (choice.tool === 'claude' ? 'opus' : null), effort: choice.effort ?? 'high' }
