/**
 * Converters between the `rig-part` layer and the files of a Python run folder (`rigFolder.ts`, docs/contracts/
 * m5-rig.md 3절). Also reads the two old rig formats when a character is migrated: a 06 rig folder
 * (`rig.json` + `parts/<부위>.json`) and partrig data (`parts.json`, `<부위>.<모양>.json`, `motions/`, colors).
 * Nothing here touches the disk: callers read and write the files, this turns them into document values.
 */
import type { PartGuides } from '../../../shared/partGuides'
import type { JsonValue } from '../../../shared/json'
import type { MethodContext } from '../../method'
import { blankImage, decodePng, encodePng, isHexColor, pixelAt, setPixel, type Rgba } from '../../png'
import type { RigCellMove, RigMotionPlan, RigPose } from '../../../shared/rig'
import type {
  Frame,
  FrameTag,
  PixelDocument,
  Point,
  Ramp,
  RigBone,
  RigIkChain,
  RigPart,
  RigPartLayer,
  RigPlacement,
  RigShape,
  RigSkeleton,
  RigSlot
} from './document'
import { TAG_DIRECTIONS } from './document'
import type {
  PartrigColorsJson,
  PartrigMotionJson,
  PartrigPartsJson,
  PartrigVariantJson,
  RigFitJson,
  RigFolderJson,
  RigFolderPart,
  RigPosesJson,
  Xy
} from './rigFolder'
import { partLabel } from './rigNames'

// ── 기호 줄 ─────────────────────────────────────────────────

/** Row symbols in palette order; `.` is transparent. The same 64 characters the 06 cutter writes. */
export const RIG_SYMBOLS = '123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0+*'

/** Symbol → colour for a palette (`rig.json` `symbols`). */
export function paletteSymbols(palette: string[]): Record<string, string | null> {
  if (palette.length > RIG_SYMBOLS.length) throw new Error(`부위 리그는 ${RIG_SYMBOLS.length}색까지 다룹니다(지금 팔레트 ${palette.length}색)`)
  const symbols: Record<string, string | null> = { '.': null }
  palette.forEach((color, i) => {
    symbols[RIG_SYMBOLS[i]] = color
  })
  return symbols
}

export function rowsToImage(rows: string[], symbols: Record<string, string | null>, what: string): Rgba {
  const width = Math.max(1, ...rows.map((row) => row.length))
  const image = blankImage(width, Math.max(1, rows.length))
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const symbol = row[x]
      const color = symbols[symbol]
      if (color === undefined) throw new Error(`${what}: 기호 ${symbol}의 색이 없습니다 (${x}, ${y})`)
      setPixel(image, x, y, color)
    }
  })
  return image
}

export function imageToRows(image: Rgba, symbols: Record<string, string | null>, what: string): string[] {
  const byColor = new Map<string, string>()
  for (const [symbol, color] of Object.entries(symbols)) {
    if (color !== null && !byColor.has(color)) byColor.set(color, symbol)
  }
  const rows: string[] = []
  for (let y = 0; y < image.height; y++) {
    let row = ''
    for (let x = 0; x < image.width; x++) {
      const color = pixelAt(image, x, y)
      if (color === null) {
        row += '.'
        continue
      }
      const symbol = byColor.get(color)
      if (symbol === undefined) throw new Error(`${what}: 팔레트 밖 색 ${color} (${x}, ${y})`)
      row += symbol
    }
    rows.push(row)
  }
  return rows
}

// ── 모양 이름과 각도 ─────────────────────────────────────────

/** `p035_1` → 35.1, `n006_5` → −6.5; null for names that are not angles (`base`, hand-made shapes). */
export function angleFromVariant(name: string): number | null {
  const match = /^([pn])(\d{3})_(\d)$/.exec(name)
  if (!match) return null
  const value = Number(`${match[2]}.${match[3]}`)
  return match[1] === 'n' ? -value : value
}

/** The variant name the turned-shape builder gives an angle: 35.1 → `p035_1`. */
export function variantForAngle(angle: number): string {
  const tenths = Math.round(Math.abs(angle) * 10)
  return `${angle < 0 ? 'n' : 'p'}${String(Math.floor(tenths / 10)).padStart(3, '0')}_${tenths % 10}`
}

