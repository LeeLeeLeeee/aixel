import { EFFECT_MAX_CUTS, type EffectCutMarks } from '../../../shared/effectStage'
import { isBlobRef, type BlobRef } from '../../blobs'
import { asArray, asBool, asInt, asRecord, asString } from '../../../shared/json'
import { isHexColor } from '../../png'
import type { KindFinish } from '../../../shared/kinds'
import { parseFinish } from '../../kinds/finishChanges'
import { parseLayered } from '../../../shared/layered/validate'
import type { LayeredDoc } from '../../../shared/layered/types'
import { DIRECTIONS, DIRECTION_SETS, type DirectionPlacement, type DirectionSet, type RigCellMove, type RigPose } from '../../../shared/rig'
import type { MannequinFit } from '../../../shared/mannequin'
import { isLayerLimbPart, type LayerLimb } from '../../../shared/characterLayers'
import { parsePartGuides, type PartGuides } from '../../../shared/partGuides'
import { parseMannequinFit } from './mannequin'

export type { DirectionSet, RigCellMove, RigPose }

export const PIXEL_SCHEMA_VERSION = 3
/**
 * M10a: a document holding a 3D model (`RigPartLayer.mannequin`) is saved as schema 4, so an older app refuses it
 * instead of dropping the model on save. M10c: so is a skeleton with `RigBone.side` (filled from the model). Every
 * other document stays schema 3 and keeps its hash.
 */
export const PIXEL_MANNEQUIN_SCHEMA_VERSION = 4
/**
 * M11b (design v4 8): a document whose 모형 is on a plan other than the built-in 사람형 and 네발 (물고기, 탈것, a user
 * plan). An older app refuses it before it can meet a plan id it does not know.
 */
export const PIXEL_BODY_PLAN_SCHEMA_VERSION = 5
/** Layer slots retained when a reference is moved must not be discarded by an older app. */
export const PIXEL_LAYER_ORDER_SCHEMA_VERSION = 6
/** Older apps must not open a cut's reference as a reference for the whole document. */
const PIXEL_REFERENCE_FRAME_SCHEMA_VERSION = 7
export const PIXEL_GUIDES_SCHEMA_VERSION = 8
const PIXEL_DIRECTION_PLACEMENT_SCHEMA_VERSION = 9
/** An older app would drop the lock on save and edit the layer. */
export const PIXEL_LAYER_LOCK_SCHEMA_VERSION = 10
/** An older app would drop the groups on save. */
export const PIXEL_LAYER_GROUP_SCHEMA_VERSION = 11
/** An older app would drop which layer a piece came from. */
export const PIXEL_LAYER_PIECE_SCHEMA_VERSION = 12
/** An older app would drop which limb a layer is. */
export const PIXEL_LAYER_LIMB_SCHEMA_VERSION = 13
const FORMAT4_PLANS: readonly string[] = ['humanoid', 'quadruped']

export interface Point {
  x: number
  y: number
}

export interface CelOverdraw {
  layerId: string
  cells: Point[]
}

/** One frame's picture in a `pixel` or `fx` layer. `z` orders cels inside a frame (front/back). */
export interface Cel {
  image: BlobRef
  /** Intentional pattern cells, relative to the image. */
  dither?: Point[]
  /** Image-local cells this cel draws again just above the named layer. */
  overdraw?: CelOverdraw[]
  x: number
  y: number
  z: number
}

interface LayerBase {
  id: string
  name: string
  visible: boolean
  /** Difference between the physical layer index and its compositing slot. */
  orderOffset?: number
  /** A drawn layer nobody's edit may change: neither a person's nor an AI run's. */
  locked?: true
  /** The group a drawn layer is in. Layers of one group are next to each other in the list. */
  groupId?: string
  /** A layer split or copied from another: the id of the layer it first came from. Checks measure them as one part. */
  partOf?: string
  /** W233: the limb a layer of 05 레이어 draws. */
  limb?: LayerLimb
}

/** Drawn layers handled as one. Shown and locked are its layers' own, so every use of the picture reads them there. */
export interface LayerGroup {
  id: string
  name: string
}

/** Frame-by-frame cel pictures. Still pictures and frame animation use this. */
export interface PixelLayer extends LayerBase {
  kind: 'pixel'
  cels: Record<string, Cel>
}

/** Effects such as a swing trail (`fx.<이름>`). Left out of body checks and the base picture. */
export interface FxLayer extends LayerBase {
  kind: 'fx'
  cels: Record<string, Cel>
}

/** A picture laid underneath for reference. Never edited. */
export interface ReferenceLayer extends LayerBase {
  kind: 'reference'
  /** A reference explicitly added by the person; stage-provided references have no source. */
  source?: 'user'
  /** An omitted ID makes the reference available in every cut. A deleted cut's ID can be restored by undo. */
  frameId?: string
  image: BlobRef
  x: number
  y: number
}

/**
 * One part (06 부위). The `parts` array is the default back-to-front draw order (game-workbench `slots` order);
 * a placement's `z` moves a part in one frame only. Points are canvas cells in the setup pose (기준 자세).
 */
export interface RigPart {
  id: string
  /** Korean name shown in the editor (`먼 쪽 아래팔`). The id keeps the skeleton name (`arm_far_lo`). */
  name: string
  parent: string | null
  /** Where this part hangs on its parent, in the setup pose. The root part: where the whole rig stands. */
  anchor: Point
  /** The cell this part turns around, in the setup pose. Usually the same as `anchor`; moving one of them and
   * posing again is the 7절 check (부위 하나의 앵커를 고쳐 다시 움직여 보기). */
  pivot: Point
  /** M5 (schema 3). The skeleton bone this part turns with (game-workbench `slots[].bone`). */
  joint?: string
  /** M5. Every bone cut into this part (`slots[].bones`: 목은 머리에, 골반과 어깨는 몸통에). */
  bones?: string[]
  /** M5. `body` parts are checked as body; `equip` (무기, 방패) and `fx` are not filled behind (partrig `kind`). */
  role?: 'body' | 'equip' | 'fx'
  /** M5. The shape this part shows in the setup pose (partrig `base_variant`). */
  baseShape?: string
  /** M5. Limb width measured when first cut (rig.json `thickness`), so filling again does not grow the part. */
  thickness?: number
  /** M5. Ramp names this part may use (partrig colors `parts`). */
  ramps?: string[]
}

/** How a shape's hidden cells (부위 밑에 가려진 곳) were completed (plan 7절, CLAUDE.md 부위 리그 줄). */
export interface HiddenFill {
  /** `open`: not completed yet. `rule`: filled by the rule fill (`fill-hidden`). `drawn`: a picture AI drew it
   * and only hidden cells were taken (`take-drawn`). `hand`: a person or an AI tool painted hidden cells. */
  state: 'open' | 'rule' | 'drawn' | 'hand'
  /** Hidden cells of this shape in the setup pose (cells covered by parts in front). */
  hiddenCells: number
  /** Hidden cells still empty (덜 채운 칸, `whole` check). */
  emptyCells: number
}

