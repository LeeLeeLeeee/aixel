import type { MannequinFit } from './mannequin'
/**
 * M5 약속: 부위 리그 (plan 4-3, 4-5, 6-1, 6-4, 7). Plain data only: the window, the main process and the CLI use
 * the same shapes, so nothing here imports core or Node. Explained in docs/contracts/m5-rig.md.
 */
import type { CellPoint } from './stages'
import { characterViewpoint } from './mannequin'

// ── 단계 ────────────────────────────────────────────────────

/** The rig branch after 04 (plan 4-5). 05 starts from 04, 06 from 05. Only characters made to move by parts. */
export const RIG_STAGES = ['05-joints', '06-parts'] as const
export type RigStageId = (typeof RIG_STAGES)[number]

/** Directions branch. Starts from 06 when the character has parts, otherwise from 04. */
export const DIRECTIONS_STAGE = '07-directions'

export const RIG_STAGE_LABELS: Record<RigStageId | typeof DIRECTIONS_STAGE, string> = {
  '05-joints': '관절',
  '06-parts': '부위',
  '07-directions': '방향'
}

/**
 * M10f: the 08 부위 stage of one drawn direction of a character with a 모형 (design 7-4). Each has its own rig-part
 * layer cut from that direction's 07 picture, with joints from the model's projection in that direction.
 */
export const DIRECTION_PARTS_PREFIX = '08-parts-'
export const directionPartsStage = (direction: Direction): string => `${DIRECTION_PARTS_PREFIX}${direction}`
export function partsStageDirection(stageId: string): Direction | null {
  if (!stageId.startsWith(DIRECTION_PARTS_PREFIX)) return null
  const name = stageId.slice(DIRECTION_PARTS_PREFIX.length)
  return (DIRECTIONS as readonly string[]).includes(name) ? name as Direction : null
}
export const directionPartsLabel = (direction: Direction): string => `부위(${DIRECTION_WORDS[direction]})`

// ── 리그 자세 ───────────────────────────────────────────────

/**
 * The pose one cut is built from (리그 자세, game-workbench `rig2d.py` key). Every pose is whole: a bone it does not
 * name is at its setup angle. Degrees, + = counter-clockwise on screen. Ids are bone, IK chain and part ids.
 */
export interface RigPose {
  /** Bone angle relative to its parent. */
  rot: Record<string, number>
  /** Bone angle on screen (0 = as in the setup pose), e.g. to keep a foot flat. */
  world: Record<string, number>
  /** Bone move in cells (moving the root moves the whole body). */
  move: Record<string, CellPoint>
  /** IK end targets by chain name (손목, 발목이 닿을 칸). */
  ik: Record<string, CellPoint>
  /** Shape to show per part (null hides it). Parts not named show their base shape. */
  attach: Record<string, string | null>
  /** Draw order per part for this cut (higher is drawn later). Parts not named keep their rig order. */
  order: Record<string, number>
  /** Imported parts that keep their canvas position even when their parent is visible. */
  fixedParts?: string[]
}

/** What the plan check needs to know about one cut besides its pose (game-workbench plan `air`, `turn`, `hand`). */
export interface RigPlanCut {
  /** Planned non-base wheel drawings, by slot, including before the drawings are attached. */
  wheelPatterns?: Record<string, number>
  /** The body is off the ground in this cut (planted feet and ground are not checked). */
  air?: boolean
  /** The body turns in this cut (a limb may change sides of the torso). */
  turn?: boolean
  /** Held-item hand: a hand pose name and whether the hand is behind or in front of the body; null = no held item. */
  hand?: { pose: string; layer: 'back' | 'front' } | null
}

/**
 * A rig motion's plan (`MotionPlan.kind === 'rig'`): one pose per cut, in the same order as `MotionPlan.rows`
 * (rows carry the pose label and the cut time; the cut ids are the document's frames in that order). The whole
 * plan is checked before anything is drawn, also when only some cuts are rebuilt (닿음, 루프 경계).
 */