/**
 * The shape a built variant was turned from when a pose attached it (Python names those `<angle>_<hex of
 * "__<part>.<variant>">`), else null. M10e: turns of a foreshortened shape are rebuilt when it is redrawn, and they
 * never stand in for the base shape's turn at the same angle.
 */
export function turnedFrom(variant: string): { part: string; variant: string } | null {
  const match = /^(?:base|[pn]\d{3}_\d)_((?:[0-9a-f]{2})+)$/.exec(variant)
  if (!match) return null
  const stem = Buffer.from(match[1], 'hex').toString('utf8')
  const at = stem.indexOf('.')
  if (!stem.startsWith('__') || at < 0) return null
  return { part: stem.slice(2, at), variant: stem.slice(at + 1) }
}

/** Shape ids are `<part>.<variant>`; a shape made by hand under another id keeps its id as the variant name. */
export function variantOf(shape: Pick<RigShape, 'id' | 'partId'>): string {
  const prefix = `${shape.partId}.`
  return shape.id.startsWith(prefix) ? shape.id.slice(prefix.length) : shape.id
}

export function shapeIdFor(partId: string, variant: string): string {
  return `${partId}.${variant}`
}

// ── 뼈대 (05) ───────────────────────────────────────────────

const xy = (p: Point): Xy => [p.x, p.y]
const pt = (v: Xy): Point => ({ x: v[0], y: v[1] })

function pointMap(value: Record<string, Xy>): Record<string, Point> {
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, pt(v)]))
}

function xyMap(value: Record<string, Point>): Record<string, Xy> {
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, xy(v)]))
}

/** The skeleton part of a `rig.json` (or game-workbench `skeleton.json`, which has the same keys but maybe no tips). */
export type SkeletonJson = Pick<RigFolderJson, 'body' | 'ground_y' | 'height' | 'bones' | 'ik' | 'rest'> & {
  tips?: Record<string, Xy>
  slots?: { name: string; bone: string; part: string | null; bones?: string[]; fx?: boolean }[]
}

export function skeletonFromJson(json: SkeletonJson): RigSkeleton {
  const bones: RigBone[] = json.bones.map((b) => ({ id: b.name, parent: b.parent, pivot: pt(b.pivot), radius: b.radius, partId: b.part, ...(b.side ? { side: b.side } : {}) }))
  const ik: Record<string, RigIkChain> = {}
  for (const [name, chain] of Object.entries(json.ik)) ik[name] = { bones: chain.bones, end: pt(chain.end), bend: chain.bend }
  const skeleton: RigSkeleton = {
    body: json.body,
    groundY: json.ground_y,
    height: json.height,
    bones,
    ik,
    tips: pointMap(json.tips ?? {}),
    rest: json.rest ? { pivots: pointMap(json.rest.pivots), ends: pointMap(json.rest.ends) } : null
  }
  if (json.slots) {
    skeleton.slots = json.slots.map((s) => {
      const slot: RigSlot = { id: s.name, bone: s.bone, bones: s.bones ?? [s.bone], shown: s.part !== null }
      if (s.fx) slot.fx = true
      return slot
    })
  }
  return skeleton
}

/** 05 `fit.json` from the skeleton: what Python `joints` draws and `propose` keeps. */
export function fitFromSkeleton(skeleton: RigSkeleton): RigFitJson {
  return {
    pivots: Object.fromEntries(skeleton.bones.map((b) => [b.id, xy(b.pivot)])),
    ends: Object.fromEntries(Object.entries(skeleton.ik).map(([name, chain]) => [name, xy(chain.end)])),
    tips: xyMap(skeleton.tips)
  }
}

/** Puts a fit (`propose` result, or game-workbench `05-joints/fit.json`) onto the skeleton. Names it does not know stay. */
export function applyFit(skeleton: RigSkeleton, fit: RigFitJson): RigSkeleton {
  const unknown = [
    ...Object.keys(fit.pivots).filter((name) => !skeleton.bones.some((b) => b.id === name)),
    ...Object.keys(fit.ends).filter((name) => !skeleton.ik[name])
  ]
  if (unknown.length > 0) throw new Error(`관절 맞춤에 뼈대에 없는 이름이 있습니다: ${unknown.join(', ')}`)
  const ik: Record<string, RigIkChain> = {}
  for (const [name, chain] of Object.entries(skeleton.ik)) ik[name] = fit.ends[name] ? { ...chain, end: pt(fit.ends[name]) } : chain
  return {
    ...skeleton,
    bones: skeleton.bones.map((b) => (fit.pivots[b.id] ? { ...b, pivot: pt(fit.pivots[b.id]) } : b)),
    ik,
    tips: { ...skeleton.tips, ...pointMap(fit.tips) }
  }
}

