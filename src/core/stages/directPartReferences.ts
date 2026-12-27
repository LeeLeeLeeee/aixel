import { LAYERS_STAGE, type LayerLimb } from '../../shared/characterLayers'
import type { MannequinFit } from '../../shared/mannequin'
import { posedModel, type PosedModel } from '../../shared/mannequinModel'
import { rgbaColor } from '../../shared/colorVariant'
import { NO_ROOM, type CanvasRoom, type PlanPose } from '../../shared/motionPlan'
import type { Direction } from '../../shared/rig'
import type { AssetHandle } from '../asset'
import type { PixelDocument } from '../methods/pixel/document'
import { drawOrder } from '../methods/pixel/grid'
import { BODY_KINDS, renderFrame, rigDrawOrder } from '../methods/pixel/render'
import { blankImage, decodePng, paste, type Rgba } from '../png'
import { StageStore, type InputRef } from '../stage'
import { limbMaterialReferences } from './limbMaterials'
import { colorCounts } from './limbShades'
import { latestReference } from './motions'
import { limbDepthPairs, limbPairName } from './poseSheet'
import { pinnedStage, versionRef } from './state'
import { samePoseInput } from './taskInputs'

export interface PartReference {
  id: string
  joint: string | undefined
  label: string
  image: Rgba
  visible: Rgba
  skin: string[]
  faceSkin: string[]
  swapped: boolean
  equip: boolean
  /** The model parts a whole-limb layer draws; left out, only `id`. */
  covers?: string[]
}

export async function referenceRig(asset: AssetHandle, source: InputRef, dir?: Direction) {
  const rig = await latestReference(asset, 'rig', dir)
  if (!rig) return null
  if (!samePoseInput(versionRef(asset, rig), source)) {
    const basis = await pinnedStage(asset, rig.inputs, source.stageId)
    if (!basis || !samePoseInput(versionRef(asset, basis), source)) return null
  }
  const layer = rig.document.layers.find((layer) => layer.kind === 'rig-part' && layer.visible)
  return layer?.kind === 'rig-part' && layer.skeleton ? { rig, layer, skeleton: layer.skeleton } : null
}

function faceColors(image: Rgba): string[] {
  const colors = new Set<string>()
  for (let i = 0; i < image.data.length; i += 4) {
    if (!image.data[i + 3]) continue
    const [r, g, b] = image.data.subarray(i, i + 3)
    if (r >= 100 && r > g + 12 && g > b + 5 && g - b <= r - g + 22 && b >= r * 0.4) colors.add(rgbaColor(image.data, i))
  }
  return [...colors]
}

/** The model parts one limb layer draws, root end first. A view that shows both sides alike has no near and far: none. */
function limbParts(limb: LayerLimb, all: LayerLimb[], fit: MannequinFit, model: PosedModel): string[] {
  const end = ({ hand: 'arm', foot: 'leg', forefoot: 'foreleg', hindfoot: 'hindleg' } as const)[limb.part as 'hand']
  const kind = end ?? limb.part
  const chains = new Map<string, string[]>()
  for (const pair of limbDepthPairs(fit, model)) {
    const name = limbPairName(model, pair.chain)
    const wing = model.template.chainKinds?.some((spec) => spec.kind === 'wing' && spec.parts.includes(pair.chain))
    const is = wing ? 'wing' : !pair.leg ? 'arm' : name === '앞쪽 두 다리' ? 'foreleg' : name === '뒤쪽 두 다리' ? 'hindleg' : 'leg'
    if (is === kind) chains.set(pair.chain, [...chains.get(pair.chain) ?? [], pair[limb.depth]])
  }
  const [parts] = chains.values()
  if (!parts || chains.size > 1) return []
  if (end) return parts.slice(-1)
  const ends = { arm: 'hand', leg: 'foot', foreleg: 'forefoot', hindleg: 'hindfoot', wing: '' }[kind as 'arm']
  return parts.length > 1 && all.some(({ part, depth }) => part === ends && depth === limb.depth) ? parts.slice(0, -1) : parts
}

const drawnCells = ({ data }: Rgba): number[] => Array.from({ length: data.length / 4 }, (_, i) => i).filter((i) => data[i * 4 + 3])

