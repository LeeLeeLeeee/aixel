import { randomUUID } from 'node:crypto'
import type { BlobRef } from '../../blobs'
import type { EditChange, ValueChange } from '../../edits'
import { canonicalJson } from '../../hash'
import type { JsonValue } from '../../../shared/json'
import type { MethodContext } from '../../method'
import { decodePng, type Rgba } from '../../png'
import { currentCutCleanup, cutCleanupSource } from './render'
import { isLegacyGroundShadow } from './document'
import type { Cel, DirectionSet, Frame, FrameTag, Layer, PixelDocument, RigPartLayer, RigCutCleanup, Point, RigPlacement, RigPose, RigShape } from './document'

/** A rig layer's share of one cut: its placements and the pose it was built from. */
interface RigCut {
  cleanup?: RigCutCleanup
  placements: RigPlacement[] | null
  pose: RigPose | null
  /** Whether the cut must be built again (`needsRebuild`); left out keeps the mark as it is. */
  stale?: boolean
}

/**
 * Builders for frame (cut) and motion tag edits (plan 6-1). A frame's `id` is its cut ID: it never changes when
 * frames are added, moved or deleted, so cels, rig placements, tags, redo requests and AI tools keep pointing
 * at the same cut. Each builder returns the changes of one edit bundle as `value` changes, so undo, redo and
 * the hash checks are the ones every edit uses.
 */

export const MIN_DURATION_MS = 1
export const MAX_DURATION_MS = 60000
const DEFAULT_DURATION_MS = 100

const json = (value: unknown): JsonValue => structuredClone(value) as JsonValue
const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b)

export function newCutId(): string {
  return randomUUID()
}

export function cutIndex(doc: PixelDocument, frameId: string): number {
  const i = doc.frames.findIndex((f) => f.id === frameId)
  if (i < 0) throw new Error(`없는 컷: ${frameId}`)
  return i
}

/** Names of the motion tags a cut belongs to, in tag order. */
export function tagsOf(doc: PixelDocument, frameId: string): string[] {
  const at = cutIndex(doc, frameId)
  return tagRanges(doc).filter((r) => r.start <= at && at <= r.end).map((r) => r.tag.name)
}

function checkDuration(ms: number): void {
  if (!Number.isInteger(ms) || ms < MIN_DURATION_MS || ms > MAX_DURATION_MS) {
    throw new Error(`컷 시간은 ${MIN_DURATION_MS}–${MAX_DURATION_MS}ms 정수입니다: ${ms}`)
  }
}

interface TagRange {
  tag: FrameTag
  start: number
  end: number
}

function tagRanges(doc: PixelDocument): TagRange[] {
  return doc.tags.map((tag) => ({ tag, start: cutIndex(doc, tag.from), end: cutIndex(doc, tag.to) }))
}

/** Tags back from position ranges over `frames`; a range with no frame left drops its tag. */
function tagsFrom(frames: Frame[], ranges: TagRange[]): FrameTag[] {
  return ranges
    .filter((r) => r.start <= r.end && r.start >= 0 && r.end < frames.length)
    .map((r) => ({ ...r.tag, from: frames[r.start].id, to: frames[r.end].id }))
}

/** The `value` changes that turn `doc` into one with these lists; lists that stay the same are left out. */
function listChanges(doc: PixelDocument, next: { frames?: Frame[]; tags?: FrameTag[]; layers?: Layer[]; directions?: DirectionSet }): ValueChange[] {
  const out: ValueChange[] = []
  for (const key of ['frames', 'tags', 'layers', 'directions'] as const) {
    const after = next[key]
    if (after === undefined || same(doc[key], after)) continue
    out.push({ type: 'value', path: [key], before: json(doc[key] ?? null), after: json(after) })
  }
  return out
}