// ── 06 리그 폴더 ────────────────────────────────────────────


export interface RigFolderFiles {
  rig: RigFolderJson
  /** By part id. */
  parts: Record<string, RigFolderPart>
  guides?: PartGuides
}

function roleOf(id: string, fx: boolean | undefined): RigPart['role'] {
  if (fx || id.startsWith('fx.')) return 'fx'
  if (/^(weapon|shield)(_|$)/.test(id)) return 'equip'
  return 'body'
}

/** The part a bone's parent is cut into, going up past bones of the same part (목은 머리에 있으니 머리의 부모는 몸통). */
function parentPart(bones: RigBone[], bone: RigBone | undefined, partIds: Set<string>): string | null {
  const byId = new Map(bones.map((b) => [b.id, b]))
  let at = bone?.parent ? byId.get(bone.parent) : undefined
  while (at) {
    if (at.partId !== bone?.partId && partIds.has(at.partId)) return at.partId
    at = at.parent ? byId.get(at.parent) : undefined
  }
  return null
}

/**
 * A 06 rig folder as a `rig-part` layer with one cut: each part shows its setup shape (`<part>.base`) where the
 * cutter put it. `edits` come back as the stage's `moves.json`. Hidden-cell state is left to the 06 checks.
 */
export async function readRigFolder(
  files: RigFolderFiles,
  ctx: MethodContext,
  opts: { layerId: string; frameId: string; name?: string; dither?: ReadonlySet<number> }
): Promise<{ layer: RigPartLayer; moves: RigCellMove[]; colors: string[] }> {
  const { rig } = files
  const skeleton = skeletonFromJson(rig)
  // A part per slot that has a picture; a hidden slot (part null) stays only in `skeleton.slots`.
  const slots = rig.slots.filter((slot): slot is typeof slot & { part: string } => slot.part !== null && files.parts[slot.part] !== undefined)
  const partIds = new Set(slots.map((slot) => slot.name))
  const boneById = new Map(skeleton.bones.map((b) => [b.id, b]))
  const parts: RigPart[] = slots.map((slot) => {
    const bone = boneById.get(slot.bone)
    if (!bone) throw new Error(`rig.json: 부위 ${slot.name}의 뼈 ${slot.bone}가 없습니다`)
    const part: RigPart = {
      id: slot.name,
      name: partLabel(slot.name),
      parent: parentPart(skeleton.bones, bone, partIds),
      anchor: bone.pivot,
      pivot: bone.pivot,
      joint: slot.bone,
      bones: slot.bones,
      role: roleOf(slot.name, slot.fx),
      baseShape: shapeIdFor(slot.name, 'base')
    }
    const thickness = rig.thickness?.[slot.part]
    if (thickness !== undefined) part.thickness = thickness
    return part
  })
  const shapes: RigShape[] = []
  const placements: RigPlacement[] = []
  // Claim marked canvas cells in the same front-to-back order as the visible cut.
  const unclaimed = new Set(opts.dither)
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]
    const file = files.parts[slots[i].part]
    const at = pt(file.at)
    const image = rowsToImage(file.rows, rig.symbols, `parts/${part.id}.json`)
    const anchors: Record<string, Point> = {}
    for (const child of parts.filter((p) => p.parent === part.id)) anchors[child.id] = { x: child.anchor.x - at.x, y: child.anchor.y - at.y }
    const marks = file.dither?.map(pt) ?? []
    if (part.role !== 'fx' && unclaimed.size) {
      const [width, height] = rig.canvas
      for (const index of unclaimed) {
        const x = index % width - at.x, y = Math.floor(index / width) - at.y
        if (index >= width * height || x < 0 || x >= image.width || y < 0 || y >= image.height || pixelAt(image, x, y) === null) continue
        if (!marks.some((p) => p.x === x && p.y === y)) marks.push({ x, y })
        unclaimed.delete(index)
      }
    }
    shapes.unshift({
      id: shapeIdFor(part.id, 'base'),
      partId: part.id,
      name: 'base',
      image: await ctx.blobs.put(encodePng(image), 'png'),
      pivot: { x: part.anchor.x - at.x, y: part.anchor.y - at.y },
      anchors,
      angle: null,
      ...(marks.length ? { dither: marks } : {})
    })
    placements.unshift({ partId: part.id, shapeId: shapeIdFor(part.id, 'base'), x: at.x, y: at.y, z: 0, swap: {} })
  }
  const layer: RigPartLayer = {
    id: opts.layerId,
    name: opts.name ?? '부위',
    visible: true,
    kind: 'rig-part',
    parts,
    shapes,
    frames: { [opts.frameId]: placements },
    skeleton,
    ...(files.guides && { guides: files.guides })
  }
  const colors = Object.values(rig.symbols).filter((c): c is string => c !== null)
  return { layer, moves: rig.edits, colors }
}