/** One picture of a part (partrig variant, 부위 모양). The setup shape and each turned shape are shapes. */
export interface RigShape {
  dither?: Point[]
  id: string
  partId: string
  name: string
  image: BlobRef
  /** M5. Shape-image cell that sits on the part's anchor (partrig `ref`). */
  pivot?: Point
  /** M5. Shape-image cells where child parts hang, by child part id (partrig `anchors`). */
  anchors?: Record<string, Point>
  /** M5. Degrees the shape was turned from the setup shape (+ = counter-clockwise), null for the setup shape and
   * hand-made shapes. A rebuild reuses a shape of the same part and angle instead of turning it again. */
  angle?: number | null
  /** M5. Changed by hand (or an AI tool) after it was built: a rebuild never replaces it. */
  touched?: boolean
  /**
   * W70b: how far the picture moved inside this shape when the shape grew on its top or left (외곽선 그리기, 칸
   * 옮기기), summed. Every cut's place moved back by as much then; a cut put back from before moves by the difference.
   * Moving a point (pivot, anchors) never changes it.
   */
  grown?: Point
  /** M5. Hidden-cell completion. Only on setup shapes of body parts. */
  hidden?: HiddenFill
  /**
   * M10e. A foreshortened shape (줄어든 모양, design 5-5): the part as it looks shortened to `step` % on `face`,
   * drawn in the rest pose's direction. The build turns it with the bone like the base shape.
   */
  short?: ShortShapeOf
}

/** M10e. Which group of a model motion a foreshortened shape was drawn for. */
export interface ShortShapeOf {
  bone: string
  /** 25, 50, 75 or 100: the share of the part's full length it shows. */
  step: number
  face: 'front' | 'back' | 'side'
}

/**
 * Where a part's shape sits in one frame, its front/back order and colour swaps. Inside the rig layer parts are
 * drawn by (index in `parts` + z, z), smaller first, the same key partrig uses for layer number and cel z, so
 * moving a part in `parts` reorders every cut and `z` stays the per-cut change.
 */
export interface RigPlacement {
  partId: string
  shapeId: string
  /** Top-left of the shape on the canvas. Always stored, so drawing never needs the parent. */
  x: number
  y: number
  z: number
  swap: Record<string, string>
  /** M5. Set when the place follows the parent: x, y = parent's x, y + parent shape's anchors[part] − this shape's
   * pivot + offset (partrig `anchor`/`offset`). Anchor and pivot edits recompute x, y of these placements. */
  offset?: Point
}

/** A bone of the skeleton (05 관절). Ids keep the skeleton names (`arm_far_lo`, `hl_near_shin`). */
export interface RigBone {
  id: string
  parent: string | null
  /** The joint cell in the setup pose (어깨, 팔꿈치, 무릎…). */
  pivot: Point
  /** Half width of the limb this bone draws, from the skeleton template. */
  radius: number
  /** The part this bone is cut into. */
  partId: string
  /** M10c. Which side of the body the bone is on as seen from the camera: filled from the 3D model's projection for
   * model part ids (`arm_l_up`). Python reads it before guessing from `_far`/`_near` in the name (schema 4). */
  side?: 'near' | 'far' | 'centre'
}

/** Two bones that reach for one end (손목, 발목). `bend` 1 puts the middle joint on the + angle side. */
export interface RigIkChain {
  bones: [string, string]
  end: Point
  bend: 1 | -1
}

/**
 * One slot of the skeleton (05): the parts 06 will cut, back to front (game-workbench `slots`). Bones and slots are
 * not one to one: a slot holds every bone cut into it, and joining two slots keeps the joints and merges the slots.
 * In 06 each slot becomes the part with the same id (`RigPart.id`, `joint`, `bones`, `role`).
 */
export interface RigSlot {
  id: string
  /** The bone the slot turns with. */
  bone: string
  bones: string[]
  /** False when the slot starts hidden (rig.json `part: null`). */
  shown: boolean
  fx?: boolean
}

/** 05 관절: the skeleton fitted to the picture (game-workbench `05-joints/fit.json` applied to `skeleton.json`). */
export interface RigSkeleton {
  body: 'biped' | 'quadruped' | 'custom' | null
  groundY: number
  /** Character height in cells (키). */
  height: number
  /** Parents first. */
  bones: RigBone[]
  ik: Record<string, RigIkChain>
  /** End cells of bones with no child and no IK end (무기 끝, 발끝, 정수리), by bone id. */
  tips: Record<string, Point>
  /** The template's rest pose (기본 자세 변환 점검); not a motion. */
  rest: { pivots: Record<string, Point>; ends: Record<string, Point> } | null
  /** Back to front. Edited in 05 together with the bones (joints added, removed, slots joined); 06 cuts by it. */
  slots?: RigSlot[]
}

export interface RigCutCleanup {
  /** Fingerprint of the original body placement, palette swaps, and shape images for this cut. */
  source: string
  cells: { x: number; y: number; before: string | null; after: string | null }[]
}

/** Part tree, anchors and pivots, shape list, and per-frame placements (plan 4-3). */
export interface RigPartLayer extends LayerBase {
  kind: 'rig-part'
  parts: RigPart[]
  shapes: RigShape[]
  /** What is drawn: placements per cut. Rendering only pastes shapes; turning happens when shapes are built. */
  frames: Record<string, RigPlacement[]>
  cutCleanup?: Record<string, RigCutCleanup>
  /** Automatic setup of an 08 draft, carried through hands-on edits and rechecks. */
  directionSetup?: { review: string[]; shifts: Record<string, Point>; seamCells: number }
  /** M5. 05 관절. Missing on rigs that came without a skeleton (partrig data). */
  skeleton?: RigSkeleton
  /** M5. The pose each cut was built from, by cut id. A cut without one was placed by hand. Copying a cut copies
   * its pose, deleting a cut deletes it. */
  poses?: Record<string, RigPose>
  /** M5. 06 only: the person's cell moves, re-applied after every recut (game-workbench `edits.json`). */
  moves?: RigCellMove[]
  /** M5. Posed cuts whose part anchor, pivot or order changed since they were built: 「자세를 다시 지어야 함」.
   * Rebuilding a cut takes it off. */
  needsRebuild?: string[]
  /** M10a. 모형 stage only: the 3D model fitted to the 04 picture (schema 4). */
  mannequin?: MannequinFit
  /** Part guides drawn on the setup pose of the parts draft (schema 8). */
  guides?: PartGuides
}

export type Layer = PixelLayer | FxLayer | ReferenceLayer | RigPartLayer
export type LayerKind = Layer['kind']