/** Directions without a deleted cut: its direction is no longer drawn, and flips onto it go too. */
function directionsWithout(doc: PixelDocument, frameId: string): DirectionSet | undefined {
  const set = doc.directions
  if (!set) return undefined
  const gone = Object.entries(set.drawn).filter(([, cut]) => cut === frameId).map(([d]) => d)
  if (gone.length === 0) return undefined
  const drawn = Object.fromEntries(Object.entries(set.drawn).filter(([d]) => !gone.includes(d)))
  const flip = Object.fromEntries(Object.entries(set.flip).filter(([, to]) => to === undefined || !gone.includes(to)))
  const { placements, ...rest } = set
  const remaining = Object.fromEntries(Object.entries(placements ?? {}).filter(([d]) => !gone.includes(d)))
  return { ...rest, drawn, flip, ...(Object.keys(remaining).length && { placements: remaining }) }
}

/** A cut put inside a tag (after its first cut, up to its last) joins it; one put before the tag or right after its end does not. */
function rangesAfterInsert(ranges: TagRange[], at: number): TagRange[] {
  return ranges.map((r) => {
    if (at <= r.start) return { ...r, start: r.start + 1, end: r.end + 1 }
    if (at <= r.end) return { ...r, end: r.end + 1 }
    return r
  })
}

function rangesAfterDelete(ranges: TagRange[], at: number): TagRange[] {
  return ranges.map((r) => {
    if (r.end < at) return r
    if (r.start > at) return { ...r, start: r.start - 1, end: r.end - 1 }
    return { ...r, end: r.end - 1 }
  })
}

function withCut(layers: Layer[], frameId: string, cels: Map<string, Cel | null>, rig: Map<string, RigCut>): Layer[] {
  return layers.map((layer) => {
    if (layer.kind === 'pixel' || layer.kind === 'fx') {
      if (!cels.has(layer.id)) return layer
      const next = { ...layer.cels }
      const cel = cels.get(layer.id) ?? null
      if (cel === null) delete next[frameId]
      else next[frameId] = cel
      return { ...layer, cels: next }
    }
    if (layer.kind === 'rig-part') {
      const cut = rig.get(layer.id)
      if (!cut) return layer
      const next = { ...layer.frames }
      if (cut.placements === null) delete next[frameId]
      else next[frameId] = cut.placements
      const out = { ...layer, frames: next }
      if (cut.cleanup || out.cutCleanup?.[frameId]) {
        const cleanup = { ...out.cutCleanup }
        if (cut.cleanup) cleanup[frameId] = cut.cleanup
        else delete cleanup[frameId]
        if (Object.keys(cleanup).length) out.cutCleanup = cleanup
        else delete out.cutCleanup
      }
      const stale = cut.placements === null ? false : cut.stale
      if (stale === false && out.needsRebuild?.includes(frameId)) out.needsRebuild = out.needsRebuild.filter((id) => id !== frameId)
      if (stale === true && !out.needsRebuild?.includes(frameId)) out.needsRebuild = [...(out.needsRebuild ?? []), frameId]
      if (!layer.poses && cut.pose === null) return out
      const poses = { ...layer.poses }
      if (cut.pose === null) delete poses[frameId]
      else poses[frameId] = cut.pose
      return { ...out, poses }
    }
    return layer
  })
}

/** What one cut holds in every layer: cels and rig placements by layer id (null where it has none). */
function cutContent(doc: PixelDocument, frameId: string): { cels: Map<string, Cel | null>; rig: Map<string, RigCut> } {
  const cels = new Map<string, Cel | null>()
  const rig = new Map<string, RigCut>()
  for (const layer of doc.layers) {
    if (layer.kind === 'pixel' || layer.kind === 'fx') cels.set(layer.id, layer.cels[frameId] ?? null)
    if (layer.kind === 'rig-part') {
      rig.set(layer.id, { placements: layer.frames[frameId] ?? null, pose: layer.poses?.[frameId] ?? null, cleanup: layer.cutCleanup?.[frameId], stale: layer.needsRebuild?.includes(frameId) ?? false })
    }
  }
  return { cels, rig }
}