/**
 * The run-folder files of a 06 rig layer: `rig.json` and `parts/<part>.json` from the shapes placed in one cut
 * (the setup cut). The base picture is written by the caller as `base.png`.
 */
export async function writeRigFolder(
  doc: PixelDocument,
  layer: RigPartLayer,
  ctx: MethodContext,
  opts: { char: string; frameId: string; moves: RigCellMove[]; base?: string }
): Promise<RigFolderFiles> {
  const skeleton = layer.skeleton
  if (!skeleton) throw new Error('관절이 없어 리그 폴더를 쓸 수 없습니다')
  const symbols = paletteSymbols(doc.palette)
  const placed = new Map((layer.frames[opts.frameId] ?? []).map((p) => [p.partId, p]))
  const shapes = new Map(layer.shapes.map((s) => [s.id, s]))
  const parts: Record<string, RigFolderPart> = {}
  for (const part of layer.parts) {
    const placement = placed.get(part.id)
    if (!placement) continue
    const shape = shapes.get(placement.shapeId)
    if (!shape) throw new Error(`부위 ${part.id}의 모양 ${placement.shapeId}가 없습니다`)
    parts[part.id] = { at: [placement.x, placement.y], rows: imageToRows(decodePng(await ctx.blobs.get(shape.image)), symbols, `부위 ${part.id}`),
      ...(shape.dither?.length ? { dither: shape.dither.map(xy) } : {}) }
  }
  const thickness: Record<string, number> = {}
  for (const part of layer.parts) {
    if (part.thickness !== undefined) thickness[part.id] = part.thickness
  }
  const rig: RigFolderJson = {
    version: 1,
    char: opts.char,
    body: skeleton.body,
    canvas: [doc.width, doc.height],
    ground_y: skeleton.groundY,
    height: skeleton.height,
    bones: skeleton.bones.map((b) => ({ name: b.id, parent: b.parent, pivot: xy(b.pivot), radius: b.radius, part: b.partId, ...(b.side ? { side: b.side } : {}) })),
    ik: Object.fromEntries(Object.entries(skeleton.ik).map(([name, c]) => [name, { bones: c.bones, end: xy(c.end), bend: c.bend }])),
    slots: folderSlots(layer, new Set(Object.keys(parts))),
    tips: xyMap(skeleton.tips),
    rest: skeleton.rest ? { pivots: xyMap(skeleton.rest.pivots), ends: xyMap(skeleton.rest.ends) } : null,
    ...(Object.keys(thickness).length > 0 ? { thickness } : {}),
    edits: opts.moves,
    symbols,
    base: opts.base ?? 'base.png'
  }
  return { rig, parts, ...(layer.guides && { guides: layer.guides }) }
}

/** The `rig.json` slot names in order, hidden slots included: the ranks the rig build counts a plan's depth order in. */
export function rigSlotIds(layer: RigPartLayer): string[] {
  return folderSlots(layer, new Set()).map((slot) => slot.name)
}

/**
 * `rig.json` slots: the parts in their order, with the 05 slots that have no part yet (hidden) kept after the slot
 * they followed in 05.
 */