/** Old motion drafts used this fixed FX id; user FX ids are generated independently of their names. */
export function isLegacyGroundShadow(layer: Layer): boolean {
  return layer.kind === 'fx' && layer.id === 'fx.그림자'
}

/** Older user-added references used a bare UUID before `source` was recorded. */
export function isUserReference(layer: Layer): boolean {
  return layer.kind === 'reference' && (layer.source === 'user' || (layer.source === undefined && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(layer.id)))
}
export interface Frame {
  id: string
  durationMs: number
}

export const TAG_DIRECTIONS = ['forward', 'reverse', 'ping-pong', 'ping-pong-reverse'] as const

export interface FrameTag {
  name: string
  /** Inclusive frame IDs. */
  from: string
  to: string
  direction: (typeof TAG_DIRECTIONS)[number]
  repeat: number
}

export interface PixelDocument {
  /** Playback of all cuts for an item placed in a room. */
  itemAnimationLoop?: boolean
  effectCuts?: Record<string, EffectCutMarks & { pictureOnly?: true }>
  effectCutCount?: number
  schemaVersion: typeof PIXEL_SCHEMA_VERSION | typeof PIXEL_MANNEQUIN_SCHEMA_VERSION | typeof PIXEL_BODY_PLAN_SCHEMA_VERSION | typeof PIXEL_LAYER_ORDER_SCHEMA_VERSION | typeof PIXEL_REFERENCE_FRAME_SCHEMA_VERSION | typeof PIXEL_GUIDES_SCHEMA_VERSION | typeof PIXEL_DIRECTION_PLACEMENT_SCHEMA_VERSION | typeof PIXEL_LAYER_LOCK_SCHEMA_VERSION | typeof PIXEL_LAYER_GROUP_SCHEMA_VERSION | typeof PIXEL_LAYER_PIECE_SCHEMA_VERSION | typeof PIXEL_LAYER_LIMB_SCHEMA_VERSION
  width: number
  height: number
  /** `#rrggbb`; pixels outside the palette are refused by edits. */
  palette: string[]
  frames: Frame[]
  tags: FrameTag[]
  /** Bottom first. */
  layers: Layer[]
  groups?: LayerGroup[]
  /**
   * M6a: the finishing values of an item, prop or effect (docs/contracts/m6a-kinds.md 1-3). Missing or null: none yet.
   * Changed only by value edits on `['finish']` (`src/core/kinds/finishChanges.ts`), so confirm, the document hash
   * and undo treat it like cells. Read by `parseFinish`; kept as the saved value.
   */
  finish?: KindFinish | null
  /** The 02 tileset run aligned the island's contacts before touch-up. */
  tileContactsPrepared?: true
  /**
   * W95: 02 of a box wall composed this picture in its material's own colours; `palette` is the one 03 maps it to.
   * Its cells are not held to the palette yet. Only on that 02 picture: 03's result does not carry it.
   */
  paletteLater?: true
  /** The material PNG and scale fixed by box-wall synthesis. Quarter walls carry the 03 atlas for seam checks. */
  boxWallTexture?: { material: BlobRef; scale: number; reference?: BlobRef }
  /** Pinned mortar cells in canvas coordinates (row-major indices), by frame id. */
  tileMortar?: Record<string, number[]>
  materialCrop?: { x: number; y: number }
  /**
   * M37: the layer document of a layered prop's 04-layers and 05-prop (docs/contracts/m37-layers.md 1-1). Changed only
   * by value edits on `['layered']`, as `finish` is. Missing or null elsewhere.
   */
  layered?: LayeredDoc | null
  /** M5 (schema 3). Colour ramps (램프: 한 재질의 밝기 단계), dark to light. Every colour is in `palette`. */
  ramps?: Ramp[]
  /** Explicit part assignments for model-based drawing. The confirmed picture keeps its placements. */
  motionLimbSwaps?: Record<string, string>
  /** M5. 07 only: which cut is which direction, and the mirrored ones. */
  directions?: DirectionSet
}

/** One material's light steps (partrig `colors.json` `ramps`). Editing a step's colour recolours the document. */
export interface Ramp {
  name: string
  colors: string[]
}

export class PixelDocumentError extends Error {}

export function parsePixelDocument(value: unknown): PixelDocument {
  try {
    return readPixelDocument(value)
  } catch (error) {
    if (!(error instanceof Error)) throw error
    throw new PixelDocumentError(error.message, { cause: error })
  }
}