export interface NewCel {
  image: BlobRef
  x: number
  y: number
  z?: number
}

/**
 * A new cut at `at` (end when left out). `cels` puts pictures in drawn layers (put the PNG in the blob store
 * first). The time is the cut before it, or the first cut's, when not given.
 */
export function addFrame(doc: PixelDocument, opts: { at?: number; durationMs?: number; cels?: Record<string, NewCel>; id?: string } = {}): { changes: EditChange[]; frameId: string } {
  const at = opts.at ?? doc.frames.length
  if (!Number.isInteger(at) || at < 0 || at > doc.frames.length) throw new Error(`컷을 넣을 자리가 올바르지 않습니다: ${at}`)
  const durationMs = opts.durationMs ?? doc.frames[at - 1]?.durationMs ?? doc.frames[0]?.durationMs ?? DEFAULT_DURATION_MS
  checkDuration(durationMs)
  const frameId = opts.id ?? newCutId()
  if (doc.frames.some((f) => f.id === frameId)) throw new Error(`이미 있는 컷 ID입니다: ${frameId}`)
  const cels = new Map<string, Cel | null>()
  for (const [layerId, cel] of Object.entries(opts.cels ?? {})) {
    const layer = doc.layers.find((l) => l.id === layerId)
    if (!layer) throw new Error(`없는 레이어: ${layerId}`)
    if (layer.kind !== 'pixel' && layer.kind !== 'fx') throw new Error(`${layer.name}은(는) 컷 그림을 담는 레이어가 아닙니다`)
    cels.set(layerId, { image: { hash: cel.image.hash, ext: cel.image.ext }, x: cel.x, y: cel.y, z: cel.z ?? 0 })
  }
  const frames = [...doc.frames.slice(0, at), { id: frameId, durationMs }, ...doc.frames.slice(at)]
  const tags = tagsFrom(frames, rangesAfterInsert(tagRanges(doc), at))
  const layers = withCut(doc.layers, frameId, cels, new Map())
  return { changes: listChanges(doc, { frames, tags, layers }), frameId }
}

/** A copy of a cut right after it (or at `at`): the same pictures, rig placements, pose and time, a new cut ID.
 * The copy gets no direction: each direction is one cut. */
export function duplicateFrame(doc: PixelDocument, frameId: string, at?: number): { changes: EditChange[]; frameId: string } {
  const source = cutIndex(doc, frameId)
  const place = at ?? source + 1
  if (!Number.isInteger(place) || place < 0 || place > doc.frames.length) throw new Error(`컷을 넣을 자리가 올바르지 않습니다: ${place}`)
  const copyId = newCutId()
  const frames = [...doc.frames.slice(0, place), { id: copyId, durationMs: doc.frames[source].durationMs }, ...doc.frames.slice(place)]
  const tags = tagsFrom(frames, rangesAfterInsert(tagRanges(doc), place))
  const content = cutContent(doc, frameId)
  const layers = withCut(doc.layers, copyId, content.cels, content.rig)
  return { changes: listChanges(doc, { frames, tags, layers }), frameId: copyId }
}

/** Append only the interior in reverse, keeping both turning points single on a loop. */
export function appendReturnCuts(doc: PixelDocument, name: string): EditChange[] {
  const index = tagIndex(doc, name)
  const tag = doc.tags[index]
  const start = cutIndex(doc, tag.from)
  const end = cutIndex(doc, tag.to)
  if (end - start < 2) throw new Error('돌아오는 컷을 붙이려면 구간에 3컷 이상 필요합니다.')
  let layers = doc.layers
  const copies = doc.frames.slice(start + 1, end).reverse().map(({ id, durationMs }) => {
    const copy = newCutId()
    const content = cutContent(doc, id)
    layers = withCut(layers, copy, content.cels, content.rig)
    return { id: copy, durationMs }
  })
  const frames = [...doc.frames.slice(0, end + 1), ...copies, ...doc.frames.slice(end + 1)]
  const tags = [...doc.tags]
  tags[index] = { ...tag, to: copies[copies.length - 1].id }
  return listChanges(doc, { frames, layers, tags })
}