function folderSlots(layer: RigPartLayer, written: Set<string>): RigFolderJson['slots'] {
  const out: RigFolderJson['slots'] = layer.parts.map((part) => ({
    name: part.id,
    bone: part.joint ?? part.id,
    part: written.has(part.id) ? part.id : null,
    bones: part.bones ?? [part.joint ?? part.id],
    ...(part.role === 'fx' ? { fx: true } : {})
  }))
  const slots = layer.skeleton?.slots ?? []
  slots.forEach((slot, i) => {
    if (out.some((s) => s.name === slot.id)) return
    const before = slots.slice(0, i).reverse().find((s) => out.some((o) => o.name === s.id))
    const at = before ? out.findIndex((o) => o.name === before.id) + 1 : 0
    out.splice(at, 0, { name: slot.id, bone: slot.bone, part: null, bones: slot.bones, ...(slot.fx ? { fx: true } : {}) })
  })
  return out
}

// ── partrig 자료 ────────────────────────────────────────────

export interface PartrigFolder {
  parts: PartrigPartsJson
  variants: PartrigVariantJson[]
  motions: PartrigMotionJson[]
  colors: PartrigColorsJson | null
}

/** Symbol → colour through partrig meanings (`outline`, `stone.2`, `transparent`, or a plain `#rrggbb`). */
export function partrigSymbolColors(symbols: Record<string, string>, ramps: Record<string, string[]>, outline: string | null): Record<string, string | null> {
  const out: Record<string, string | null> = {}
  for (const [symbol, meaning] of Object.entries(symbols)) {
    if (meaning === 'transparent') {
      out[symbol] = null
      continue
    }
    if (isHexColor(meaning)) {
      out[symbol] = meaning
      continue
    }
    if (meaning === 'outline') {
      if (!outline) throw new Error(`기호 ${symbol}: 외곽선 색이 정해지지 않았습니다`)
      out[symbol] = outline
      continue
    }
    const match = /^(.+)\.(\d+)$/.exec(meaning)
    const color = match ? ramps[match[1]]?.[Number(match[2])] : undefined
    if (!color || !isHexColor(color)) throw new Error(`기호 ${symbol}: 램프 색 ${meaning}가 없습니다`)
    out[symbol] = color
  }
  return out
}

/** One partrig variant as a shape. `childByAttach` maps the variant's anchor names to child part ids. */
export async function variantToShape(
  variant: PartrigVariantJson,
  colors: Record<string, string | null>,
  childByAttach: Map<string, string>,
  ctx: MethodContext
): Promise<RigShape> {
  const what = `${variant.part}.${variant.variant}`
  if (!variant.rows) throw new Error(`${partLabel(variant.part)}의 모양 ${variant.variant}: 칸 줄(rows)도 복제할 모양(from)도 없습니다`)
  const image = rowsToImage(variant.rows, colors, what)
  const anchors: Record<string, Point> = {}
  for (const [attach, at] of Object.entries(variant.anchors ?? {})) anchors[childByAttach.get(attach) ?? attach] = pt(at)
  return {
    id: shapeIdFor(variant.part, variant.variant),
    partId: variant.part,
    name: variant.variant,
    image: await ctx.blobs.put(encodePng(image), 'png'),
    pivot: pt(variant.ref ?? [0, 0]),
    anchors,
    angle: variant.angle ?? angleFromVariant(variant.variant),
    ...(variant.dither?.length ? { dither: variant.dither.map(pt) } : {})
  }
}

/**
 * A `remap` colour as a symbol, the way partrig reads it: a symbol itself, `.`, a meaning (`stone.2`, `outline`)
 * or a `#rrggbb` colour (`colors` gives each symbol's colour).
 */
function remapSymbol(ref: string, symbols: Record<string, string>, colors?: Record<string, string | null>): string | null {
  if (ref === '.' || Object.hasOwn(symbols, ref)) return ref
  const byMeaning = Object.entries(symbols).find(([, meaning]) => meaning === ref)
  if (byMeaning) return byMeaning[0]
  if (!isHexColor(ref)) return null
  const lower = ref.toLowerCase()
  return Object.entries(symbols).find(([symbol, meaning]) => meaning.toLowerCase() === lower || colors?.[symbol]?.toLowerCase() === lower)?.[0] ?? null
}

/**
 * Copies (`from`) become plain variants, in the order partrig builds them: every variant with rows, then the copies
 * in file order (a copy may copy an earlier copy). A copy takes the source's rows, its `ref` and `anchors` when the
 * copy has none, then `remap`. Rows a copy also carries must match.
 */