function readPixelDocument(value: unknown): PixelDocument {
  const raw = asRecord(value, '픽셀 문서')
  const legacy = raw.schemaVersion === 1
  // Schema 2 is schema 3 without the optional rig fields (M5); it is read as it is and saved as 3.
  if (!legacy && raw.schemaVersion !== 2 && raw.schemaVersion !== PIXEL_SCHEMA_VERSION && raw.schemaVersion !== PIXEL_MANNEQUIN_SCHEMA_VERSION && raw.schemaVersion !== PIXEL_BODY_PLAN_SCHEMA_VERSION && raw.schemaVersion !== PIXEL_LAYER_ORDER_SCHEMA_VERSION && raw.schemaVersion !== PIXEL_REFERENCE_FRAME_SCHEMA_VERSION && raw.schemaVersion !== PIXEL_GUIDES_SCHEMA_VERSION && raw.schemaVersion !== PIXEL_DIRECTION_PLACEMENT_SCHEMA_VERSION && raw.schemaVersion !== PIXEL_LAYER_LOCK_SCHEMA_VERSION && raw.schemaVersion !== PIXEL_LAYER_GROUP_SCHEMA_VERSION && raw.schemaVersion !== PIXEL_LAYER_PIECE_SCHEMA_VERSION && raw.schemaVersion !== PIXEL_LAYER_LIMB_SCHEMA_VERSION) throw new Error(`픽셀 문서: 모르는 형식 판 ${String(raw.schemaVersion)}`)
  const frames = asArray(raw.frames, 'frames').map((f, i) => {
    const frame = asRecord(f, `frames[${i}]`)
    return { id: asString(frame.id, `frames[${i}].id`), durationMs: asInt(frame.durationMs, `frames[${i}].durationMs`, 1) }
  })
  if (frames.length === 0) throw new Error('픽셀 문서: 프레임이 하나도 없습니다')
  const frameIds = new Set(frames.map((f) => f.id))
  if (frameIds.size !== frames.length) throw new Error('픽셀 문서: 프레임 id가 겹칩니다')
  const palette = asArray(raw.palette, 'palette').map((c, i) => {
    if (!isHexColor(c)) throw new Error(`palette[${i}]: #rrggbb(소문자) 꼴이 아닙니다`)
    return c
  })
  const layers = asArray(raw.layers, 'layers').map((l, i) => parseLayer(l, `layers[${i}]`, frameIds))
  if (new Set(layers.map((l) => l.id)).size !== layers.length) throw new Error('픽셀 문서: 레이어 id가 겹칩니다')
  const doc: PixelDocument = {
    schemaVersion: layers.some((l) => l.kind === 'rig-part' && l.guides) ? PIXEL_GUIDES_SCHEMA_VERSION
      : layers.some((l) => l.kind === 'reference' && l.frameId !== undefined) ? PIXEL_REFERENCE_FRAME_SCHEMA_VERSION
      : layers.some((l) => l.orderOffset) ? PIXEL_LAYER_ORDER_SCHEMA_VERSION
      : layers.some((l) => l.kind === 'rig-part' && l.mannequin && !FORMAT4_PLANS.includes(l.mannequin.template)) ? PIXEL_BODY_PLAN_SCHEMA_VERSION
      : layers.some((l) => l.kind === 'rig-part' && (l.mannequin || l.skeleton?.bones.some((b) => b.side))) ? PIXEL_MANNEQUIN_SCHEMA_VERSION : PIXEL_SCHEMA_VERSION,
    width: asInt(raw.width, 'width', 1),
    height: asInt(raw.height, 'height', 1),
    palette,
    frames,
    tags: legacy ? [] : parseTags(raw.tags, frames),
    layers
  }
  for (const layer of layers) {
    if (layer.kind !== 'rig-part' || !layer.guides) continue
    if (layer.guides.width !== doc.width || layer.guides.height !== doc.height) throw new Error('울타리와 그림의 크기가 다릅니다')
  }
  if (raw.motionLimbSwaps != null) {
    const swaps = Object.fromEntries(Object.entries(asRecord(raw.motionLimbSwaps, 'motionLimbSwaps'))
      .map(([id, other]) => [id, asString(other, 'motionLimbSwaps')]))
    if (Object.entries(swaps).some(([id, other]) => id === other || swaps[other] !== id)) throw new PixelDocumentError('앞뒤 부위가 짝을 이루지 않습니다')
    if (Object.keys(swaps).length) doc.motionLimbSwaps = swaps
  }
  if (raw.ramps !== undefined && raw.ramps !== null) doc.ramps = parseRamps(raw.ramps, new Set(palette))
  if (raw.directions !== undefined && raw.directions !== null) {
    doc.directions = parseDirections(raw.directions, frameIds, doc.width, doc.height)
    if (doc.directions.placements) doc.schemaVersion = PIXEL_DIRECTION_PLACEMENT_SCHEMA_VERSION
  }
  if (layers.some((l) => l.locked)) doc.schemaVersion = PIXEL_LAYER_LOCK_SCHEMA_VERSION
  const groups = raw.groups == null ? [] : parseGroups(raw.groups)
  checkGroups(layers, groups)
  if (groups.length > 0) {
    doc.groups = groups
    doc.schemaVersion = PIXEL_LAYER_GROUP_SCHEMA_VERSION
  }
  if (layers.some((l) => l.partOf !== undefined)) doc.schemaVersion = PIXEL_LAYER_PIECE_SCHEMA_VERSION
  if (layers.some((l) => l.limb)) doc.schemaVersion = PIXEL_LAYER_LIMB_SCHEMA_VERSION
  if (raw.finish !== undefined && raw.finish !== null) doc.finish = parseFinish(raw.finish, frameIds)
  if (raw.itemAnimationLoop !== undefined) {
    if (typeof raw.itemAnimationLoop !== 'boolean') throw new Error('배치 애니메이션의 반복 설정을 확인해 주세요.')
    doc.itemAnimationLoop = raw.itemAnimationLoop
  }
  if (raw.effectCutCount != null) {
    doc.effectCutCount = asInt(raw.effectCutCount, 'effectCutCount', 1)
    if (doc.effectCutCount > EFFECT_MAX_CUTS) throw new Error('그림 이펙트의 컷 수가 범위를 벗어났습니다.')
  }
  if (raw.effectCuts != null) {
    doc.effectCuts = Object.fromEntries(Object.entries(asRecord(raw.effectCuts, 'effectCuts')).map(([id, value]) => {
      const mark = asRecord(value, 'effectCuts')
      if (typeof mark.key !== 'boolean' || typeof mark.locked !== 'boolean') throw new Error('컷의 키컷·잠금 표시를 읽을 수 없습니다.')
      return [id, { key: mark.key, locked: mark.locked, ...(mark.pictureOnly === true && { pictureOnly: true as const }) }]
    }))
  }
  if (raw.tileContactsPrepared === true) doc.tileContactsPrepared = true
  if (raw.paletteLater === true) doc.paletteLater = true
  if (raw.boxWallTexture != null) {
    const { material, scale, reference } = asRecord(raw.boxWallTexture, 'boxWallTexture')
    if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) {
      throw new Error('벽 재질 배율을 읽을 수 없습니다.')
    }
    doc.boxWallTexture = {
      material: blob(material, 'boxWallTexture.material'), scale,
      ...(reference != null && { reference: blob(reference, 'boxWallTexture.reference') })
    }
  }
  if (raw.materialCrop != null) {
    const crop = asRecord(raw.materialCrop, 'materialCrop')
    doc.materialCrop = { x: asInt(crop.x, 'materialCrop.x', 0), y: asInt(crop.y, 'materialCrop.y', 0) }
  }
  if (raw.tileMortar != null) {
    doc.tileMortar = Object.fromEntries(Object.entries(asRecord(raw.tileMortar, 'tileMortar'))
      .filter(([id]) => frameIds.has(id))
      .map(([id, cells]) => [id, asArray(cells, `tileMortar.${id}`).map((cell) => {
        const index = asInt(cell, `tileMortar.${id}`, 0)
        if (index >= doc.width * doc.height) throw new Error('줄눈 칸이 캔버스 밖에 있습니다.')
        return index
      })]))
  }
  if (raw.layered !== undefined && raw.layered !== null) doc.layered = parseLayered(raw.layered)
  return doc
}

function parseGroups(value: unknown): LayerGroup[] {
  const groups = asArray(value, 'groups').map((entry, i) => {
    const group = asRecord(entry, `groups[${i}]`)
    return { id: asString(group.id, `groups[${i}].id`), name: asString(group.name, `groups[${i}].name`) }
  })
  if (new Set(groups.map(({ id }) => id)).size !== groups.length) throw new Error('픽셀 문서: 묶음 id가 겹칩니다')
  return groups
}