/** Deletes a cut with its cels and rig placements. Tags shrink; a tag with no cut left goes. The last cut stays. */
export function deleteFrame(doc: PixelDocument, frameId: string): ValueChange[] {
  const at = cutIndex(doc, frameId)
  if (doc.frames.length === 1) throw new Error('마지막 한 컷은 지울 수 없습니다')
  const frames = doc.frames.filter((f) => f.id !== frameId)
  const tags = tagsFrom(frames, rangesAfterDelete(tagRanges(doc), at))
  const empty = cutContent(doc, frameId)
  const cels = new Map([...empty.cels.keys()].map((id) => [id, null]))
  const rig = new Map([...empty.rig.keys()].map((id): [string, RigCut] => [id, { placements: null, pose: null }]))
  return listChanges(doc, { frames, tags, layers: withCut(doc.layers, frameId, cels, rig), directions: directionsWithout(doc, frameId) })
}

/** Moves a cut to `toIndex` (its place after the move). Tags keep their places, so the cuts inside follow the order. */
export function moveFrame(doc: PixelDocument, frameId: string, toIndex: number): EditChange[] {
  const from = cutIndex(doc, frameId)
  if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= doc.frames.length) throw new Error(`컷을 옮길 자리가 올바르지 않습니다: ${toIndex}`)
  if (from === toIndex) return []
  const frames = doc.frames.filter((f) => f.id !== frameId)
  frames.splice(toIndex, 0, doc.frames[from])
  return listChanges(doc, { frames, tags: tagsFrom(frames, tagRanges(doc)) })
}

/** Moves authored content for one cut without changing shared shapes, its source pose or the canvas. */
export async function translateFrame(doc: PixelDocument, ctx: MethodContext, frameId: string, dx: number, dy: number, moveRig: boolean): Promise<ValueChange[]> {
  cutIndex(doc, frameId)
  const { width, height } = doc
  if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy)) {
    throw new Error('가로·세로 이동을 저장할 수 있는 정수로 입력해 주세요.')
  }
  if (!dx && !dy) return []
  const shifted = ({ x, y }: Point): Point => {
    const next = { x: x + dx, y: y + dy }
    if (!Number.isSafeInteger(next.x) || !Number.isSafeInteger(next.y)) throw new Error('옮긴 그림의 좌표를 저장할 수 없습니다.')
    return next
  }
  const inside = (x: number, y: number): boolean => x >= 0 && x < width && y >= 0 && y < height
  const check = (x: number, y: number): void => {
    if (inside(x, y) && !inside(x + dx, y + dy)) throw new Error('그림이 캔버스 밖으로 잘립니다. 이동 거리를 줄여 주세요.')
  }
  const images = new Map<string, Rgba>()
  const checkImage = async (ref: BlobRef, x: number, y: number): Promise<void> => {
    let image = images.get(ref.hash)
    if (!image) {
      image = decodePng(await ctx.blobs.get(ref))
      images.set(ref.hash, image)
    }
    if (inside(x + dx, y + dy) && inside(x + dx + image.width - 1, y + dy + image.height - 1)) return
    for (let row = Math.max(0, -y); row < Math.min(image.height, height - y); row++) {
      for (let col = Math.max(0, -x); col < Math.min(image.width, width - x); col++) {
        if (image.data[(row * image.width + col) * 4 + 3]) check(x + col, y + row)
      }
    }
  }
  const changes: ValueChange[] = []
  for (const [index, layer] of doc.layers.entries()) {
    if (layer.kind === 'pixel' || layer.kind === 'fx') {
      const cel = layer.cels[frameId]
      if (!cel || isLegacyGroundShadow(layer)) continue
      await checkImage(cel.image, cel.x, cel.y)
      changes.push({ type: 'value', path: ['layers', index, 'cels', frameId], before: json(cel), after: json({ ...cel, ...shifted(cel) }) })
      continue
    }
    if (layer.kind !== 'rig-part' || !moveRig || !layer.frames[frameId]?.length) continue
    const shapes = new Map(layer.shapes.map(({ id, image }) => [id, image]))
    const placements = layer.frames[frameId]
    for (const { shapeId, x, y } of placements) {
      const image = shapes.get(shapeId)
      if (image) await checkImage(image, x, y)
    }
    const moved = placements.map(p => ({ ...p, ...shifted(p) }))
    changes.push({ type: 'value', path: ['layers', index, 'frames', frameId], before: json(placements), after: json(moved) })
    const cleanup = currentCutCleanup(layer, frameId)
    if (!cleanup) continue
    const cells = cleanup.cells.map(cell => {
      if (cell.after !== null) check(cell.x, cell.y)
      return { ...cell, ...shifted(cell) }
    })
    const next = { ...layer, frames: { ...layer.frames, [frameId]: moved } }
    const after = { source: cutCleanupSource(next, frameId), cells }
    changes.push({ type: 'value', path: ['layers', index, 'cutCleanup', frameId], before: json(cleanup), after: json(after) })
  }
  return changes
}