export function resolveCopies(variants: PartrigVariantJson[], symbols: Record<string, string>, colors?: Record<string, string | null>): PartrigVariantJson[] {
  const done = new Map<string, PartrigVariantJson>()
  for (const v of variants) {
    if (!v.from) done.set(shapeIdFor(v.part, v.variant), v)
  }
  for (const v of variants) {
    if (!v.from) continue
    const what = `${partLabel(v.part)}의 모양 ${v.variant}`
    const dot = v.from.lastIndexOf('.')
    const source = done.get(dot < 0 ? shapeIdFor(v.part, v.from) : v.from)
    if (!source?.rows) throw new Error(`${what}: 복제할 모양 ${v.from}가 앞에 없습니다`)
    const map = new Map<string, string>()
    for (const entry of v.remap ?? []) {
      const from = remapSymbol(entry.from, symbols, colors)
      const to = remapSymbol(entry.to, symbols, colors)
      if (!from || !to) throw new Error(`${what}: 색 바꾸기 ${entry.from} → ${entry.to}의 ${from ? entry.to : entry.from}가 parts.json 기호 표에 없습니다`)
      map.set(from, to)
    }
    const rows = source.rows.map((row) => [...row].map((c) => map.get(c) ?? c).join(''))
    if (v.rows && v.rows.join('\n') !== rows.join('\n')) throw new Error(`${what}: 칸 줄이 ${v.from}에서 복제한 결과와 다릅니다`)
    done.set(shapeIdFor(v.part, v.variant), { ...v, rows, ref: v.ref ?? source.ref, anchors: v.anchors ?? source.anchors })
  }
  return variants.map((v) => done.get(shapeIdFor(v.part, v.variant)) ?? v)
}

/** Anchor name on the parent → child part id (a layer's `attach` names its anchor on the parent). */
export function attachMap(parts: PartrigPartsJson): Map<string, string> {
  return new Map(parts.layers.map((l) => [l.attach ?? l.part, l.part]))
}

/** One motion frame's parts as placements. `shapeIdOf` finds the shape for a variant name. */
export function framePlacements(
  frame: PartrigMotionJson['frames'][number],
  shapeIdOf: (partId: string, variant: string) => string
): RigPlacement[] {
  return frame.parts.map((p) => {
    const placement: RigPlacement = { partId: p.part, shapeId: shapeIdOf(p.part, p.variant), x: p.pos[0], y: p.pos[1], z: p.z, swap: {} }
    if (typeof p.anchor === 'string') placement.offset = pt(p.offset)
    return placement
  })
}

/** Ramps in the colors file's material order, then any it left out. */
export function rampsFromColors(colors: PartrigColorsJson): Ramp[] {
  const names = [...colors.material_order.filter((n) => colors.ramps[n]), ...Object.keys(colors.ramps).filter((n) => !colors.material_order.includes(n))]
  return names.map((name) => ({ name, colors: colors.ramps[name] }))
}

/**
 * A partrig data folder as a `rig-part` layer with one cut per motion frame, plus the frames, one tag per motion
 * and the ramps. A part's anchor is where its setup shape sits on its parent in the first frame that shows it.
 */
