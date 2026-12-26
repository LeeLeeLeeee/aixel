import { randomUUID } from 'node:crypto'
import { EditRefusedError } from '../../draftErrors'
import type { EditChange } from '../../edits'
import { canonicalJson } from '../../hash'
import type { JsonValue } from '../../../shared/json'
import type { MethodContext } from '../../method'
import { blankImage, decodePng, encodePng, type Rgba } from '../../png'
import { isLegacyGroundShadow, type Cel, type CelOverdraw, type FxLayer, type Layer, type LayerKind, type PixelDocument, type PixelLayer } from './document'
import { keepDrawSlots, layerIndex, layersChange } from './docChanges'
import { layerListChanges } from './groupChanges'
import { BODY_KINDS, celDrawOrder, compareDrawOrder, PREVIEW_KINDS, renderFrame } from './render'
import type { Point } from './tools/grid'

/** Builders for changes that split, copy, join and lock drawn layers. Each returns the changes of one edit bundle. */

export type DrawnLayer = PixelLayer | FxLayer

export function isDrawnLayer(layer: Layer): layer is DrawnLayer {
  return (layer.kind === 'pixel' || layer.kind === 'fx') && !isLegacyGroundShadow(layer)
}

const lockWord = (layer: Layer): string => `「${layer.name}」 레이어 잠김 · 잠금 풀기 먼저`

function drawnLayerAt(doc: PixelDocument, layerId: string): DrawnLayer {
  const layer = doc.layers[layerIndex(doc, layerId)]
  if (!isDrawnLayer(layer)) throw new EditRefusedError('그림과 이펙트 레이어만 고칠 수 있습니다')
  return layer
}

/**
 * Whether an edit changes what a locked layer draws, told in the person's words. Cuts that go or come are the motion's
 * change, not the layer's; the rules for cells drawn again over another layer follow that other layer.
 */
export function lockedLayerWhy(before: PixelDocument, after: PixelDocument): string | null {
  const frames = new Set(after.frames.map(({ id }) => id))
  const pictures = (layer: Layer | undefined): string => layer && isDrawnLayer(layer)
    ? canonicalJson(before.frames.filter(({ id }) => frames.has(id)).map(({ id }) => {
      const { overdraw: _overdraw, ...cel } = layer.cels[id] ?? {}
      return cel
    }) as unknown as JsonValue) : ''
  const changed = before.layers.find((layer) => layer.locked && pictures(layer) !== pictures(after.layers.find(({ id }) => id === layer.id)))
  return changed ? lockWord(changed) : null
}

/** Why an AI may not draw these cuts whole: the new picture takes the place of every shown layer. Null when it may. */
function wholeCutWhy(doc: PixelDocument, cutIds: readonly string[]): string | null {
  for (const [at, { id }] of doc.frames.entries()) {
    if (!cutIds.includes(id)) continue
    const drawn = doc.layers.filter((layer) => isDrawnLayer(layer) && layer.visible && layer.cels[id])
    const locked = drawn.find((layer) => layer.locked)
    if (locked) return `${at + 1}번 컷 · ${lockWord(locked)}`
    if (drawn.length > 1) return `${at + 1}번 컷 그림이 레이어 ${drawn.length}장에 나뉘어 있어 다시 그리면 하나로 바뀝니다. 레이어를 합치거나, 남길 레이어를 숨긴 뒤 다시 그려 주세요.`
  }
  return null
}

export function refuseWholeCuts(doc: PixelDocument, cutIds: readonly string[]): void {
  const why = wholeCutWhy(doc, cutIds)
  if (why) throw new EditRefusedError(why)
}

