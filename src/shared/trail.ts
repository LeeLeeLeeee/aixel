/**
 * W219: a top-view snake whose body follows the way its head went. The pictures face right (→). Points are source px
 * from the picture's top left. The bundle carries `SnakeTrail` in asset.json and three PNGs (export-bundle-spec v4).
 * W222: or a body carried by 2–8 legs that step by themselves (`WalkTrail`), in the same three PNGs: the head is the
 * upper leg, the tail the lower leg, and every leg is drawn with those two.
 * W223: the same for quarter and side views. The bundle says nothing of the view: the game that takes it draws by its own.
 */
import type { FinishSettings } from './finish'
import type { AssetViewpoint } from './mannequin'
import type { Direction } from './rig'

/** Where its work and confirmed versions are kept (`stages/trail/`), and its name in the records of a send. */
export const TRAIL_STAGE = 'trail'
export const TRAIL_BUNDLE_VERSION = 4
export const TRAIL_PARTS = ['tail', 'body', 'head'] as const
export type TrailPartId = (typeof TRAIL_PARTS)[number]
export const TRAIL_PART_WORDS: Record<TrailPartId, string> = { head: '머리', body: '몸통', tail: '꼬리' }
/** W222: the same three places of a body on legs. */
export const WALK_PART_WORDS: Record<TrailPartId, string> = { head: '윗다리', body: '몸통', tail: '아랫다리' }
export type TrailKind = 'snake' | 'walk'
export const TRAIL_KIND_WORDS: Record<TrailKind, string> = { snake: '경로 따라가기', walk: '다리로 걷기' }
export const trailWords = (kind: TrailKind): Record<TrailPartId, string> => kind === 'walk' ? WALK_PART_WORDS : TRAIL_PART_WORDS
/** The part's name where other pictures are listed too. */
export const trailPartName = (kind: TrailKind, id: TrailPartId): string => `${kind === 'walk' ? '보행' : '뱀'} ${trailWords(kind)[id]}`
export const trailFile = (id: TrailPartId): string => `trail-${id}.png`

export const TRAIL_COUNT = { min: 3, max: 15, start: 9 } as const
/** Distance between the two joints of a body piece. */
export const TRAIL_LENGTH = { min: 2, max: 256 } as const
export const TRAIL_PICTURE_MAX = 512
/** The smallest box cut from a picture: room for two joints and an overlap. */
export const TRAIL_BOX_MIN = 4

export const WALK_COUNTS = [2, 4, 6, 8] as const
export type WalkCount = (typeof WALK_COUNTS)[number]
/** Source px a foot goes over the ground in one step; the body goes half of it. */
export const WALK_STRIDE = { min: 1, max: 256 } as const
/** How far from the body's top left a foot may be, on either axis. */
export const WALK_FOOT_MAX = 1024
/** The part of a leg's length the game uses for a foot at rest, so the knee never locks straight. */
export const WALK_REACH = 0.95

export type TrailPoint = [number, number]
interface TrailPicture { width: number; height: number }

export interface SnakeTrail {
  kind: 'snake'
  count: number
  head: TrailPicture & { back: TrailPoint }
  body: TrailPicture & { front: TrailPoint; back: TrailPoint }
  tail: TrailPicture & { front: TrailPoint }
}

/**
 * `hip`: inside the body. `foot`: where it stands at rest, from the body's top left too, so it may be outside. Seen at a
 * slant or from the side the feet are below the body, by as much as it is off the floor.
 * `bend` 1: the knee goes to the side the way hip → foot points after a quarter turn clockwise on screen.
 */
export interface WalkLeg { hip: TrailPoint; foot: TrailPoint; bend: 1 | -1 }

export interface WalkTrail {
  kind: 'walk'
  count: WalkCount
  stride: number
  body: TrailPicture
  /** The upper leg; `front` is the joint nearer the body. The drawing may point any way. */
  head: TrailPicture & { front: TrailPoint; back: TrailPoint }
  /** The lower leg; `back` is the foot. */
  tail: TrailPicture & { front: TrailPoint; back: TrailPoint }
  /** From the front, in pairs: the left leg (up on screen, as the body looks right; the far one from the side) and then the right one. */
  legs: WalkLeg[]
}
export type MovementTrail = SnakeTrail | WalkTrail