function checkGroups(layers: Layer[], groups: LayerGroup[]): void {
  const known = new Set(groups.map(({ id }) => id))
  const closed = new Set<string>()
  layers.forEach((layer, i) => {
    const { groupId } = layer
    const before = layers[i - 1]?.groupId
    if (before !== undefined && before !== groupId) closed.add(before)
    if (groupId === undefined) return
    if ((layer.kind !== 'pixel' && layer.kind !== 'fx') || isLegacyGroundShadow(layer)) throw new Error(`픽셀 문서: 묶을 수 없는 레이어 ${layer.name}`)
    if (!known.has(groupId)) throw new Error(`픽셀 문서: ${layer.name} 레이어의 묶음이 없습니다`)
    if (closed.has(groupId)) throw new Error(`픽셀 문서: 묶음의 레이어가 떨어져 있습니다: ${layer.name}`)
  })
}

function direction(value: unknown, what: string): (typeof DIRECTIONS)[number] {
  const found = DIRECTIONS.find((d) => d === value)
  if (!found) throw new Error(`${what}: 모르는 방향 ${String(value)}`)
  return found
}

function parseDirections(value: unknown, frameIds: Set<string>, width: number, height: number): DirectionSet {
  const raw = asRecord(value, 'directions')
  const set = raw.set === 'top-down' || raw.set === 'quarter' ? raw.set : null
  if (!set) throw new Error(`directions.set: 모르는 방향 묶음 ${String(raw.set)}`)
  const rule: { bases: readonly string[]; allowed: readonly string[] } = DIRECTION_SETS[set]
  const base = direction(raw.base, 'directions.base')
  if (!rule.bases.includes(base)) throw new Error(`directions.base: ${set}의 기준 방향은 ${rule.bases.join(', ')}입니다`)
  const drawn: DirectionSet['drawn'] = {}
  for (const [key, cut] of Object.entries(asRecord(raw.drawn, 'directions.drawn'))) {
    // An undone direction leaves null at its key.
    if (cut === null) continue
    const d = direction(key, 'directions.drawn')
    if (d === base || !rule.allowed.includes(d)) throw new Error(`directions.drawn: ${set}에 따로 그릴 수 없는 방향 ${d}`)
    const cutId = asString(cut, `directions.drawn.${d}`)
    if (!frameIds.has(cutId)) throw new Error(`directions.drawn.${d}: 없는 컷 ${cutId}`)
    drawn[d] = cutId
  }
  const flip: DirectionSet['flip'] = {}
  for (const [key, target] of Object.entries(asRecord(raw.flip, 'directions.flip'))) {
    if (target === null) continue
    const d = direction(key, 'directions.flip')
    const to = direction(target, `directions.flip.${d}`)
    if (!rule.allowed.includes(d) || d === base || drawn[d] !== undefined) throw new Error(`directions.flip: ${d}는 뒤집어 얻는 방향이 될 수 없습니다`)
    if (to !== base && drawn[to] === undefined) throw new Error(`directions.flip.${d}: 그리지 않은 방향 ${to}를 뒤집을 수 없습니다`)
    flip[d] = to
  }
  const placements: NonNullable<DirectionSet['placements']> = {}
  for (const [name, value] of Object.entries(asRecord(raw.placements ?? {}, 'directions.placements'))) {
    const d = direction(name, 'directions.placements')
    if (value != null && drawn[d] !== undefined) {
      placements[d] = parseDirectionPlacement(value, width, height, `directions.placements.${d}`)
    }
  }
  return { set, base, drawn, flip, ...(Object.keys(placements).length > 0 && { placements }) }
}

export function parseDirectionPlacement(value: unknown, width: number, height: number, what: string): DirectionPlacement {
  const raw = asRecord(value, what)
  const target = asRecord(raw.target, `${what}.target`)
  const bottom = asInt(target.bottom, `${what}.target.bottom`, 2)
  const rows = asInt(target.height, `${what}.target.height`, 1)
  const cx = target.cx
  if (bottom >= height || rows >= bottom || typeof cx !== 'number' || !Number.isFinite(cx) || cx < 1 || cx > width - 1) {
    throw new Error(`${what}: 방향 배치가 그림 둘레 여백을 벗어났습니다`)
  }
  return {
    target: { height: rows, bottom, cx },
    ...(raw.fit !== undefined && { fit: parseMannequinFit(raw.fit, `${what}.fit`, true) })
  }
}

/** True when the document uses a field schema 2 did not have (so it cannot have been saved as schema 2). */
export function hasSchema3Fields(doc: PixelDocument): boolean {
  if (doc.ramps !== undefined || doc.directions !== undefined || doc.groups !== undefined) return true
  return doc.layers.some((layer) => {
    if (layer.orderOffset !== undefined || layer.locked) return true
    if (layer.kind === 'reference') return layer.frameId !== undefined
    if (layer.kind !== 'rig-part') return false
    if (layer.skeleton !== undefined || layer.poses !== undefined || layer.moves !== undefined || layer.needsRebuild !== undefined || layer.mannequin !== undefined || layer.directionSetup !== undefined || layer.guides !== undefined) return true
    if (Object.values(layer.frames).some((list) => list.some((p) => p.offset !== undefined))) return true
    const partKeys = layer.parts.some((p) => Object.keys(p).some((k) => !['id', 'name', 'parent', 'anchor', 'pivot'].includes(k)))
    const shapeKeys = layer.shapes.some((s) => Object.keys(s).some((k) => !['id', 'partId', 'name', 'image'].includes(k)))
    return partKeys || shapeKeys
  })
}

function parseRamps(value: unknown, palette: Set<string>): Ramp[] {
  const ramps = asArray(value, 'ramps').map((r, i) => {
    const ramp = asRecord(r, `ramps[${i}]`)
    const name = asString(ramp.name, `ramps[${i}].name`)
    const colors = asArray(ramp.colors, `ramps[${i}].colors`).map((c, j) => {
      if (!isHexColor(c)) throw new Error(`ramps[${i}].colors[${j}]: #rrggbb(소문자) 꼴이 아닙니다`)
      if (!palette.has(c)) throw new Error(`램프 ${name}의 색 ${c}가 팔레트에 없습니다`)
      return c
    })
    return { name, colors }
  })
  if (new Set(ramps.map((r) => r.name)).size !== ramps.length) throw new Error('픽셀 문서: 램프 이름이 겹칩니다')
  return ramps
}

function parseTags(value: unknown, frames: Frame[]): FrameTag[] {
  const positions = new Map(frames.map((frame, index) => [frame.id, index]))
  return asArray(value, 'tags').map((entry, i) => {
    const at = `tags[${i}]`
    const tag = asRecord(entry, at)
    const name = asString(tag.name, `${at}.name`)
    const from = asString(tag.from, `${at}.from`)
    const to = asString(tag.to, `${at}.to`)
    const start = positions.get(from)
    const end = positions.get(to)
    if (start === undefined || end === undefined || start > end) throw new Error(`${at}: 프레임 범위가 올바르지 않습니다`)
    const direction = TAG_DIRECTIONS.find((value) => value === tag.direction)
    if (!direction) throw new Error(`${at}: 모르는 재생 방향 ${String(tag.direction)}`)
    return { name, from, to, direction, repeat: asInt(tag.repeat, `${at}.repeat`, 0) }
  })
}

