import rules from '../../../resources/rules/motionPolish.json'
import type { MannequinFit } from '../../shared/mannequin'
import { floorExtent, posedModel } from '../../shared/mannequinModel'
import { layerFrameImage } from '../ai/view'
import type { MethodContext } from '../method'
import type { FxLayer, PixelDocument, PixelLayer, RigPartLayer, RigPlacement } from '../methods/pixel/document'
import { celDrawOrder, compareDrawOrder } from '../methods/pixel/render'
import { blankImage, encodePng, paste, setPixel, type Rgba } from '../png'
import type { MotionPart } from './motionLocks'

export const SHADOW = 'fx.그림자'

/** Keep the pinned direction's ground reference for export, without drawing a second body. */
export function motionRigReference(rig: RigPartLayer): RigPartLayer {
  return { kind: 'rig-part', id: rig.id, name: rig.name, visible: false, parts: rig.parts, shapes: rig.shapes, skeleton: rig.skeleton, frames: {} }
}

export async function motionShadow(ctx: MethodContext, doc: PixelDocument, fit: MannequinFit): Promise<FxLayer> {
  const { width, height, palette, frames } = doc
  const mask = blankImage(width, height)
  // The posed 모형's footprint, so every body plan (and a body left at its defaults) is sized the same way.
  const { across, along } = floorExtent(posedModel(fit), fit.view)
  const rx = Math.max(rules.minShadowRadius, fit.scale * across / 2 * rules.shadowFootprintRatio)
  const ry = Math.max(rules.minShadowRadius, fit.scale * along / 2 * rules.shadowFootprintRatio * Math.sin(fit.view.elevation * Math.PI / 180))
  const light = (c: string) => parseInt(c.slice(1, 3), 16) + 2 * parseInt(c.slice(3, 5), 16) + parseInt(c.slice(5), 16)
  const color = [...palette].sort((a, b) => light(a) - light(b))[0]
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (((x + 0.5 - fit.ground.x) / rx) ** 2 + ((y + 0.5 - fit.ground.y) / ry) ** 2 <= 1) setPixel(mask, x, y, color)
  }
  const image = await ctx.blobs.put(encodePng(mask), 'png')
  const cels = Object.fromEntries(frames.map(f => [f.id, { x: 0, y: 0, z: 0, image }]))
  return { kind: 'fx', id: SHADOW, name: SHADOW, visible: false, cels }
}

export interface PartInfo {
  bone: string
  prop?: boolean
  center?: boolean
}

export async function motionParts(ctx: MethodContext, doc: PixelDocument, frame: string, info: Record<string, PartInfo>): Promise<MotionPart[]> {
  const ordered = doc.layers.flatMap((layer, i) => {
    if (layer.kind !== 'pixel' || !layer.visible) return []
    const order = celDrawOrder(i + (layer.orderOffset ?? 0), layer.cels[frame]?.z ?? 0)
    return [{ id: layer.id, order }]
  }).sort((a, b) => compareDrawOrder(a.order, b.order))
  return Promise.all(ordered.map(async ({ id }) => ({
    id, ...info[id], bone: info[id]?.bone ?? id, image: await layerFrameImage(doc, ctx, id, frame)
  })))
}

export function onlyMotionCut(doc: PixelDocument, frame: string): PixelDocument {
  const layers = doc.layers.filter((l): l is PixelLayer => l.kind === 'pixel')
    .map(l => ({ ...l, cels: l.cels[frame] ? { [frame]: l.cels[frame] } : {} }))
  return { ...doc, frames: doc.frames.filter(f => f.id === frame), tags: [], layers }
}

export function copyMotionCut(to: PixelDocument, from: PixelDocument, frame: string) {
  for (const layer of to.layers) {
    if (layer.kind !== 'pixel') continue
    const source = from.layers.find(l => l.id === layer.id)
    if (source?.kind !== 'pixel') throw new Error('다듬는 동안 부위 층이 바뀌었습니다.')
    if (source.cels[frame]) layer.cels[frame] = source.cels[frame]
    else delete layer.cels[frame]
  }
}

export interface PlacedPart extends RigPlacement {
  pivot?: { x: number; y: number }
  image: Rgba
  bone: string
}

export function motionAllowed({ palette, ramps }: PixelDocument, used: Map<string, Set<string>>) {
  const allowed: Record<string, string[]> = {}
  for (const [id, colors] of used) {
    const steps = ramps?.filter(r => r.colors.some(c => colors.has(c))).flatMap(r => r.colors) ?? []
    allowed[id] = palette.filter(c => colors.has(c) || steps.includes(c))
  }
  return allowed
}

/** Keep cut-local z, including when the character turns. Clip exactly as the pose preview does. */
export async function motionLayerDraft(ctx: MethodContext, document: PixelDocument, fit: MannequinFit, rig: RigPartLayer,
  placements: Map<string, PlacedPart[]>) {
  const { width, height } = document
  const info: Record<string, PartInfo> = {}
  const layers: PixelLayer[] = []
  // The preview already ordered the non-empty draws. Only saved layers contribute to the renderer's index.
  const effects = new Set(rig.parts.filter(p => p.role === 'fx').map(p => p.id))
  const cuts = Array.from(placements, ([cut, places]) => [cut, places.filter(p => !effects.has(p.partId))] as const)
  for (const part of rig.parts) {
    if (part.role === 'fx') continue
    const { id, name } = part
    const layer: PixelLayer = { kind: 'pixel', id, name, visible: true, cels: {} }
    for (const [cut, places] of cuts) {
      const rank = places.findIndex(place => place.partId === id)
      const p = places[rank]
      if (!p) continue
      const canvas = blankImage(width, height)
      paste(canvas, p.image, p.x, p.y, p.swap)
      const image = await ctx.blobs.put(encodePng(canvas), 'png')
      layer.cels[cut] = { x: 0, y: 0, z: rank - layers.length, image }
      info[id] = { bone: p.bone, prop: part.role === 'equip', center: part.bones?.includes('pelvis') || p.bone === 'pelvis' }
    }
    if (!info[id]) continue
    layers.push(layer)
  }
  if (!Object.values(info).some(p => p.center)) {
    const root = rig.parts.find(p => !p.parent && info[p.id])
    if (root) info[root.id].center = true
  }
  const shadow = await motionShadow(ctx, document, fit)
  const raw = { ...document, layers: [shadow, ...layers, motionRigReference(rig)] }
  return { raw, info }
}