export interface TrailBox { x: number; y: number; width: number; height: number }
/** Quarter turns clockwise that make the picture face right. */
export type TrailTurns = 0 | 1 | 2 | 3
/**
 * W223: how far a picture drawn along the floor of a quarter view (1 down for 2 along) is turned back before the quarter
 * turns, in halves of that slope, clockwise. Absent when it is not. The game turns a snake's pieces by the whole slope and
 * a body on legs by half of it, so each looks as it was drawn when it goes the way it was drawn.
 */
export type TrailTilt = 1 | -1 | 2 | -2

/** The confirmed picture the parts were cut from. */
export interface TrailSource {
  stageId: string
  version: number
  frameId: string
  turns: TrailTurns
  tilt?: TrailTilt
}

/** W221: what a cut part was made from. The picture is `TrailDoc.source`; its newest cut may be of a newer version. */
export interface TrailCutFrom { stageId: string; version: number; finish: FinishSettings | null }
/** W221: a confirmed part of 06 or 08 (its setup shape), turned to face right. */
export interface TrailRigFrom { stageId: string; version: number; shapeId: string; turns: TrailTurns; tilt?: TrailTilt }

export interface TrailPart extends TrailPicture {
  image: { hash: string; ext: string }
  /** Cut from `TrailDoc.source` (in the turned picture); none for a PNG put in by hand or a part of 06/08. */
  box?: TrailBox
  /** None for a PNG put in by hand, and for a part cut before W221. */
  from?: TrailCutFrom | TrailRigFrom
  front?: TrailPoint
  back?: TrailPoint
}

interface TrailDocBase {
  source: TrailSource | null
  parts: Partial<Record<TrailPartId, TrailPart>>
}

export interface SnakeDoc extends TrailDocBase {
  kind: 'snake'
  count: number
  /** Whether the part's dot sits in the body's ring. */
  joined: { head: boolean; tail: boolean }
}

export interface WalkDoc extends TrailDocBase {
  kind: 'walk'
  /** As in `WalkTrail`. Empty until all three parts are there; then core sets the first ones. */
  legs: WalkLeg[]
  stride: number
}
export type TrailDoc = SnakeDoc | WalkDoc

/** The part's joints: the head joins at its back, the tail at its front. */
export const TRAIL_JOINTS: Record<TrailPartId, readonly ('front' | 'back')[]> = { head: ['back'], body: ['front', 'back'], tail: ['front'] }

/** Both parts of a leg have two joints; the body has none, its hips are in `legs`. */
export const WALK_JOINTS: typeof TRAIL_JOINTS = { head: ['front', 'back'], body: [], tail: ['front', 'back'] }
export const trailJoints = (kind: TrailKind): typeof TRAIL_JOINTS => kind === 'walk' ? WALK_JOINTS : TRAIL_JOINTS

export const EMPTY_TRAIL: SnakeDoc = { kind: 'snake', count: TRAIL_COUNT.start, source: null, parts: {}, joined: { head: false, tail: false } }
export const EMPTY_WALK: WalkDoc = { kind: 'walk', source: null, parts: {}, legs: [], stride: 16 }

export interface TrailIssue {
  id: string
  part: TrailPartId
  text: string
  /** Stops the confirm. Others are told and left to the person. */
  block: boolean
  /** The leg it is about, as in `WalkDoc.legs`. */
  leg?: number
}

export interface TrailSourceView extends Omit<TrailSource, 'turns'> {
  id: string
  label: string
  turns: TrailTurns
  /** Not turned: as confirmed, or made level when it has a `tilt`. */
  picture: string
  width: number
  height: number
  /** The painted part of it. */
  paint: TrailBox
}