function parseLayer(value: unknown, what: string, frameIds: Set<string>): Layer {
  const raw = asRecord(value, what)
  const base: LayerBase = { id: asString(raw.id, `${what}.id`), name: asString(raw.name, `${what}.name`), visible: asBool(raw.visible, `${what}.visible`) }
  if (raw.orderOffset !== undefined) {
    const orderOffset = asInt(raw.orderOffset, `${what}.orderOffset`)
    if (orderOffset !== 0) base.orderOffset = orderOffset
  }
  if (raw.locked !== undefined && asBool(raw.locked, `${what}.locked`)) base.locked = true
  if (raw.groupId != null) base.groupId = asString(raw.groupId, `${what}.groupId`)
  if (raw.partOf != null) base.partOf = asString(raw.partOf, `${what}.partOf`)
  if (raw.limb != null) {
    const { part, depth } = asRecord(raw.limb, `${what}.limb`)
    if (!isLayerLimbPart(part) || (depth !== 'near' && depth !== 'far')) throw new Error(`${what}.limb: 모르는 팔다리입니다`)
    base.limb = { part, depth }
  }
  switch (raw.kind) {
    case 'pixel':
      return { ...base, kind: 'pixel', cels: parseCels(raw.cels, `${what}.cels`, frameIds) }
    case 'fx':
      if (!base.name.startsWith('fx.')) throw new Error(`${what}: 이펙트 레이어 이름은 fx.<이름> 꼴입니다`)
      return { ...base, kind: 'fx', cels: parseCels(raw.cels, `${what}.cels`, frameIds) }
    case 'reference':
      if (raw.source !== undefined && raw.source !== 'user') throw new Error(`${what}: 모르는 밑바탕 출처 ${String(raw.source)}`)
      return {
        ...base, kind: 'reference', image: blob(raw.image, `${what}.image`), x: asInt(raw.x, `${what}.x`), y: asInt(raw.y, `${what}.y`),
        ...(raw.source === 'user' ? { source: 'user' as const } : {}),
        ...(raw.frameId === undefined ? {} : { frameId: asString(raw.frameId, `${what}.frameId`) })
      }
    case 'rig-part':
      return parseRigLayer(raw, base, what, frameIds)
    default:
      throw new Error(`${what}: 모르는 레이어 종류 ${String(raw.kind)}`)
  }
}

function parseRigLayer(raw: Record<string, unknown>, base: LayerBase, what: string, frameIds: Set<string>): RigPartLayer {
  const parts = asArray(raw.parts, `${what}.parts`).map((p, i) => parseRigPart(p, `${what}.parts[${i}]`))
  const partIds = new Set(parts.map((p) => p.id))
  for (const part of parts) {
    if (part.parent !== null && !partIds.has(part.parent)) throw new Error(`${what}: 부위 ${part.id}의 부모 ${part.parent}가 없습니다`)
  }
  const shapes = asArray(raw.shapes, `${what}.shapes`).map((s, i) => {
    const shape = asRecord(s, `${what}.shapes[${i}]`)
    const partId = asString(shape.partId, `${what}.shapes[${i}].partId`)
    if (!partIds.has(partId)) throw new Error(`${what}.shapes[${i}]: 부위 ${partId}가 없습니다`)
    return parseRigShape(shape, partId, `${what}.shapes[${i}]`)
  })
  const shapeIds = new Set(shapes.map((s) => s.id))
  if (shapeIds.size !== shapes.length) throw new Error(`${what}: 모양 id가 겹칩니다`)
  if (partIds.size !== parts.length) throw new Error(`${what}: 부위 id가 겹칩니다`)
  for (const part of parts) {
    if (part.baseShape !== undefined && !shapeIds.has(part.baseShape)) throw new Error(`${what}: 부위 ${part.id}의 기준 모양 ${part.baseShape}가 없습니다`)
  }
  const framesRaw = asRecord(raw.frames, `${what}.frames`)
  const frames: Record<string, RigPlacement[]> = {}
  for (const [frameId, list] of Object.entries(framesRaw)) {
    if (!frameIds.has(frameId)) throw new Error(`${what}.frames: 없는 프레임 ${frameId}`)
    frames[frameId] = asArray(list, `${what}.frames.${frameId}`).map((p, i) => {
      const at = `${what}.frames.${frameId}[${i}]`
      const placement = asRecord(p, at)
      const partId = asString(placement.partId, `${at}.partId`)
      const shapeId = asString(placement.shapeId, `${at}.shapeId`)
      if (!partIds.has(partId) || !shapeIds.has(shapeId)) throw new Error(`${at}: 없는 부위나 모양을 가리킵니다`)
      const swapRaw = asRecord(placement.swap, `${at}.swap`)
      const swap: Record<string, string> = {}
      for (const [from, to] of Object.entries(swapRaw)) {
        if (!isHexColor(from) || !isHexColor(to)) throw new Error(`${at}.swap: 색이 #rrggbb 꼴이 아닙니다`)
        swap[from] = to
      }
      const parsed: RigPlacement = { partId, shapeId, x: asInt(placement.x, `${at}.x`), y: asInt(placement.y, `${at}.y`), z: asInt(placement.z, `${at}.z`), swap }
      if (placement.offset !== undefined) parsed.offset = point(placement.offset, `${at}.offset`)
      return parsed
    })
  }
  const layer: RigPartLayer = { ...base, kind: 'rig-part', parts, shapes, frames }
  if (raw.skeleton !== undefined && raw.skeleton !== null) layer.skeleton = parseSkeleton(raw.skeleton, `${what}.skeleton`)
  if (raw.poses !== undefined && raw.poses !== null) {
    const poses: Record<string, RigPose> = {}
    for (const [frameId, pose] of Object.entries(asRecord(raw.poses, `${what}.poses`))) {
      // An undone pose leaves null at its cut.
      if (pose === null) continue
      if (!frameIds.has(frameId)) throw new Error(`${what}.poses: 없는 프레임 ${frameId}`)
      poses[frameId] = parsePose(pose, `${what}.poses.${frameId}`)
    }
    layer.poses = poses
  }
  if (raw.cutCleanup !== undefined) {
    layer.cutCleanup = Object.fromEntries(Object.entries(asRecord(raw.cutCleanup, `${what}.cutCleanup`)).map(([id, value]) => {
      const key = `${what}.cutCleanup.${id}`
      const { source, cells } = asRecord(value, key)
      return [id, { source: asString(source, `${key}.source`), cells: parseCutCleanupCells(cells, `${key}.cells`) }]
    }))
  }
  if (raw.directionSetup !== undefined) {
    const at = `${what}.directionSetup`
    const setup = asRecord(raw.directionSetup, at)
    layer.directionSetup = {
      review: asArray(setup.review, `${at}.review`).map((id) => asString(id, `${at}.review`)),
      shifts: pointRecord(setup.shifts, `${at}.shifts`),
      seamCells: asInt(setup.seamCells, `${at}.seamCells`, 0)
    }
  }
  if (raw.moves !== undefined && raw.moves !== null) layer.moves = parseMoves(raw.moves, `${what}.moves`)
  if (raw.needsRebuild !== undefined && raw.needsRebuild !== null) {
    layer.needsRebuild = asArray(raw.needsRebuild, `${what}.needsRebuild`).map((c, i) => asString(c, `${what}.needsRebuild[${i}]`))
  }
  if (raw.mannequin !== undefined && raw.mannequin !== null) layer.mannequin = parseMannequinFit(raw.mannequin, `${what}.mannequin`)
  const guides = parsePartGuides(raw.guides, layer)
  if (guides) layer.guides = guides
  return layer
}