export function setFrameDuration(doc: PixelDocument, frameId: string, ms: number): EditChange[] {
  return setFrameDurations(doc, { [frameId]: ms })
}

/** Several cut times in one bundle. All are checked before any is changed. */
export function setFrameDurations(doc: PixelDocument, durations: Record<string, number>): EditChange[] {
  const out: EditChange[] = []
  for (const [frameId, ms] of Object.entries(durations)) {
    const i = cutIndex(doc, frameId)
    checkDuration(ms)
    if (doc.frames[i].durationMs === ms) continue
    out.push({ type: 'value', path: ['frames', i, 'durationMs'], before: doc.frames[i].durationMs, after: ms })
  }
  return out
}

function tagIndex(doc: PixelDocument, name: string): number {
  const i = doc.tags.findIndex((t) => t.name === name)
  if (i < 0) throw new Error(`없는 동작: ${name}`)
  return i
}

function checkTagName(doc: PixelDocument, name: string, except?: number): string {
  const next = name.trim().normalize('NFC')
  if (!next) throw new Error('동작 이름이 비어 있습니다')
  if (/[/\\]|^\.|\.\./.test(next)) throw new Error(`파일 이름으로 쓸 수 없는 동작 이름입니다: ${next}`)
  if (doc.tags.some((t, i) => i !== except && t.name.normalize('NFC') === next)) throw new Error(`같은 이름의 동작이 이미 있습니다: ${next}`)
  return next
}

function checkRange(doc: PixelDocument, from: string, to: string): void {
  if (cutIndex(doc, from) > cutIndex(doc, to)) throw new Error('동작의 첫 컷이 끝 컷보다 뒤에 있습니다')
}

function checkRepeat(repeat: number): void {
  if (!Number.isInteger(repeat) || repeat < 0 || repeat > 65535) throw new Error(`반복 횟수는 0(끝없이)–65535 정수입니다: ${repeat}`)
}

function tagsChange(doc: PixelDocument, tags: FrameTag[]): EditChange[] {
  return listChanges(doc, { tags })
}

/** A motion over cuts `from`–`to`. `repeat` 0 repeats forever (the game's loop). The game plays it forward. */
export function addTag(doc: PixelDocument, tag: { name: string; from: string; to: string; repeat?: number }): EditChange[] {
  const name = checkTagName(doc, tag.name)
  checkRange(doc, tag.from, tag.to)
  const repeat = tag.repeat ?? 0
  checkRepeat(repeat)
  return tagsChange(doc, [...doc.tags, { name, from: tag.from, to: tag.to, direction: 'forward', repeat }])
}

