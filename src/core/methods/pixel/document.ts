import { isBlobRef, type BlobRef } from '../../blobs'
import { asArray, asBool, asInt, asRecord, asString } from '../../json'
import { isHexColor } from '../../png'
import type { RigPose } from '../../../shared/rig'

export type { RigPose }

export const PIXEL_SCHEMA_VERSION = 2

export interface Point {
  x: number
  y: number
}

/** One frame's picture in a `pixel` or `fx` layer. `z` orders cels inside a frame (front/back). */
export interface Cel {
  image: BlobRef
  x: number
  y: number
  z: number
}

interface LayerBase {
  id: string
  name: string
  visible: boolean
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
  /** M5. Hidden-cell completion. Only on setup shapes of body parts. */
  hidden?: HiddenFill
}

/** Where a part's shape sits in one frame, its front/back order and colour swaps. */
export interface RigPlacement {
  partId: string
  shapeId: string
  x: number
  y: number
  z: number
  swap: Record<string, string>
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
}

/** Two bones that reach for one end (손목, 발목). `bend` 1 puts the middle joint on the + angle side. */
export interface RigIkChain {
  bones: [string, string]
  end: Point
  bend: 1 | -1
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
}

/** Part tree, anchors and pivots, shape list, and per-frame placements (plan 4-3). */
export interface RigPartLayer extends LayerBase {
  kind: 'rig-part'
  parts: RigPart[]
  shapes: RigShape[]
  /** What is drawn: placements per cut. Rendering only pastes shapes; turning happens when shapes are built. */
  frames: Record<string, RigPlacement[]>
  /** M5. 05 관절. Missing on rigs that came without a skeleton (partrig data). */
  skeleton?: RigSkeleton
  /** M5. The pose each cut was built from, by cut id. A cut without one was placed by hand. */
  poses?: Record<string, RigPose>
}

export type Layer = PixelLayer | FxLayer | ReferenceLayer | RigPartLayer
export type LayerKind = Layer['kind']
export const LAYER_KINDS: readonly LayerKind[] = ['pixel', 'rig-part', 'fx', 'reference']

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
  schemaVersion: typeof PIXEL_SCHEMA_VERSION
  width: number
  height: number
  /** `#rrggbb`; pixels outside the palette are refused by edits. */
  palette: string[]
  frames: Frame[]
  tags: FrameTag[]
  /** Bottom first. */
  layers: Layer[]
  /** M5 (schema 3). Colour ramps (램프: 한 재질의 밝기 단계), dark to light. Every colour is in `palette`. */
  ramps?: Ramp[]
}

/** One material's light steps (partrig `colors.json` `ramps`). Editing a step's colour recolours the document. */
export interface Ramp {
  name: string
  colors: string[]
}

export function parsePixelDocument(value: unknown): PixelDocument {
  const raw = asRecord(value, '픽셀 문서')
  const legacy = raw.schemaVersion === 1
  if (!legacy && raw.schemaVersion !== PIXEL_SCHEMA_VERSION) throw new Error(`픽셀 문서: 모르는 형식 판 ${String(raw.schemaVersion)}`)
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
  return {
    schemaVersion: PIXEL_SCHEMA_VERSION,
    width: asInt(raw.width, 'width', 1),
    height: asInt(raw.height, 'height', 1),
    palette,
    frames,
    tags: legacy ? [] : parseTags(raw.tags, frames),
    layers
  }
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
  const base = { id: asString(raw.id, `${what}.id`), name: asString(raw.name, `${what}.name`), visible: asBool(raw.visible, `${what}.visible`) }
  switch (raw.kind) {
    case 'pixel':
      return { ...base, kind: 'pixel', cels: parseCels(raw.cels, `${what}.cels`, frameIds) }
    case 'fx':
      if (!base.name.startsWith('fx.')) throw new Error(`${what}: 이펙트 레이어 이름은 fx.<이름> 꼴입니다`)
      return { ...base, kind: 'fx', cels: parseCels(raw.cels, `${what}.cels`, frameIds) }
    case 'reference':
      return { ...base, kind: 'reference', image: blob(raw.image, `${what}.image`), x: asInt(raw.x, `${what}.x`), y: asInt(raw.y, `${what}.y`) }
    case 'rig-part':
      return parseRigLayer(raw, base, what, frameIds)
    default:
      throw new Error(`${what}: 모르는 레이어 종류 ${String(raw.kind)}`)
  }
}

function parseRigLayer(raw: Record<string, unknown>, base: LayerBase, what: string, frameIds: Set<string>): RigPartLayer {
  const parts = asArray(raw.parts, `${what}.parts`).map((p, i) => {
    const part = asRecord(p, `${what}.parts[${i}]`)
    return {
      id: asString(part.id, `${what}.parts[${i}].id`),
      name: asString(part.name, `${what}.parts[${i}].name`),
      parent: part.parent === null ? null : asString(part.parent, `${what}.parts[${i}].parent`),
      anchor: point(part.anchor, `${what}.parts[${i}].anchor`),
      pivot: point(part.pivot, `${what}.parts[${i}].pivot`)
    }
  })
  const partIds = new Set(parts.map((p) => p.id))
  for (const part of parts) {
    if (part.parent !== null && !partIds.has(part.parent)) throw new Error(`${what}: 부위 ${part.id}의 부모 ${part.parent}가 없습니다`)
  }
  const shapes = asArray(raw.shapes, `${what}.shapes`).map((s, i) => {
    const shape = asRecord(s, `${what}.shapes[${i}]`)
    const partId = asString(shape.partId, `${what}.shapes[${i}].partId`)
    if (!partIds.has(partId)) throw new Error(`${what}.shapes[${i}]: 부위 ${partId}가 없습니다`)
    return { id: asString(shape.id, `${what}.shapes[${i}].id`), partId, name: asString(shape.name, `${what}.shapes[${i}].name`), image: blob(shape.image, `${what}.shapes[${i}].image`) }
  })
  const shapeIds = new Set(shapes.map((s) => s.id))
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
      return { partId, shapeId, x: asInt(placement.x, `${at}.x`), y: asInt(placement.y, `${at}.y`), z: asInt(placement.z, `${at}.z`), swap }
    })
  }
  return { ...base, kind: 'rig-part', parts, shapes, frames }
}

function parseCels(value: unknown, what: string, frameIds: Set<string>): Record<string, Cel> {
  const raw = asRecord(value, what)
  const cels: Record<string, Cel> = {}
  for (const [frameId, c] of Object.entries(raw)) {
    if (!frameIds.has(frameId)) throw new Error(`${what}: 없는 프레임 ${frameId}`)
    const cel = asRecord(c, `${what}.${frameId}`)
    cels[frameId] = { image: blob(cel.image, `${what}.${frameId}.image`), x: asInt(cel.x, `${what}.${frameId}.x`), y: asInt(cel.y, `${what}.${frameId}.y`), z: asInt(cel.z, `${what}.${frameId}.z`) }
  }
  return cels
}

function blob(value: unknown, what: string): BlobRef {
  if (!isBlobRef(value)) throw new Error(`${what}: blob 참조({hash, ext})가 아닙니다`)
  return { hash: value.hash, ext: value.ext }
}

function point(value: unknown, what: string): Point {
  const raw = asRecord(value, what)
  return { x: asInt(raw.x, `${what}.x`), y: asInt(raw.y, `${what}.y`) }
}