export function parseCutCleanupCells(value: unknown, what: string): RigCutCleanup['cells'] {
  return asArray(value, what).map((item) => {
    const { x, y, before, after } = asRecord(item, what)
    if ((before !== null && !isHexColor(before)) || (after !== null && !isHexColor(after))) {
      throw new Error(`${what}: 색이 #rrggbb 꼴이 아닙니다`)
    }
    return { x: asInt(x, what), y: asInt(y, what), before, after }
  })
}

function cellList(value: unknown, what: string): [number, number][] {
  return asArray(value, what).map((c, i) => {
    const cell = asArray(c, `${what}[${i}]`)
    if (cell.length !== 2) throw new Error(`${what}[${i}]: [x, y] 꼴이 아닙니다`)
    return [asInt(cell[0], `${what}[${i}][0]`), asInt(cell[1], `${what}[${i}][1]`)]
  })
}

function parseMoves(value: unknown, what: string): RigCellMove[] {
  return asArray(value, what).map((m, i) => {
    const at = `${what}[${i}]`
    const raw = asRecord(m, at)
    const part = asString(raw.part, `${at}.part`)
    const clear = raw.clearHidden === undefined ? undefined : asArray(raw.clearHidden, `${at}.clearHidden`).map((c, j) => {
      const entry = asRecord(c, `${at}.clearHidden[${j}]`)
      return { part: asString(entry.part, `${at}.clearHidden[${j}].part`), cells: cellList(entry.cells, `${at}.clearHidden[${j}].cells`) }
    })
    const extra = clear ? { clearHidden: clear } : {}
    if (raw.box !== undefined) {
      const box = asArray(raw.box, `${at}.box`).map((v, j) => asInt(v, `${at}.box[${j}]`))
      if (box.length !== 4) throw new Error(`${at}.box: [x0, y0, x1, y1] 꼴이 아닙니다`)
      return { part, box: [box[0], box[1], box[2], box[3]], from: asString(raw.from, `${at}.from`), ...extra }
    }
    return { part, cells: cellList(raw.cells, `${at}.cells`), ...extra }
  })
}

function parseRigPart(value: unknown, at: string): RigPart {
  const raw = asRecord(value, at)
  const part: RigPart = {
    id: asString(raw.id, `${at}.id`),
    name: asString(raw.name, `${at}.name`),
    parent: raw.parent === null ? null : asString(raw.parent, `${at}.parent`),
    anchor: point(raw.anchor, `${at}.anchor`),
    pivot: point(raw.pivot, `${at}.pivot`)
  }
  if (raw.joint !== undefined) part.joint = asString(raw.joint, `${at}.joint`)
  if (raw.bones !== undefined) part.bones = asArray(raw.bones, `${at}.bones`).map((b, i) => asString(b, `${at}.bones[${i}]`))
  if (raw.role !== undefined) {
    const role = (['body', 'equip', 'fx'] as const).find((r) => r === raw.role)
    if (!role) throw new Error(`${at}.role: 모르는 역할 ${String(raw.role)}`)
    part.role = role
  }
  if (raw.baseShape !== undefined) part.baseShape = asString(raw.baseShape, `${at}.baseShape`)
  if (raw.thickness !== undefined) part.thickness = asNumber(raw.thickness, `${at}.thickness`)
  if (raw.ramps !== undefined) part.ramps = asArray(raw.ramps, `${at}.ramps`).map((r, i) => asString(r, `${at}.ramps[${i}]`))
  return part
}

function parseRigShape(raw: Record<string, unknown>, partId: string, at: string): RigShape {
  const shape: RigShape = { id: asString(raw.id, `${at}.id`), partId, name: asString(raw.name, `${at}.name`), image: blob(raw.image, `${at}.image`) }
  if (raw.dither !== undefined) shape.dither = parseDither(raw.dither, `${at}.dither`)
  if (raw.pivot !== undefined) shape.pivot = point(raw.pivot, `${at}.pivot`)
  if (raw.anchors !== undefined) shape.anchors = pointRecord(raw.anchors, `${at}.anchors`)
  if (raw.angle !== undefined) shape.angle = raw.angle === null ? null : asNumber(raw.angle, `${at}.angle`)
  if (raw.touched !== undefined) shape.touched = asBool(raw.touched, `${at}.touched`)
  if (raw.grown !== undefined) shape.grown = point(raw.grown, `${at}.grown`)
  if (raw.hidden !== undefined) {
    const hidden = asRecord(raw.hidden, `${at}.hidden`)
    const state = (['open', 'rule', 'drawn', 'hand'] as const).find((s) => s === hidden.state)
    if (!state) throw new Error(`${at}.hidden.state: 모르는 상태 ${String(hidden.state)}`)
    shape.hidden = { state, hiddenCells: asInt(hidden.hiddenCells, `${at}.hidden.hiddenCells`, 0), emptyCells: asInt(hidden.emptyCells, `${at}.hidden.emptyCells`, 0) }
  }
  if (raw.short !== undefined) {
    const short = asRecord(raw.short, `${at}.short`)
    const face = (['front', 'back', 'side'] as const).find((f) => f === short.face)
    if (!face) throw new Error(`${at}.short.face: front, back, side 중 하나여야 합니다`)
    shape.short = { bone: asString(short.bone, `${at}.short.bone`), step: asInt(short.step, `${at}.short.step`, 1), face }
  }
  return shape
}

function boneSide(value: unknown, at: string): Pick<RigBone, 'side'> {
  if (value === undefined || value === null) return {}
  if (value === 'near' || value === 'far' || value === 'centre') return { side: value }
  throw new Error(`${at}: near, far, centre 중 하나여야 합니다`)
}