/** A polished motion is received part by part: a layer that is no part, or a locked one, would refuse the AI's work at the end. */
export function refusePolishLayers(doc: PixelDocument, parts: PixelDocument): void {
  const layers = doc.layers.filter((layer) => layer.kind === 'pixel' && isDrawnLayer(layer))
  const extra = layers.find(({ id }) => !parts.layers.some((part) => part.id === id))
  if (extra) throw new EditRefusedError(`부위가 아닌 「${extra.name}」 레이어가 있어 다시 다듬을 수 없습니다. 부위 레이어와 합치거나 지운 뒤 다시 요청해 주세요.`)
  const locked = layers.find((layer) => layer.locked)
  if (locked) throw new EditRefusedError(lockWord(locked))
}

export function setLayerLocked(doc: PixelDocument, layerId: string, locked: boolean): EditChange[] {
  const layer = drawnLayerAt(doc, layerId)
  if (!!layer.locked === locked) return []
  return [layersChange(doc, doc.layers.map((item) => {
    if (item !== layer) return item
    const { locked: _locked, ...open } = layer
    return locked ? { ...open, locked: true } : open
  }))]
}

/** `added` right in front of `source` in every cut: the same slot, and later in the list. */
function putInFront(doc: PixelDocument, source: DrawnLayer, added: DrawnLayer, replaced: DrawnLayer = source): EditChange[] {
  const at = layerIndex(doc, source.id)
  const slot = at + (source.orderOffset ?? 0)
  const { orderOffset: _offset, ...rest } = added
  const placed = { ...rest, ...(slot === at + 1 ? {} : { orderOffset: slot - at - 1 }) } as DrawnLayer
  // What other layers draw again over the source, they draw again over the layer in front of it too.
  const others = doc.layers.map((layer): Layer => {
    if (layer.id === source.id) return replaced
    if (!isDrawnLayer(layer)) return layer
    const cels = Object.fromEntries(Object.entries(layer.cels).map(([id, cel]) => {
      const rules = placed.cels[id] ? cel.overdraw?.filter(({ layerId }) => layerId === source.id) ?? [] : []
      return [id, rules.length ? { ...cel, overdraw: [...cel.overdraw!, ...rules.map((rule) => ({ ...rule, layerId: placed.id }))] } : cel]
    }))
    return { ...layer, cels }
  })
  const after = [...others.slice(0, at + 1), placed, ...others.slice(at + 1)]
  return [layersChange(doc, keepDrawSlots(doc.layers, after))]
}

function newName(source: DrawnLayer, word: string, doc: PixelDocument): string {
  const names = new Set(doc.layers.map(({ name }) => name))
  const name = `${source.name} ${word}`
  for (let n = 2; ; n++) {
    const next = n === 2 ? name : `${name} ${n - 1}`
    if (!names.has(next)) return next
  }
}

/** Every cut of the layer again, in front of it. */
export function duplicateLayer(doc: PixelDocument, layerId: string): { changes: EditChange[]; layerId: string } {
  const source = drawnLayerAt(doc, layerId)
  const { locked: _locked, ...open } = structuredClone(source)
  const added = { ...open, id: randomUUID(), partOf: source.partOf ?? source.id, name: newName(source, '복사', doc) }
  return { changes: putInFront(doc, source, added), layerId: added.id }
}

export interface CutCells {
  frameId: string
  cells: readonly Point[]
}

/**
 * The chosen cells of each cut as one new layer in front of the one they were on. `keep`: they stay there as well. The
 * picture of every cut is the same either way.
 */