/** W221: a confirmed 06, or a direction's 08, whose parts can be used as they are. */
export interface TrailRigView {
  stageId: string
  version: number
  label: string
  turns: TrailTurns
  /** Its canvas and parts are made level. */
  tilt?: TrailTilt
  /** The canvas, not turned. */
  width: number
  height: number
  /** Back to front, each part's setup shape only. */
  parts: TrailRigPartView[]
}

export interface TrailRigPartView {
  shapeId: string
  partId: string
  label: string
  /** Not turned: as confirmed. */
  picture: string
  /** Where it sits on the canvas, not turned. */
  box: TrailBox
}

/** Why a part no longer looks like what it was made from. `gone`: `refresh` cannot make it again. */
export interface TrailBehind { part: TrailPartId; reason: 'version' | 'finish' | 'gone' }

export interface TrailView {
  hash: string
  camera: AssetViewpoint
  doc: TrailDoc
  images: Partial<Record<TrailPartId, string>>
  sources: TrailSourceView[]
  rigs: TrailRigView[]
  /** Parts to make again. Each is in `issues` too, as `behind-<part>`. */
  behind: TrailBehind[]
  undo: boolean
  redo: boolean
  version: number | null
  /** The work is what the newest version holds. */
  confirmed: boolean
  basicOnly: boolean
  issues: TrailIssue[]
}

/** What the character screen reads to place the step; absent for a character without pixel pictures. */
export interface TrailStatus {
  /** The 손질 its parts are cut from is confirmed. */
  ready: boolean
  version: number | null
  draft: boolean
}

/** The send screen's line. `version` null: nothing confirmed, so only the basic motions go. */
export interface TrailSend {
  notes?: string[]
  kind: TrailKind
  version: number | null
  /** Body pieces of a snake, legs of a walk. */
  count: number
  basicOnly: boolean
}

type TrailPoints = Partial<Record<TrailPartId, Pick<TrailPart, 'front' | 'back'>>>
export type SnakeEdit = Pick<SnakeDoc, 'count' | 'joined'> & { kind?: 'snake'; points: TrailPoints }
export type WalkEdit = Pick<WalkDoc, 'kind' | 'legs' | 'stride'> & { points: TrailPoints }

export type TrailAction =
  | { kind: 'cut'; hash: string; source: Pick<TrailSource, 'stageId' | 'frameId' | 'turns' | 'tilt'>; boxes: Partial<Record<TrailPartId, TrailBox>> }
  | { kind: 'picture'; hash: string; part: TrailPartId; png: Uint8Array }
  /** `parts`: shape ids of one 06/08. Their joints come along; a part not named stays. */
  | { kind: 'reuse'; hash: string; source: Pick<TrailRigFrom, 'stageId' | 'turns' | 'tilt'>; parts: Partial<Record<TrailPartId, string>> }
  /** Makes every part in `behind` again from the newest version, with the joints a person moved kept. */
  | { kind: 'refresh'; hash: string }
  | { kind: 'edit'; hash: string; doc: SnakeEdit }
  | { kind: 'edit'; hash: string; doc: WalkEdit }
  /** The last work of that kind again; without one, its first work with the picture and the body kept. */
  | { kind: 'kind'; hash: string; to: TrailKind }
  | { kind: 'undo'; hash: string }
  | { kind: 'redo'; hash: string }
  | { kind: 'confirm'; hash: string }
  | { kind: 'basicOnly'; on: boolean }

export type TrailResult = { ok: true; view: TrailView } | { ok: false; error: string }

export interface AixelTrailApi {
  open(target: { root: string; assetId: string }): Promise<TrailResult>
  act(target: { root: string; assetId: string }, action: TrailAction): Promise<TrailResult>
}

export const TRAIL_IPC = { open: 'trail:open', act: 'trail:act' } as const

/** Turns clockwise from where a picture faces to the right. */
export function turnsToRight(facing: Direction): TrailTurns {
  return facing === 's' ? 3 : facing.endsWith('w') ? 2 : facing === 'n' ? 1 : 0
}