export async function readPartrig(
  folder: PartrigFolder,
  ctx: MethodContext,
  opts: { layerId: string; newFrameId: () => string; name?: string }
): Promise<{ layer: RigPartLayer; frames: Frame[]; tags: FrameTag[]; ramps: Ramp[]; colors: string[] }> {
  const { parts: partsJson } = folder
  const rampsByName = folder.colors?.ramps ?? {}
  const symbolColors = partrigSymbolColors(partsJson.symbols, rampsByName, folder.colors?.outline ?? null)
  const order = [...partsJson.layers].sort((a, b) => a.layer - b.layer)
  const shapes: RigShape[] = []
  for (const variant of resolveCopies(folder.variants, partsJson.symbols, symbolColors)) {
    const children = new Map(order.filter(({ parent }) => parent === variant.part).map((l) => [l.attach ?? l.part, l.part]))
    shapes.push(await variantToShape(variant, symbolColors, children, ctx))
  }
  const shapeIds = new Set(shapes.map((s) => s.id))
  const shapeIdOf = (partId: string, variant: string): string => {
    const id = shapeIdFor(partId, variant)
    if (!shapeIds.has(id)) throw new Error(`partrig: 동작이 없는 모양 ${id}를 씁니다`)
    return id
  }
  const frames: Frame[] = []
  const tags: FrameTag[] = []
  const placements: Record<string, RigPlacement[]> = {}
  for (const motion of folder.motions) {
    const ids = motion.frames.map(() => opts.newFrameId())
    motion.frames.forEach((frame, i) => {
      frames.push({ id: ids[i], durationMs: Math.max(1, frame.ms) })
      placements[ids[i]] = framePlacements(frame, shapeIdOf)
    })
    if (ids.length === 0) continue
    const direction = TAG_DIRECTIONS.find((d) => d === motion.direction) ?? 'forward'
    // Old partrig motions leave out direction and repeat: forward, looping (repeat 0), as partrig itself builds them.
    tags.push({ name: motion.tag, from: ids[0], to: ids[ids.length - 1], direction, repeat: motion.repeat ?? 0 })
  }
  const anchorOf = (partId: string, baseShape: string): Point => {
    const shapeById = new Map(shapes.map((s) => [s.id, s]))
    const all = Object.values(placements).flat().filter((p) => p.partId === partId)
    const placed = all.find((p) => p.shapeId === baseShape) ?? all[0]
    if (!placed) return { x: 0, y: 0 }
    const pivot = shapeById.get(placed.shapeId)?.pivot ?? { x: 0, y: 0 }
    return { x: placed.x + pivot.x, y: placed.y + pivot.y }
  }
  const parts: RigPart[] = order.map((l) => {
    const baseShape = shapeIdFor(l.part, l.base_variant)
    const anchor = anchorOf(l.part, baseShape)
    const part: RigPart = { id: l.part, name: partLabel(l.part), parent: l.parent, anchor, pivot: anchor, role: l.kind ?? roleOf(l.part, false), baseShape }
    const ramps = l.ramps ?? folder.colors?.parts[l.part]
    if (ramps) part.ramps = ramps
    return part
  })
  const layer: RigPartLayer = { id: opts.layerId, name: opts.name ?? '부위', visible: true, kind: 'rig-part', parts, shapes, frames: placements }
  const ramps = folder.colors ? rampsFromColors(folder.colors) : []
  const colors = [...new Set(Object.values(symbolColors).filter((c): c is string => c !== null))]
  return { layer, frames, tags, ramps, colors }
}

/** Symbol → partrig meaning for a palette: a ramp step when the colour is in a ramp, else the colour itself. */
export function partrigMeanings(palette: string[], ramps: Ramp[]): Record<string, string> {
  const symbols = paletteSymbols(palette)
  const meanings: Record<string, string> = { '.': 'transparent' }
  for (const [symbol, color] of Object.entries(symbols)) {
    if (color === null) continue
    const ramp = ramps.find((r) => r.colors.includes(color))
    meanings[symbol] = ramp ? `${ramp.name}.${ramp.colors.indexOf(color)}` : color
  }
  return meanings
}

/**
 * The shapes of a rig layer as partrig data (`shapes/` in a rig-motion run folder): what `build` turns and reuses.
 * Every shape is written, with its angle, so Python can tell which angles already exist.
 */
export async function writePartrig(
  doc: PixelDocument,
  layer: RigPartLayer,
  ctx: MethodContext,
  opts: { char: string; facing?: 'right' | 'left' }
): Promise<{ parts: PartrigPartsJson; variants: PartrigVariantJson[] }> {
  const symbols = paletteSymbols(doc.palette)
  const variants: PartrigVariantJson[] = []
  const sizes = new Map<string, Xy>()
  for (const shape of layer.shapes) {
    const image = decodePng(await ctx.blobs.get(shape.image))
    const size: Xy = [image.width, image.height]
    sizes.set(shape.id, size)
    variants.push({
      part: shape.partId,
      variant: variantOf(shape),
      tile_size: size,
      ref: shape.pivot ? xy(shape.pivot) : [0, 0],
      anchors: xyMap(shape.anchors ?? {}),
      rows: imageToRows(image, symbols, `모양 ${shape.id}`),
      angle: shape.angle ?? null,
      ...(shape.dither?.length ? { dither: shape.dither.map(xy) } : {}),
      ...(shape.short ? { turns: true } : {})
    })
  }
  const ground = layer.skeleton?.groundY ?? doc.height - 1
  const parts: PartrigPartsJson = {
    char: opts.char,
    canvas: [doc.width, doc.height],
    ground_y: ground,
    facing: opts.facing ?? 'right',
    symbols: partrigMeanings(doc.palette, doc.ramps ?? []),
    layers: layer.parts.map((part, i) => {
      const own = layer.shapes.filter((s) => s.partId === part.id)
      const base = own.find((s) => s.id === part.baseShape) ?? own[0]
      return {
        layer: i + 1,
        part: part.id,
        tile_size: base ? sizes.get(base.id) ?? [1, 1] : [1, 1],
        parent: part.parent,
        attach: part.parent === null ? null : part.id,
        kind: part.role ?? 'body',
        base_variant: base ? variantOf(base) : 'base',
        variants: own.map(variantOf),
        ...(part.ramps ? { ramps: part.ramps } : {})
      }
    })
  }
  return { parts, variants }
}