export async function cellsToLayer(
  doc: PixelDocument, ctx: MethodContext, layerId: string, cuts: readonly CutCells[], keep: boolean
): Promise<{ changes: EditChange[]; layerId: string; count: number }> {
  const source = drawnLayerAt(doc, layerId)
  if (source.locked && !keep) throw new EditRefusedError(lockWord(source))
  const taken = await Promise.all(cuts.map(async ({ frameId, cells }) => ({ frameId, ...await splitCel(doc, ctx, source.cels[frameId], cells) })))
  const missing = taken.find(({ count }) => count === 0)
  if (!missing && taken.length > 0) {
    const { locked: _locked, ...open } = source
    const added = { ...open, id: randomUUID(), partOf: source.partOf ?? source.id, name: newName(source, keep ? '복사' : '조각', doc),
      cels: Object.fromEntries(taken.map(({ frameId, moved }) => [frameId, moved!])) }
    // A layer emptied by this keeps its (blank) picture: a cut without one counts as not drawn yet.
    const replaced = keep ? source : { ...source, cels: { ...source.cels, ...Object.fromEntries(taken.map(({ frameId, left }) => [frameId, left!])) } }
    return { changes: putInFront(doc, source, added, replaced), layerId: added.id, count: taken.reduce((sum, { count }) => sum + count, 0) }
  }
  throw new EditRefusedError(`${cuts.length > 1 && missing ? `${doc.frames.findIndex(({ id }) => id === missing.frameId) + 1}번 컷 · ` : ''}고른 곳에 이 레이어의 픽셀이 없습니다`)
}

async function splitCel(doc: PixelDocument, ctx: MethodContext, cel: Cel | undefined, cells: readonly Point[]): Promise<{ count: number; moved?: Cel; left?: Cel }> {
  if (!cel) return { count: 0 }
  const chosen = new Set(cells.filter(({ x, y }) => x >= 0 && y >= 0 && x < doc.width && y < doc.height).map(({ x, y }) => `${x},${y}`))
  const image = decodePng(await ctx.blobs.get(cel.image))
  const moved = blankImage(image.width, image.height)
  const left: Rgba = { ...image, data: new Uint8Array(image.data) as Rgba['data'] }
  const isChosen = ({ x, y }: Point): boolean => chosen.has(`${x + cel.x},${y + cel.y}`)
  let count = 0
  for (let i = 0; i < image.width * image.height; i++) {
    if (!image.data[i * 4 + 3] || !isChosen({ x: i % image.width, y: Math.floor(i / image.width) })) continue
    moved.data.set(image.data.subarray(i * 4, i * 4 + 4), i * 4)
    left.data.fill(0, i * 4, i * 4 + 4)
    count++
  }
  if (count === 0) return { count }
  const put = async (picture: Rgba, marked: (at: Point) => boolean): Promise<Cel> => {
    const { dither, ...rest } = cel
    const marks = dither?.filter(marked)
    return { ...rest, image: await ctx.blobs.put(encodePng(picture), 'png'), ...(marks?.length && { dither: marks }) }
  }
  return { count, moved: await put(moved, isChosen), left: await put(left, (at) => !isChosen(at)) }
}

export function deleteLayerWhy(doc: PixelDocument, layerId: string): string | null {
  const layer = doc.layers.find(({ id }) => id === layerId)
  if (!layer || !isDrawnLayer(layer)) return '그림과 이펙트 레이어만 지움'
  if (layer.locked) return '레이어 잠김 · 잠금 풀기 먼저'
  if (layer.kind === 'pixel' && doc.layers.filter((item) => item.kind === 'pixel').length === 1) return '하나 남은 그림 레이어'
  return null
}

export function deleteLayer(doc: PixelDocument, layerId: string): EditChange[] {
  const why = deleteLayerWhy(doc, layerId)
  if (why) throw new EditRefusedError(why)
  return layerListChanges(doc, keepDrawSlots(doc.layers, doc.layers.filter(({ id }) => id !== layerId)))
}

// ---------- joining ----------

/** What can be told without drawing the cuts. `ids`: the layers to join. */
export function mergeWhy(doc: PixelDocument, ids: readonly string[]): string | null {
  const layers = doc.layers.filter(({ id }) => ids.includes(id))
  if (layers.length < 2) return '합칠 레이어가 둘 이상 필요'
  if (!layers.every(isDrawnLayer)) return '그림이나 이펙트 레이어끼리만 합침'
  const hidden = layers.find(({ visible }) => !visible)
  if (hidden) return `「${hidden.name}」 레이어 숨김 · 보이기 먼저`
  const locked = layers.find((layer) => layer.locked)
  if (locked) return lockWord(locked)
  if (new Set(layers.map(({ kind }) => kind)).size > 1) return '그림과 이펙트는 따로 써서 한 장으로 못 합침'
  return null
}