function parseSkeleton(value: unknown, at: string): RigSkeleton {
  const raw = asRecord(value, at)
  const body = raw.body === null ? null : (['biped', 'quadruped', 'custom'] as const).find((b) => b === raw.body)
  if (body === undefined) throw new Error(`${at}.body: 모르는 몸 종류 ${String(raw.body)}`)
  const bones = asArray(raw.bones, `${at}.bones`).map((b, i) => {
    const bone = asRecord(b, `${at}.bones[${i}]`)
    return {
      id: asString(bone.id, `${at}.bones[${i}].id`),
      parent: bone.parent === null ? null : asString(bone.parent, `${at}.bones[${i}].parent`),
      pivot: point(bone.pivot, `${at}.bones[${i}].pivot`),
      radius: asNumber(bone.radius, `${at}.bones[${i}].radius`),
      partId: asString(bone.partId, `${at}.bones[${i}].partId`),
      ...boneSide(bone.side, `${at}.bones[${i}].side`)
    }
  })
  const ids = new Set(bones.map((b) => b.id))
  if (ids.size !== bones.length) throw new Error(`${at}: 뼈 id가 겹칩니다`)
  const ik: Record<string, RigIkChain> = {}
  for (const [name, c] of Object.entries(asRecord(raw.ik, `${at}.ik`))) {
    const chain = asRecord(c, `${at}.ik.${name}`)
    const pair = asArray(chain.bones, `${at}.ik.${name}.bones`).map((b, i) => asString(b, `${at}.ik.${name}.bones[${i}]`))
    if (pair.length !== 2 || pair.some((b) => !ids.has(b))) throw new Error(`${at}.ik.${name}: 뼈 둘을 가리켜야 합니다`)
    if (chain.bend !== 1 && chain.bend !== -1) throw new Error(`${at}.ik.${name}.bend: 1이나 -1이어야 합니다`)
    ik[name] = { bones: [pair[0], pair[1]], end: point(chain.end, `${at}.ik.${name}.end`), bend: chain.bend }
  }
  let rest: RigSkeleton['rest'] = null
  if (raw.rest !== null && raw.rest !== undefined) {
    const r = asRecord(raw.rest, `${at}.rest`)
    rest = { pivots: pointRecord(r.pivots, `${at}.rest.pivots`), ends: pointRecord(r.ends, `${at}.rest.ends`) }
  }
  const skeleton: RigSkeleton = {
    body,
    groundY: asInt(raw.groundY, `${at}.groundY`),
    height: asInt(raw.height, `${at}.height`, 0),
    bones,
    ik,
    tips: pointRecord(raw.tips, `${at}.tips`),
    rest
  }
  if (raw.slots !== undefined && raw.slots !== null) {
    skeleton.slots = asArray(raw.slots, `${at}.slots`).map((s, i) => {
      const w = `${at}.slots[${i}]`
      const slot = asRecord(s, w)
      const parsed: RigSlot = {
        id: asString(slot.id, `${w}.id`),
        bone: asString(slot.bone, `${w}.bone`),
        bones: asArray(slot.bones, `${w}.bones`).map((b, j) => asString(b, `${w}.bones[${j}]`)),
        shown: asBool(slot.shown, `${w}.shown`)
      }
      if (![parsed.bone, ...parsed.bones].every((b) => ids.has(b))) throw new Error(`${w}: 없는 뼈를 가리킵니다`)
      if (slot.fx !== undefined) parsed.fx = asBool(slot.fx, `${w}.fx`)
      return parsed
    })
  }
  return skeleton
}

function parsePose(value: unknown, at: string): RigPose {
  const raw = asRecord(value, at)
  const numbers = (v: unknown, w: string): Record<string, number> =>
    Object.fromEntries(Object.entries(asRecord(v, w)).map(([k, n]) => [k, asNumber(n, `${w}.${k}`)]))
  const attach: Record<string, string | null> = {}
  for (const [k, v] of Object.entries(asRecord(raw.attach, `${at}.attach`))) attach[k] = v === null ? null : asString(v, `${at}.attach.${k}`)
  return {
    rot: numbers(raw.rot, `${at}.rot`),
    world: numbers(raw.world, `${at}.world`),
    move: pointRecord(raw.move, `${at}.move`, asNumber),
    ik: pointRecord(raw.ik, `${at}.ik`, asNumber),
    attach,
    order: numbers(raw.order, `${at}.order`),
    ...(raw.fixedParts === undefined ? {} : { fixedParts: asArray(raw.fixedParts, `${at}.fixedParts`).map((id) => asString(id, `${at}.fixedParts`)) })
  }
}

function asNumber(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${what}: 수가 아닙니다`)
  return value
}

function pointRecord(value: unknown, what: string, readCoordinate = asInt): Record<string, Point> {
  return Object.fromEntries(Object.entries(asRecord(value, what)).map(([k, v]) => [k, point(v, `${what}.${k}`, readCoordinate)]))
}

function parseCels(value: unknown, what: string, frameIds: Set<string>): Record<string, Cel> {
  const raw = asRecord(value, what)
  const cels: Record<string, Cel> = {}
  for (const [frameId, c] of Object.entries(raw)) {
    if (!frameIds.has(frameId)) throw new Error(`${what}: 없는 프레임 ${frameId}`)
    const cel = asRecord(c, `${what}.${frameId}`)
    cels[frameId] = { image: blob(cel.image, `${what}.${frameId}.image`), x: asInt(cel.x, `${what}.${frameId}.x`), y: asInt(cel.y, `${what}.${frameId}.y`), z: asInt(cel.z, `${what}.${frameId}.z`) }
    if (cel.dither !== undefined) cels[frameId].dither = parseDither(cel.dither, `${what}.${frameId}.dither`)
    if (cel.overdraw !== undefined) {
      const field = `${what}.${frameId}.overdraw`
      cels[frameId].overdraw = asArray(cel.overdraw, field).map((entry, i) => {
        const at = `${field}[${i}]`
        const rule = asRecord(entry, at)
        return { layerId: asString(rule.layerId, `${at}.layerId`), cells: parseDither(rule.cells, `${at}.cells`) }
      })
    }
  }
  return cels
}

function parseDither(value: unknown, what: string): Point[] {
  return asArray(value, what).map((cell, i) => point(cell, `${what}[${i}]`, (v, field) => asInt(v, field, 0)))
}

function blob(value: unknown, what: string): BlobRef {
  if (!isBlobRef(value)) throw new Error(`${what}: blob 참조({hash, ext})가 아닙니다`)
  return { hash: value.hash, ext: value.ext }
}

function point(value: unknown, what: string, readCoordinate = asInt): Point {
  const raw = asRecord(value, what)
  return { x: readCoordinate(raw.x, `${what}.x`), y: readCoordinate(raw.y, `${what}.y`) }
}