/** `poses.json` for a rig motion: the whole plan, one entry per cut with the cut's id, time and pose label. */
export function writePoses(tag: string, plan: RigMotionPlan, cuts: { id: string; ms: number; note?: string }[]): RigPosesJson {
  if (plan.poses.length !== cuts.length || plan.cuts.length !== cuts.length) throw new Error(`자세 ${plan.poses.length}개와 컷 ${cuts.length}개의 수가 다릅니다`)
  const hitFrame = plan.hit ? cuts.findIndex((c) => c.id === plan.hit?.cutId) + 1 : 0
  if (plan.hit && hitFrame === 0) throw new Error(`타격 컷 ${plan.hit.cutId}가 동작에 없습니다`)
  return {
    tag,
    loop: plan.loop,
    ...(plan.reconstructed ? { reconstructed: true } : {}),
    ...(plan.ground === 'none' ? { ground: 'none' as const } : {}),
    ...(plan.slide?.length ? { slide: plan.slide } : {}),
    ...(plan.support ? { support: plan.support } : {}),
    ...(plan.travel !== 0 ? { travel: plan.travel } : {}),
    ...(plan.hit ? { hit: { frame: hitFrame, chain: plan.hit.chain } } : {}),
    poses: cuts.map((cut, i) => {
      const pose = plan.poses[i]
      const extra = plan.cuts[i]
      return {
        frame: i + 1,
        cut: cut.id,
        ms: cut.ms,
        ...(cut.note ? { note: cut.note } : {}),
        ...(extra.air ? { air: true } : {}),
        ...(extra.turn ? { turn: true } : {}),
        ...(extra.wheelPatterns ? { wheelPatterns: extra.wheelPatterns } : {}),
        ...(extra.hand !== undefined ? { hand: extra.hand } : {}),
        rot: pose.rot,
        world: pose.world,
        move: xyMap(pose.move),
        ik: xyMap(pose.ik),
        attach: pose.attach,
        order: pose.order,
        ...(pose.fixedParts?.length ? { fixedParts: pose.fixedParts } : {})
      }
    })
  }
}

/**
 * A cut's pose for the `turn` run (rig.json names, points as [x, y]). Shapes swapped in by `attach` are not in the
 * 06 parts the turn draws from, so only hiding (null) is kept; the turned picture uses the 06 base shapes.
 */
export function turnPoseJson(pose: RigPose | null): Record<string, Record<string, JsonValue>> {
  if (!pose) return {}
  return {
    rot: pose.rot,
    world: pose.world,
    move: xyMap(pose.move),
    ik: xyMap(pose.ik),
    attach: Object.fromEntries(Object.entries(pose.attach).filter(([, id]) => id === null)),
    order: pose.order
  }
}

/** A `poses.json` entry back as a pose (game-workbench plans name only what they change). */
export function poseFromJson(entry: Partial<RigPosesJson['poses'][number]>): RigMotionPlan['poses'][number] {
  return {
    rot: entry.rot ?? {},
    world: entry.world ?? {},
    move: pointMap(entry.move ?? {}),
    ik: pointMap(entry.ik ?? {}),
    attach: entry.attach ?? {},
    order: entry.order ?? {},
    ...(entry.fixedParts?.length ? { fixedParts: entry.fixedParts } : {})
  }
}