export interface RigMotionPlan {
  /** A partrig replay whose authored contact and loop constraints are unavailable. */
  reconstructed?: true
  poses: RigPose[]
  /** Same length as `poses`. */
  cuts: RigPlanCut[]
  /** The motion repeats: the last cut is checked against the first. */
  loop: boolean
  /** `none` for flying or swimming bodies (no ground check). */
  ground: 'floor' | 'none'
  /** Drawn parts exempt from the planted-point check. */
  slide?: string[]
  /** Drawn parts that can carry weight. Omitted by older plans. */
  support?: string[]
  /** Cells per cut the body goes forward in an in-place loop (a planted point then moves −travel a cut). */
  travel: number
  /** The cut where an IK chain's end strikes (타격), by cut id. */
  hit: { cutId: string; chain: string } | null
}

// ── 06 칸 옮기기 ────────────────────────────────────────────

/**
 * A person's choice of which part owns some cells of the setup picture (game-workbench `06-parts/edits.json`).
 * Kept in the 06 document (`RigPartLayer.moves`) so undo and the draft hash cover it; cutting again re-applies it.
 * `cells` are canvas cells; `box` is inclusive [x0, y0, x1, y1] and takes only the cells `from` owned.
 * `clearHidden`: hidden cells of other parts the move cleared (부스러기), cleared again after every recut.
 */
export type RigCellMove = (
  | { part: string; cells: [number, number][] }
  | { part: string; box: [number, number, number, number]; from: string }
) & { clearHidden?: { part: string; cells: [number, number][] }[] }

// ── 06 다른 모델의 부위 판단 ────────────────────────────────

/** One finding of the second model that knows only part names (`look`, plan 7 / CLAUDE.md 부위 리그 줄). */
export interface RigLookProblem {
  part: string
  /** `빠진 곳`, `남의 덩어리`, `잘린 면`, `굵기·모양`, `관절 겹침`, `채운 색`. */
  kind: string
  /** The pose it shows in (`fwd60`, `back45`, `bend60`, `up`, or `rest`). */
  pose: string
  severity: 'visible' | 'minor'
  /** Both separate asks named the same part and kind. */
  both: boolean
  note: string
}

/** A finding the person decided to pass (game-workbench `look-accepted.json`). */
/** A shape name the rig keeps in its ids (`<part>.<name>`): lowercase letters, digits and `_`, up to 32. */
export const SHAPE_NAME = /^[a-z0-9_]{1,32}$/

/**
 * M29: the name 「복제」 gives a copy: the shape's own id name (or its name) made to fit `SHAPE_NAME`, then `_copy`,
 * `_copy2`, … until `<part>.<name>` is free. Screen names like 「팔 모양」 keep only what fits, else `shape`.
 */
export function shapeCopyName(shape: { id: string; name: string }, partId: string, takenIds: readonly string[]): string {
  const own = shape.id.startsWith(`${partId}.`) ? shape.id.slice(partId.length + 1) : shape.id
  const fit = (text: string): string => text.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '')
  const stem = fit(own) || fit(shape.name) || 'shape'
  for (let n = 1; ; n++) {
    const tail = n === 1 ? '_copy' : `_copy${n}`
    const name = `${stem.slice(0, 32 - tail.length)}${tail}`
    if (!takenIds.includes(`${partId}.${name}`)) return name
  }
}

export interface RigLookAccepted {
  part: string
  kind: string
  reason: string
}

// ── 07 방향 ─────────────────────────────────────────────────

export const DIRECTIONS = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const
export type Direction = (typeof DIRECTIONS)[number]

/** Directions each set may use; the base is `e` or `s` for top-down and `se` for quarter (game layout rules). */
export const DIRECTION_SETS = {
  'top-down': { bases: ['e', 's'], allowed: ['e', 's', 'n', 'w'] },
  quarter: { bases: ['se'], allowed: ['se', 'ne', 'sw', 'nw'] }
} as const
export type DirectionSetName = keyof typeof DIRECTION_SETS

export const DIRECTION_SET_LABELS: Record<DirectionSetName, string> = {
  'top-down': '탑다운 4방향',
  quarter: '쿼터뷰 대각 4방향'
}