type Order = [number, number]
const orderOf = (doc: PixelDocument, layer: Layer, frameId: string): Order =>
  celDrawOrder(doc.layers.indexOf(layer) + (layer.orderOffset ?? 0), isDrawnLayer(layer) ? layer.cels[frameId]?.z ?? 0 : 0)

/** The layers' cels in one cut drawn as one, on a picture that holds all of them (also what lies off the canvas). */
async function joinedCel(doc: PixelDocument, ctx: MethodContext, layers: DrawnLayer[], frameId: string): Promise<Omit<Cel, 'z'> | null> {
  const drawn = layers.filter(({ cels }) => cels[frameId])
  if (drawn.length === 0) return null
  const ids = new Set(layers.map(({ id }) => id))
  if (drawn.length === 1) {
    const { z: _z, overdraw, ...cel } = drawn[0].cels[frameId]
    const rules = overdraw?.filter(({ layerId }) => !ids.has(layerId))
    return { ...cel, ...(rules?.length && { overdraw: rules }) }
  }
  const images = await Promise.all(drawn.map(async ({ cels }) => decodePng(await ctx.blobs.get(cels[frameId].image))))
  const cels = drawn.map((layer) => layer.cels[frameId])
  const x = Math.min(...cels.map((cel) => cel.x))
  const y = Math.min(...cels.map((cel) => cel.y))
  const width = Math.max(...cels.map((cel, i) => cel.x + images[i].width)) - x
  const height = Math.max(...cels.map((cel, i) => cel.y + images[i].height)) - y
  const alone = doc.layers.map((layer): Layer => isDrawnLayer(layer) && ids.has(layer.id) && layer.cels[frameId]
    ? { ...layer, cels: { [frameId]: { ...layer.cels[frameId], x: layer.cels[frameId].x - x, y: layer.cels[frameId].y - y } } }
    : { ...layer, visible: false })
  const marks = new Set<number>()
  const image = await renderFrame({ ...doc, width, height, layers: alone }, ctx, frameId, ['pixel', 'fx'], true, marks)
  const overdraw = cels.flatMap((cel): CelOverdraw[] => (cel.overdraw ?? []).filter(({ layerId }) => !ids.has(layerId))
    .map((rule) => ({ ...rule, cells: rule.cells.map((at) => ({ x: at.x + cel.x - x, y: at.y + cel.y - y })) })))
  return {
    image: await ctx.blobs.put(encodePng(image), 'png'), x, y,
    ...(marks.size && { dither: [...marks].sort((a, b) => a - b).map((i) => ({ x: i % width, y: Math.floor(i / width) })) }),
    ...(overdraw.length && { overdraw })
  }
}

/** What each use of the picture shows: the whole one, and the one checks and the base picture take (no effects). */
const LOOKS: readonly (readonly LayerKind[])[] = [PREVIEW_KINDS, BODY_KINDS]
async function looks(doc: PixelDocument, ctx: MethodContext, frameId: string): Promise<Rgba[]> {
  return Promise.all(LOOKS.map((kinds) => renderFrame(doc, ctx, frameId, kinds, true)))
}
const same = (a: Rgba[], b: Rgba[]): boolean => a.every((image, i) => Buffer.from(image.data).equals(Buffer.from(b[i].data)))

/**
 * Joins shown layers into one in every cut. In each cut the joined picture goes where the lowest of them was or, if
 * that changes the cut, where the highest was; a cut neither keeps the same refuses the whole edit. `keepId` names the
 * layer whose id and name stay (the lowest when left out).
 */