/** Name, range and repeat of one motion at once, as one change. */
export function editTag(doc: PixelDocument, name: string, next: { name: string; from: string; to: string; repeat: number }): EditChange[] {
  const i = tagIndex(doc, name)
  const checked = checkTagName(doc, next.name, i)
  checkRange(doc, next.from, next.to)
  checkRepeat(next.repeat)
  return tagsChange(doc, doc.tags.map((t, j) => (j === i ? { ...t, name: checked, from: next.from, to: next.to, repeat: next.repeat } : t)))
}

export function deleteTag(doc: PixelDocument, name: string): EditChange[] {
  const i = tagIndex(doc, name)
  return tagsChange(doc, doc.tags.filter((_, j) => j !== i))
}

/**
 * One cut back to how `source` (a confirmed version) has it: cels in every drawn layer, rig placements and time.
 * Layers `source` lacks lose this cut's picture. Empty when the cut is already the same.
 */
export function restoreCut(doc: PixelDocument, source: PixelDocument, frameId: string): EditChange[] {
  const at = cutIndex(doc, frameId)
  const was = source.frames.find((f) => f.id === frameId)
  if (!was) throw new Error('이 컷은 견줄 판에 없어 되돌릴 수 없습니다')
  const now = cutContent(doc, frameId)
  const then = cutContent(source, frameId)
  const cels = new Map([...now.cels.keys()].map((id) => [id, then.cels.get(id) ?? null]))
  const rig = new Map([...now.rig.keys()].map((id): [string, RigCut] => {
    const cut = then.rig.get(id)
    if (!cut) return [id, { placements: null, pose: null }]
    return [id, { ...cut, placements: onShapesNow(doc, source, id, cut.placements), stale: cut.stale === true || builtOnOtherParts(doc, source, id, cut) }]
  }))
  const changes: EditChange[] = listChanges(doc, { layers: withCut(doc.layers, frameId, cels, rig) })
  if (doc.frames[at].durationMs !== was.durationMs) changes.push(...setFrameDuration(doc, frameId, was.durationMs))
  return changes
}

/**
 * W70b 리뷰 2: placements from `source` moved onto the shapes as they are in `doc`. A shape that grew since (외곽선
 * 그리기 adds a row or column on its top or left) has its picture moved inside it, and every cut's place moved back
 * by as much; a place taken from before would put the part that much off. `RigShape.grown` records that move apart
 * from point edits (리뷰2 1번: a moved pivot must not move the picture).
 */
function onShapesNow(doc: PixelDocument, source: PixelDocument, layerId: string, placements: RigPlacement[] | null): RigPlacement[] | null {
  if (!placements) return placements
  const now = doc.layers.find((l) => l.id === layerId && l.kind === 'rig-part')
  const then = source.layers.find((l) => l.id === layerId && l.kind === 'rig-part')
  if (now?.kind !== 'rig-part' || then?.kind !== 'rig-part') return placements
  return placements.map((p) => {
    const d = shapeShift(then.shapes.find((s) => s.id === p.shapeId), now.shapes.find((s) => s.id === p.shapeId))
    return d.x === 0 && d.y === 0 ? p : { ...p, x: p.x - d.x, y: p.y - d.y }
  })
}

function shapeShift(then: RigShape | undefined, now: RigShape | undefined): Point {
  if (!then || !now) return { x: 0, y: 0 }
  return { x: (now.grown?.x ?? 0) - (then.grown?.x ?? 0), y: (now.grown?.y ?? 0) - (then.grown?.y ?? 0) }
}

/**
 * W70b 리뷰 3: the shapes this cut shows that are not as `source` has them (painted, grown or new). A cut's own
 * restore does not take them back, since a shape is the part's and other cuts may show it too: `shared` says so.
 */