const CAMERA_CHARACTER: Record<DirectionSetName, string> = { 'top-down': '탑다운 캐릭터', quarter: '쿼터뷰 캐릭터' }

/**
 * Why a set does not go with the view the character is made in, or null. That view is the asset's own (W112), which may
 * differ from the game's; an older asset without one takes the game's. `camera` decides when it is there, also over a
 * `view` saved before; without `camera` only side or top is known, so a top view may take either set.
 */
export function directionCameraWhy(made: { view: 'side' | 'top'; camera?: 'side' | 'top-down' | 'quarter' }, set: DirectionSetName): string | null {
  const { camera, singleOnly } = characterViewpoint(made, { directionSet: set })
  if (singleOnly) return '옆모습 캐릭터는 방향 세트를 쓰지 않습니다'
  if (camera !== set) return `${CAMERA_CHARACTER[camera]}는 ${DIRECTION_SET_LABELS[camera]} 세트만 씁니다`
  return null
}

export function directionSetWhy(game: { view: 'side' | 'top'; camera?: 'side' | 'top-down' | 'quarter' }, partRig: boolean, set: DirectionSetName, mannequin = false): string | null {
  const problem = directionCameraWhy(game, set)
  if (problem) return problem
  // M10f (design 6-6): the 모형 gives each diagonal direction its joints, parts and order, so it lifts the block.
  if (set === 'quarter' && partRig && !mannequin) return '쿼터뷰의 부위 캐릭터는 모형 단계가 있어야 방향 세트를 붙일 수 있습니다'
  return null
}

/**
 * The directions of one character, kept in the 07 document (`PixelDocument.directions`) so cut copies, deletes and
 * undo keep it in step with the cuts. Each extra drawn direction is one cut; flipped directions are not drawn: the
 * game mirrors them (plan 6-5). Exported to `asset.json` `directions` as
 * `{ set, base, drawn: [base, ...keys of drawn], flip }`: the export adds the base.
 */
export interface DirectionTarget {
  height: number
  /** The edge below the last opaque row. */
  bottom: number
  cx: number
}

export interface DirectionPlacement {
  target: DirectionTarget
  /** The projected model used to draw the guide and to cut the resulting picture. */
  fit?: MannequinFit
}

export interface DirectionSet {
  set: keyof typeof DIRECTION_SETS
  base: Direction
  /** Extra drawn direction → cut id in the 07 document. The base is the 06 (or 04) picture and is not listed. */
  drawn: Partial<Record<Direction, string>>
  placements?: Partial<Record<Direction, DirectionPlacement>>
  /** Mirrored direction → the base or a drawn direction it mirrors (`{ w: 'e' }`). Never a drawn key itself. */
  flip: Partial<Record<Direction, Direction>>
}

/** The direction a left-right mirror shows (`n` and `s` mirror onto themselves). */
export const MIRRORED: Record<Direction, Direction> = { n: 'n', ne: 'nw', e: 'w', se: 'sw', s: 's', sw: 'se', w: 'e', nw: 'ne' }

/**
 * M10f: each direction of the set that is neither drawn nor the base, but whose mirror is, is flipped from it
 * (plan 6-5: the game mirrors it). A direction with no drawn mirror stays out: the game falls back on the base.
 */
export function withFlips(set: DirectionSet): DirectionSet {
  const flip: DirectionSet['flip'] = {}
  for (const name of DIRECTION_SETS[set.set].allowed) {
    if (name === set.base || set.drawn[name] !== undefined) continue
    const from = MIRRORED[name]
    if (from !== name && (from === set.base || set.drawn[from] !== undefined)) flip[name] = from
  }
  return { ...set, flip }
}

/**
 * The direction whose motion the game plays mirrored for a missing left or right motion (game-workbench `motionUse.ts`
 * `directionChoice`), or undefined when it falls back on another picture. `has`: that direction's motion is there; for
 * the base direction, the original motion.
 */