/** The confirmed 레이어 of the same 손질, as references; null when there are none or they come from another 손질. */
async function layerReferences(asset: AssetHandle, source: InputRef, base: Rgba, fit: MannequinFit, model: PosedModel, room: CanvasRoom, rig: PartReference[]): Promise<PartReference[] | null> {
  const layers = await new StageStore<PixelDocument>(asset, LAYERS_STAGE).latestVersion()
  if (!layers) return null
  const touch = source.stageId === '04-touch' ? source : await pinnedStage(asset, [source], '04-touch').then((version) => version && versionRef(asset, version))
  if (!touch || !layers.inputs.some((input) => samePoseInput(input, touch))) return null
  const { document } = layers
  const frameId = document.frames[0].id
  const shown = drawOrder(document, frameId).flatMap((id) => document.layers.find((layer) => layer.id === id && layer.kind === 'pixel' && layer.visible) ?? [])
  const limbs = shown.flatMap(({ limb }) => limb ?? [])
  const covered = new Set<number>()
  const found: PartReference[] = []
  for (const layer of [...shown].reverse()) {
    const image = blankImage(base.width, base.height)
    paste(image, await renderFrame({ ...document, layers: [layer], groups: undefined }, { blobs: asset.blobs }, frameId, BODY_KINDS), room.wide, room.tall)
    const visible = blankImage(base.width, base.height)
    for (const cell of drawnCells(image)) {
      if (covered.has(cell)) continue
      covered.add(cell)
      visible.data.set(image.data.subarray(cell * 4, cell * 4 + 4), cell * 4)
    }
    const covers = layer.limb ? limbParts(layer.limb, limbs, fit, model) : []
    found.push({ id: covers[0] ?? layer.id, joint: covers[0], label: layer.name, image, visible, skin: [], faceSkin: [], swapped: false, equip: false, ...(covers.length && { covers }) })
  }
  const face = new Set(found.filter(({ label }) => /머리|얼굴/.test(label)).flatMap(({ visible }) => faceColors(visible)))
  const parts = found.reverse().map((part) => {
    if (!part.covers) return part
    const colors = colorCounts(part.visible)
    const skin = [...colors.keys()].filter((color) => face.has(color))
    return { ...part, faceSkin: [...face], ...(skin.reduce((n, color) => n + colors.get(color)!, 0) >= 4 && { skin }) }
  })
  // The weapon's grip and length come from the 부위 part of that id, so the layer that draws it takes its name.
  for (const equip of rig.filter((part) => part.equip)) {
    const cells = new Set(drawnCells(equip.visible))
    const shared = parts.map((part) => part.covers ? 0 : drawnCells(part.visible).filter((cell) => cells.has(cell)).length)
    const at = shared.indexOf(Math.max(...shared))
    if (cells.size && shared[at] * 2 > cells.size) parts[at] = { ...parts[at], id: equip.id, joint: equip.joint, equip: true }
    else parts.push(equip)
  }
  return parts
}

/** What a direct drawing sees of each part: the confirmed 레이어 first, else the 부위. */
export async function referenceParts(asset: AssetHandle, source: InputRef, base: Rgba, fit: MannequinFit, model: PosedModel, dir?: Direction, room: CanvasRoom = NO_ROOM): Promise<PartReference[]> {
  const rig = await rigReferences(asset, source, base, model, dir, room)
  return (dir ? null : await layerReferences(asset, source, base, fit, model, room, rig)) ?? rig
}

/** Reference layers at their original positions. Measure colors only where they show in the base. */
async function rigReferences(asset: AssetHandle, source: InputRef, base: Rgba, model: PosedModel, dir: Direction | undefined, room: CanvasRoom): Promise<PartReference[]> {
  const reference = await referenceRig(asset, source, dir)
  if (!reference) return []
  const { rig, layer } = reference
  const placements = rigDrawOrder(layer.parts.map(({ id }) => id), layer.frames[rig.document.frames[0].id] ?? [])
  const covered = new Uint8Array(base.width * base.height)
  const samples: PartReference[] = []
  for (const p of placements.reverse()) {
    const part = layer.parts.find(({ id }) => id === p.partId)
    const shape = layer.shapes.find(({ id }) => id === p.shapeId)
    if (!shape || !part) continue
    const image = blankImage(base.width, base.height)
    paste(image, decodePng(await asset.blobs.get(shape.image)), p.x + room.wide, p.y + room.tall, p.swap)
    const visible = blankImage(base.width, base.height)
    for (let i = 0; i < image.data.length; i += 4) {
      const cell = i / 4
      if (!image.data[i + 3] || covered[cell]) continue
      covered[cell] = 1
      if (base.data[i + 3] && image.data[i] === base.data[i] && image.data[i + 1] === base.data[i + 1] && image.data[i + 2] === base.data[i + 2]) {
        visible.data.set(base.data.subarray(i, i + 4), i)
      }
    }
    const equip = part.role === 'equip'
    const joint = part.joint && (layer.parts.find(({ id }) => id === part.joint) ??
      layer.parts.find((other) => other.joint === part.joint))
    const id = !equip && joint === part ? part.joint! : part.id
    if (part.role === 'fx' || !/^[\w.-]+$/.test(id)) continue
    samples.push({ id, joint: part.joint ?? undefined, label: part.name, image, visible, skin: [], faceSkin: [], swapped: false, equip })
  }
  const face = new Set(samples.filter(({ id }) => id === 'head' || id === 'neck').flatMap(({ visible }) => faceColors(visible)))
  const swaps = rig.document.motionLimbSwaps ?? {}
  return samples.reverse().map((sample) => {
    if (sample.equip || !model.template.parts.some(({ id, side }) => side && id === sample.joint)) return sample
    const colors = colorCounts(sample.visible)
    const skin = [...colors.keys()].filter((color) => face.has(color))
    const swapped = swaps[sample.id] && samples.find(({ id }) => id === swaps[sample.id])
    return { ...sample, faceSkin: [...face], ...(skin.reduce((n, color) => n + colors.get(color)!, 0) >= 4 && { skin }),
      ...(swapped && { id: swapped.id, joint: swapped.joint, label: swapped.label, swapped: true }) }
  })
}

export function referenceLimbMaterials(pose: PlanPose, parts: PartReference[], palette: string[] | null, authored?: string[][]) {
  return limbMaterialReferences(parts.flatMap((part) => (part.covers ?? [part.id]).map((id) => ({ ...part, id, image: part.visible }))), limbDepthPairs(pose.fit, posedModel(pose.fit)), palette ?? [], authored)
}