export function cutShapesChanged(doc: PixelDocument, source: PixelDocument, frameId: string): { part: string; shape: string; shared: boolean }[] {
  const out: { part: string; shape: string; shared: boolean }[] = []
  for (const layer of doc.layers) {
    if (layer.kind !== 'rig-part') continue
    const then = source.layers.find((l) => l.id === layer.id && l.kind === 'rig-part')
    const shapesThen = then?.kind === 'rig-part' ? then.shapes : []
    for (const p of layer.frames[frameId] ?? []) {
      const shape = layer.shapes.find((s) => s.id === p.shapeId)
      const was = shapesThen.find((s) => s.id === p.shapeId)
      if (!shape || (was && canonicalJson(shapeLook(was)) === canonicalJson(shapeLook(shape)))) continue
      if (out.some((o) => o.shape === shape.name && o.part === p.partId)) continue
      const shared = Object.entries(layer.frames).some(([id, list]) => id !== frameId && list.some((q) => q.shapeId === p.shapeId))
      out.push({ part: layer.parts.find((part) => part.id === p.partId)?.name ?? p.partId, shape: shape.name, shared })
    }
  }
  return out
}

/** What of a shape shows in a cut: its picture and where it sits on its part. */
const shapeLook = (s: RigShape): JsonValue => ({ image: s.image, pivot: s.pivot ?? null, anchors: s.anchors ?? null, dither: s.dither ?? null }) as unknown as JsonValue

/** A posed cut from `source` shows a part whose anchor, pivot, parent or order is not the same in `doc` now. */
function builtOnOtherParts(doc: PixelDocument, source: PixelDocument, layerId: string, cut: RigCut): boolean {
  if (!cut.pose || !cut.placements) return false
  const now = doc.layers.find((l) => l.id === layerId && l.kind === 'rig-part')
  const then = source.layers.find((l) => l.id === layerId && l.kind === 'rig-part')
  if (now?.kind !== 'rig-part' || then?.kind !== 'rig-part') return true
  return cut.placements.some((p) => partFit(now, p.partId) !== partFit(then, p.partId))
}

function partFit(layer: RigPartLayer, partId: string): string {
  const order = layer.parts.findIndex((p) => p.id === partId)
  const part = layer.parts[order]
  return part ? canonicalJson({ anchor: part.anchor, pivot: part.pivot, parent: part.parent, order } as unknown as JsonValue) : ''
}

/** What a cut is made of, comparable across documents: time, then every layer's cel and rig placements by id. */
function cutSignature(doc: PixelDocument, frameId: string): string {
  const frame = doc.frames.find((f) => f.id === frameId)
  const content = cutContent(doc, frameId)
  const cels = [...content.cels].filter(([, c]) => c !== null).sort(([a], [b]) => a.localeCompare(b))
  const rig = [...content.rig].filter(([, p]) => p.placements !== null || p.pose !== null).sort(([a], [b]) => a.localeCompare(b))
  return canonicalJson({ durationMs: frame?.durationMs ?? null, cels, rig } as unknown as JsonValue)
}

/** Which cuts differ between two documents of one asset: changed (picture or time), added, removed, and order. */
export function changedCuts(a: PixelDocument, b: PixelDocument): { changed: string[]; added: string[]; removed: string[]; reordered: boolean } {
  const before = new Set(a.frames.map((f) => f.id))
  const after = new Set(b.frames.map((f) => f.id))
  const common = b.frames.map((f) => f.id).filter((id) => before.has(id))
  const commonBefore = a.frames.map((f) => f.id).filter((id) => after.has(id))
  return {
    changed: common.filter((id) => cutSignature(a, id) !== cutSignature(b, id)),
    added: b.frames.map((f) => f.id).filter((id) => !before.has(id)),
    removed: a.frames.map((f) => f.id).filter((id) => !after.has(id)),
    reordered: common.join('\n') !== commonBefore.join('\n')
  }
}