/** What makes a picture facing that way the right-facing one of that way to move. */
export function tiltToLevel(facing: Direction, camera: AssetViewpoint, kind: TrailKind): TrailTilt | undefined {
  if (camera !== 'quarter' || facing.length < 2) return undefined
  const back = facing === 'se' || facing === 'nw'
  return kind === 'walk' ? back ? -1 : 1 : back ? -2 : 2
}

const size = ({ width, height }: TrailPicture): TrailPicture => ({ width, height })

/** The document as asset.json carries it, or null while a part, a joint or a join is missing. */
export function snakeTrail({ count, parts: { head, body, tail }, joined }: SnakeDoc): SnakeTrail | null {
  if (!head?.back || !body?.front || !body.back || !tail?.front || !joined.head || !joined.tail) return null
  return {
    kind: 'snake', count,
    head: { ...size(head), back: head.back },
    body: { ...size(body), front: body.front, back: body.back },
    tail: { ...size(tail), front: tail.front }
  }
}

/** The same for legs, or null while a part or a joint is missing. */
export function walkTrail({ parts: { head, body, tail }, legs, stride }: WalkDoc): WalkTrail | null {
  if (!head?.front || !head.back || !body || !tail?.front || !tail.back || !isWalkCount(legs.length)) return null
  return {
    kind: 'walk', count: legs.length, stride, body: size(body),
    head: { ...size(head), front: head.front, back: head.back }, tail: { ...size(tail), front: tail.front, back: tail.back },
    legs: legs.map(({ hip, foot, bend }) => ({ hip, foot, bend }))
  }
}

export const movementTrail = (doc: TrailDoc): MovementTrail | null => doc.kind === 'walk' ? walkTrail(doc) : snakeTrail(doc)

export const isWalkCount = (count: number): count is WalkCount => (WALK_COUNTS as readonly number[]).includes(count)

/** Length of the upper and the lower leg, joint to joint. */
export function legLengths({ head, tail }: TrailDoc['parts']): [number, number] {
  const length = (part?: TrailPart): number => part?.front && part.back ? Math.hypot(part.back[0] - part.front[0], part.back[1] - part.front[1]) : 0
  return [length(head), length(tail)]
}

/** 「왼쪽 1번째 다리」, counted from the front. From the side the left leg is the one behind the body. */
export const legName = (leg: number, camera: AssetViewpoint): string =>
  `${(camera === 'side' ? ['먼 쪽', '가까운 쪽'] : ['왼쪽', '오른쪽'])[leg % 2]} ${Math.floor(leg / 2) + 1}번째 다리`

/** The x of pair `pair` of `pairs`, from the front, over `left`…`right` of the body. */
const pairX = (pair: number, pairs: number, left: number, right: number): number => Math.round(right - (pair + 0.5) / pairs * (right - left))

/** The knee of a leg in the front half goes ahead, in the hind half back, so neighbours open out. `side` 0: the foot is up from the hip, 1: down. */
export const kneeOut = (pair: number, pairs: number, side: number): 1 | -1 => (pair * 2 < pairs) === (side === 0) ? 1 : -1

/**
 * Legs to start from: the hips spread over the body, 1–2 px inside its edge; the feet out at 3/4 of the leg's length, the
 * front ones ahead and the hind ones behind; the knees away from the middle. `edge(x)`: the painted top and bottom there.
 * Seen at a slant or from the side the body stands above its feet: `standingLegs`.
 */