export function mirroredMotionFrom(set: Pick<DirectionSet, 'base' | 'drawn' | 'flip'>, direction: Direction, idle: boolean,
  has: (direction: Direction) => boolean): Direction | undefined {
  const from = MIRRORED[direction]
  if (from === direction || !has(from)) return undefined
  // A 대기 stands in the direction's own picture before it takes the other side.
  if (idle && set.drawn[direction] !== undefined) return undefined
  if (set.flip[direction] === from || direction === 'e' || direction === 'w') return from
  return from === set.base && (direction === 'sw' || direction === 'nw') ? from : undefined
}

/** Plain names of the directions, for the screen (선택한 방향, 방향 검사). */
export const DIRECTION_WORDS: Record<Direction, string> = {
  e: '오른쪽', s: '아래쪽(정면)', n: '위쪽(뒷면)', w: '왼쪽',
  ne: '오른쪽 위', se: '오른쪽 아래', sw: '왼쪽 아래', nw: '왼쪽 위'
}

/** 07 방향 검사 (python `directions.picture_checks`), checked once per direction as `<direction>-<id>`. */
const directionCheckLabels: Record<string, string> = {
  canvas: '캔버스', height: '키', ground: '발 줄', palette: '팔레트', alpha: '반투명 칸',
  outline2px: '두 칸 외곽선', outlineGaps: '외곽선 끊김', outlineMix: '외곽선 섞임', outlineClumps: '외곽선 뭉침'
}

/** `n-height` → `위쪽(뒷면) · 키`, and the detail's `n · ` prefix in the same words; null for other checks. */
export function directionCheckWords(id: string, text: string): { label: string; text: string } | null {
  const [, direction, kind] = /^([a-z]{1,2})-(\w+)$/.exec(id) ?? []
  if (!direction || !Object.hasOwn(DIRECTION_WORDS, direction) || !Object.hasOwn(directionCheckLabels, kind)) return null
  const word = DIRECTION_WORDS[direction as Direction]
  const label = directionCheckLabels[kind]
  return { label: `${word} · ${label}`, text: text.startsWith(`${direction} · `) ? `${word} · ${text.slice(direction.length + 3)}` : text }
}

/** One direction of a 07 document drawn for the screen: the base (06 or 04 picture), a drawn cut or a mirrored one. */
export type DirectionPicture = {
  direction: Direction
  /** data: URL of the PNG. */
  preview: string
  /** The document frame a drawn direction is (its checks name it), or null for the base and flipped pictures. */
  frameId?: string | null
} & ({ kind: 'base'; inputVersion?: number } | { kind: 'drawn' } | { kind: 'flip'; flipFrom: Direction })

// ── AI 도구 (MCP) ───────────────────────────────────────────

/**
 * Rig tools on the same MCP server as `pixel_*` (plan 6-4). Every edit tool takes `baseHash` (약속 2), the current
 * value as `before` (약속 1), applies all or nothing (약속 3), is undone by `pixel_undo` (약속 4) and returns before
 * and after pictures of the cuts it changed (약속 5). The run key's `stageId`, `cuts` and `parts` bound them (약속 8)
 * by what really changes: the tool applies the edit to a copy, finds every part and cut whose drawing differs
 * (a shape shared by other cuts, children moved with a parent, a ramp recolouring other parts), and refuses when
 * any is outside the key.
 */
export const RIG_TOOLS = [
  'rig_read', 'rig_where', 'rig_checks',
  'rig_set_joints', 'rig_set_skeleton', 'rig_shape_cells', 'rig_move_cells', 'rig_set_part', 'rig_set_placement', 'rig_pose',
  'pixel_set_ramp'
] as const
export type RigToolName = (typeof RIG_TOOLS)[number]

/** A point with the value it must have now (약속 1). */
export interface PointEdit {
  before: CellPoint
  after: CellPoint
}