export async function mergeLayers(doc: PixelDocument, ctx: MethodContext, ids: readonly string[], keepId?: string): Promise<{ changes: EditChange[]; layerId: string }> {
  const why = mergeWhy(doc, ids)
  if (why) throw new EditRefusedError(why)
  const layers = doc.layers.filter((layer): layer is DrawnLayer => ids.includes(layer.id) && isDrawnLayer(layer))
  const slotOf = (layer: Layer): number => doc.layers.indexOf(layer) + (layer.orderOffset ?? 0)
  const bottom = layers.reduce((low, layer) => slotOf(layer) < slotOf(low) ? layer : low)
  const kept = layers.find(({ id }) => id === keepId) ?? bottom
  const slot = slotOf(bottom)
  // A group joined into one layer is no group any more.
  const { groupId, ...loose } = bottom
  const groupEnds = groupId !== undefined && !doc.layers.some((layer) => layer.groupId === groupId && !ids.includes(layer.id))
  const base = doc.layers.flatMap((layer): Layer[] => {
    if (layer.id === bottom.id) {
      const { partOf: _partOf, ...joined } = groupEnds ? loose : bottom
      return [{ ...joined, id: kept.id, name: kept.name, ...(kept.partOf !== undefined && { partOf: kept.partOf }), cels: {} }]
    }
    if (ids.includes(layer.id)) return []
    if (!isDrawnLayer(layer)) return [layer]
    return [{ ...layer, cels: Object.fromEntries(Object.entries(layer.cels).map(([id, cel]) => [id, cel.overdraw ? {
      ...cel, overdraw: cel.overdraw.map((rule) => ids.includes(rule.layerId) ? { ...rule, layerId: kept.id } : rule)
    } : cel])) }]
  })
  // `keepDrawSlots` knows layers by id: the joined one takes the lowest one's place.
  const from = doc.layers.map((layer) => layer.id === bottom.id ? { ...layer, id: kept.id } : layer.id === kept.id ? { ...layer, id: bottom.id } : layer)
  const placed = keepDrawSlots(from, base)
  const at = placed.findIndex(({ id }) => id === kept.id)
  const cels: Record<string, Cel> = {}
  const withCels = (next: Record<string, Cel>): PixelDocument =>
    ({ ...doc, layers: placed.map((layer, i) => i === at ? { ...layer, cels: next } as DrawnLayer : layer) })
  for (const [i, { id: frameId }] of doc.frames.entries()) {
    const cel = await joinedCel(doc, ctx, layers, frameId)
    if (!cel) continue
    const before = await looks(doc, ctx, frameId)
    const orders = layers.filter((layer) => layer.cels[frameId]).map((layer) => orderOf(doc, layer, frameId)).sort(compareDrawOrder)
    const places = [orders[0], orders.at(-1)!].map(([order]) => order - slot)
    let found: Cel | null = null
    for (const z of new Set(places)) {
      const next = { ...cel, z }
      if (!same(before, await looks(withCels({ [frameId]: next }), ctx, frameId))) continue
      found = next
      break
    }
    if (!found) throw new EditRefusedError(`${i + 1}번 컷 그림이 달라져 합치지 않음${betweenWords(doc, layers, frameId, orders)}`)
    cels[frameId] = found
  }
  return { changes: layerListChanges(doc, withCels(cels).layers), layerId: kept.id }
}

function betweenWords(doc: PixelDocument, layers: DrawnLayer[], frameId: string, orders: Order[]): string {
  const between = doc.layers.filter((layer) => {
    if (layers.some(({ id }) => id === layer.id) || !layer.visible || layer.kind === 'reference' || isLegacyGroundShadow(layer)) return false
    const order = orderOf(doc, layer, frameId)
    return compareDrawOrder(orders[0], order) <= 0 && compareDrawOrder(order, orders.at(-1)!) <= 0
  })
  return between.length ? ` · 사이에 ${between.map(({ name }) => `「${name}」`).join(', ')} 레이어 있음` : ' · 다른 레이어와 겹쳐 그린 곳이 있음'
}