export function firstLegs(parts: TrailDoc['parts'], count: WalkCount, paint: TrailBox, edge: (x: number) => readonly [number, number], camera: AssetViewpoint = 'top-down'): WalkLeg[] {
  const [upper, lower] = legLengths(parts)
  const reach = Math.max((upper + lower) * 0.75, Math.abs(upper - lower) + 1)
  const pairs = count / 2
  if (camera !== 'top-down') return standingLegs(pairs, reach, paint, edge, camera)
  return Array.from({ length: pairs }, (_, pair) => {
    const x = pairX(pair, pairs, paint.x, paint.x + paint.width - 1)
    const [top, bottom] = edge(x)
    const inset = Math.min(2, Math.floor((bottom - top) / 2))
    const ahead = pairs === 1 ? 0 : (0.5 - pair / (pairs - 1)) * 2
    const turn = ahead * 40 * Math.PI / 180
    return ([-1, 1] as const).map((side): WalkLeg => {
      const hip: TrailPoint = [x, side < 0 ? top + inset : bottom - inset]
      return { hip, foot: footInRange([hip[0] + Math.sin(turn) * reach, hip[1] + side * Math.cos(turn) * reach]), bend: kneeOut(pair, pairs, side < 0 ? 0 : 1) }
    })
  }).flat()
}

/**
 * Seen at a slant (quarter) the far leg hangs from the middle of the body and its foot is higher on screen than the near
 * one's; from the side both hang from its underside, a little apart, and every foot is on one line.
 */
function standingLegs(pairs: number, reach: number, paint: TrailBox, edge: (x: number) => readonly [number, number], camera: 'quarter' | 'side'): WalkLeg[] {
  const hips = Array.from({ length: pairs }, (_, pair) => {
    const x = pairX(pair, pairs, paint.x, paint.x + paint.width - 1)
    const [top, bottom] = edge(x)
    const near = Math.max(top, bottom - 2)
    return { ahead: pairs === 1 ? 0 : (0.5 - pair / (pairs - 1)) * 2, x, near, far: camera === 'side' ? near : Math.min(near, Math.floor((top + bottom) / 2)) }
  })
  const line = (of: 'near' | 'far', drop: number): number => Math.max(Math.min(...hips.map((hip) => hip[of])) + drop * reach, Math.max(...hips.map((hip) => hip[of])) + 1)
  const near = line('near', camera === 'side' ? 1 : 0.85)
  const far = camera === 'side' ? near : Math.min(near - 0.45 * reach, line('far', 1.05))
  return hips.flatMap((at, pair) => ([0, 1] as const).map((side): WalkLeg => ({
    hip: [at.x, side ? at.near : at.far], bend: kneeOut(pair, pairs, 1),
    foot: footInRange([at.x + (camera === 'side' ? at.ahead / 4 + (side ? -1 : 1) / 8 : at.ahead * 0.35) * reach, side ? near : far])
  })))
}

const footInRange = (point: readonly number[]): TrailPoint =>
  point.map((v) => Math.max(-WALK_FOOT_MAX, Math.min(WALK_FOOT_MAX, Math.round(v)))) as TrailPoint

/**
 * Another number of legs, spread over the way the pairs are now: the first and the last pair stay as they are, and the
 * knees of the pairs put between them open out.
 */
export function legsOf(legs: WalkLeg[], count: WalkCount, body: { width: number }): WalkLeg[] {
  const [had, pairs] = [legs.length / 2, count / 2]
  if (had === pairs || !had) return legs
  return Array.from({ length: count }, (_, i) => {
    const [pair, side] = [Math.floor(i / 2), i % 2]
    if (had === 1) {
      const { hip, foot, bend } = legs[side]
      const x = pairX(pair, pairs, 0, body.width - 1)
      return { hip: [x, hip[1]], foot: footInRange([foot[0] + x - hip[0], foot[1]]), bend: pair ? kneeOut(pair, pairs, side) : bend }
    }
    const at = pairs === 1 ? (had - 1) / 2 : pair / (pairs - 1) * (had - 1)
    const [from, to] = [legs[Math.floor(at) * 2 + side], legs[Math.ceil(at) * 2 + side]]
    const between = (a: TrailPoint, b: TrailPoint): TrailPoint => a.map((v, axis) => Math.round(v + (b[axis] - v) * (at % 1))) as TrailPoint
    return { hip: between(from.hip, to.hip), foot: between(from.foot, to.foot), bend: at % 1 && pairs > 1 ? kneeOut(pair, pairs, side) : from.bend }
  })
}