export interface RigToolArgs {
  /** Parts, shapes, skeleton, the cut's placements and pose; a scaled picture and, per asked shape, a cell grid. */
  rig_read: { frameId?: string; shapeIds?: string[]; scale?: 1 | 2 | 4 | 8 }
  /** Which part, shape and shape cell drew a canvas cell in a cut (칸 하나를 누가 그렸는지). */
  rig_where: { frameId: string; x: number; y: number }
  /** The rig checks of the stage (06: recompose, crumbs, joints, whole, flex, look; motion: plan rules). */
  rig_checks: { frameId?: string }
  /** 05 only. Joint, IK end and tip cells by name, each with its current cell. */
  rig_set_joints: {
    baseHash: string
    pivots?: Record<string, PointEdit>
    ends?: Record<string, PointEdit>
    tips?: Record<string, PointEdit>
    reason: string
  }
  /**
   * Paints cells of one shape, in shape-image cells. On a setup shape in 06 only hidden cells may change (합친 그림은
   * 원래와 같음); in a motion it marks the shape `touched`. `before`/`after` are `#rrggbb` or null (transparent).
   */
  rig_shape_cells: {
    baseHash: string
    shapeId: string
    cells: { x: number; y: number; before: string | null; after: string | null }[]
    reason: string
  }
  /** 06 only. Gives canvas cells of the setup picture to another part; refused when the composite would change. */
  rig_move_cells: { baseHash: string; to: string; cells: (CellPoint & { from: string })[]; reason: string }
  /** Anchor, pivot or default order of one part. Order is the index in the back-to-front list. */
  rig_set_part: {
    baseHash: string
    partId: string
    anchor?: PointEdit
    pivot?: PointEdit
    order?: { before: number; after: number }
    reason: string
  }
  /** One part in one cut: which shape, where, how far front. null removes or adds the part in that cut. */
  rig_set_placement: {
    baseHash: string
    frameId: string
    partId: string
    before: { shapeId: string; x: number; y: number; z: number } | null
    after: { shapeId: string; x: number; y: number; z: number } | null
    reason: string
  }
  /**
   * Motion stages only. Sets the pose of some cuts and rebuilds those cuts: turned shapes come from the Python
   * build; a shape of the same part and angle already in the document is reused, and `touched` shapes are never
   * replaced. `before` is the cut's current pose (null when it has none).
   */
  rig_pose: { baseHash: string; cuts: { frameId: string; before: RigPose | null; after: RigPose }[]; reason: string }
  /** A ramp's steps, dark to light. A step whose colour changes recolours every cell of that colour. */
  pixel_set_ramp: { baseHash: string; name: string; before: string[] | null; after: string[] | null; reason: string }
}

/** 2판 2-2: the id of the 부위 check that stops confirming a rig with no torso or a whole limb missing (counts shown cells). */
export const BROKEN_PARTS_CHECK = 'brokenParts'
/** W75 「모형보다 넓은 부위」: a part whose hidden fill spreads far past its 3D model outline (막음, 까닭을 적으면 넘김). */
export const PART_REACH_CHECK = 'partReach'
/**
 * W75: the part cut rule a 자세 확인 parts draft was cut with (python/split_pkg/segment.py). Raise it when the cut
 * changes for the same inputs, so a draft cut by the older rule asks for 「관절과 부위 준비」 again.
 * 2: astray(). 3: restore_body_edges(). 4: limit hidden fill to silhouettes and shared joints.
 */
export const PART_CUT_RULE = 4

/** The workbench folds a mirrored side into its drawn original for a south-facing top-down base. */
export function directionPictureOrder(set: DirectionSetName, base: Direction, pictures: readonly DirectionPicture[]): Direction[] {
  const allowed: readonly Direction[] = DIRECTION_SETS[set].allowed
  const mirroredSide = set === 'top-down' && base === 's'
    ? pictures.find((picture) => picture.kind === 'flip' &&
      !pictures.some((other) => other.direction === picture.direction && other.kind !== 'flip'))?.direction
    : null
  const rest = allowed.filter((direction) => direction !== base && direction !== mirroredSide)
  if (mirroredSide && rest.includes('n')) return [base, 'n', ...rest.filter((direction) => direction !== 'n')]
  return [base, ...rest]
}