/**
 * Why a joint cannot be used, or null. The game turns the head along the way from its joint to its middle, and the tail
 * along its own length: a head joint at or right of the middle, or a tail joint on the left edge, gives neither a way.
 * A part of a leg only has to have a length.
 */
export function jointProblem(id: TrailPartId, { width, front, back }: Pick<TrailPart, 'width' | 'front' | 'back'>, kind: TrailKind = 'snake'): string | null {
  if (kind === 'walk') {
    return front && back && String(front) === String(back) ? `${WALK_PART_WORDS[id]}의 두 관절은 서로 다른 칸이어야 합니다` : null
  }
  if (id === 'head' && back && back[0] * 2 >= width) return '머리의 연결점은 그림 가운데보다 왼쪽에 있어야 합니다'
  if (id === 'tail' && front && front[0] < 1) return '꼬리의 연결점은 그림 왼쪽 끝에서 1px 이상 떨어져야 합니다'
  if (id !== 'body' || !front || !back) return null
  if (front[1] !== back[1]) return '몸통의 앞뒤 연결점은 같은 높이여야 합니다'
  const length = front[0] - back[0]
  return length < TRAIL_LENGTH.min || length > TRAIL_LENGTH.max ? `몸통의 앞뒤 연결점 사이는 ${TRAIL_LENGTH.min}~${TRAIL_LENGTH.max}px이어야 합니다` : null
}

interface Spot { x: number; y: number }
/**
 * `x`, `y`: where the joint nearest the head sits (the head: its middle). `stretch` scales the length only.
 * `depth`: the y the game sorts the pieces by; the head is always over its own body.
 */
export interface TrailPose extends Spot { angle: number; stretch: number; depth: number }
export interface TrailLay { head: TrailPose; bodies: TrailPose[]; tail: TrailPose }

/**
 * The pieces of a snake, by the game's rule (`snake_trail.gd`): `path(d)` is the point `d` source px back along the way
 * the head's middle has gone. Joint `i` is at `a + i × L`; a body piece spans two joints, so a bend shortens its
 * drawing and its joints still meet; the first one starts at the joint as the turned head draws it, and a joint left
 * farther than `L` from the one before it is pulled up to `L` (rule G), so no piece is ever drawn longer.
 * After a turn over 120° the game turns the head over the length of its neck. The preview's way has no such turn.
 */
export function layTrail({ head, body, tail }: SnakeTrail, count: number, path: (back: number) => Spot): TrailLay {
  const [a, step] = [head.width / 2 - head.back[0], body.front[0] - body.back[0]]
  const angleTo = (from: Spot, to: Spot): number => Math.atan2(to.y - from.y, to.x - from.x)
  const middle = path(0)
  const angle = angleTo(path(a), middle)
  const aside = head.back[1] - head.height / 2
  const joints = Array.from({ length: count + 1 }, (_, i) => path(a + i * step))
  const neck = { x: middle.x - a * Math.cos(angle) - aside * Math.sin(angle), y: middle.y - a * Math.sin(angle) + aside * Math.cos(angle) }
  joints[0] = neck
  for (let i = 1; i <= count; i++) {
    const [front, back] = [joints[i - 1], joints[i]]
    const far = Math.hypot(back.x - front.x, back.y - front.y)
    if (far > step) joints[i] = { x: front.x + (back.x - front.x) * step / far, y: front.y + (back.y - front.y) * step / far }
  }
  const last = joints[count]
  const tailAngle = angleTo(path(a + count * step + tail.front[0]), last)
  return {
    head: { ...middle, angle, stretch: 1, depth: Infinity },
    bodies: Array.from({ length: count }, (_, i) => {
      const [front, back] = [joints[i], joints[i + 1]]
      return { ...front, angle: angleTo(back, front), stretch: Math.hypot(front.x - back.x, front.y - back.y) / step, depth: (front.y + back.y) / 2 }
    }),
    tail: { ...last, angle: tailAngle, stretch: 1, depth: last.y - Math.sin(tailAngle) * tail.front[0] / 2 }
  }
}
