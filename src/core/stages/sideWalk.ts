/**
 * W107: the side view of a new top-down walk. The side picture is drawn level, but its parts were cut with the model
 * seen from the game's height, so the far shoulder sits high, the legs read short, and the far limbs are mostly filled
 * cells. The walk is therefore seen level, the far limbs hang from the near side's joints, and a far leg or hand the
 * picture hardly shows takes the near one's drawing. The confirmed parts stay as they are: this changes a copy.
 */
import type { MannequinFit, SideWalk } from '../../shared/mannequin'
import { cutFit } from '../../shared/motionPose'
import type { AssetHandle } from '../asset'
import type { PixelDocument, Point, RigPartLayer } from '../methods/pixel/document'
import { hiddenPartGuides } from '../methods/pixel/rigOverlay'
import { decodePng } from '../png'
import { rigLayer } from './rigStages'

type Pair = NonNullable<SideWalk['borrowed']>[number]

/** The side view faces right (`e`), so the left limbs are the far ones. */
const ARM: Pair = { far: ['arm_l_up', 'arm_l_lo', 'hand_l'], near: ['arm_r_up', 'arm_r_lo', 'hand_r'] }
const LEG: Pair = { far: ['leg_l_up', 'leg_l_lo', 'foot_l'], near: ['leg_r_up', 'leg_r_lo', 'foot_r'] }
const HAND: Pair = { far: ['hand_l'], near: ['hand_r'] }

/** A far limb the picture shows at least this much of keeps its own drawing. */
const SHOWN = 0.5

const between = (from: Point, to: Point) => (p: Point): Point => ({ x: p.x - from.x + to.x, y: p.y - from.y + to.y })

/** The soles at the picture's floor row, as the level view has no depth to spread them over. */
export function onSideFloor(fit: MannequinFit, setup: PixelDocument): MannequinFit {
  const ground = rigLayer(setup)?.skeleton?.groundY
  return fit.sideWalk && ground !== undefined ? { ...fit, ground: { ...fit.ground, y: ground + 1 } } : fit
}

export async function sideWalk(asset: AssetHandle, fit: MannequinFit, setup: PixelDocument): Promise<{ fit: MannequinFit; setup: PixelDocument }> {
  if (!fit.sideWalk) return { fit, setup }
  const document = structuredClone(setup)
  const layer = rigLayer(document)
  const ids = [ARM, LEG].flatMap(({ far, near }) => [...far, ...near])
  if (!layer?.skeleton || !ids.every((id) => layer.parts.some((p) => p.id === id && p.baseShape) && layer.skeleton!.bones.some((b) => b.id === id))) {
    return { fit: cutFit(fit), setup }
  }
  const shown = await shownShare(asset, setup, layer)
  const borrowed = [LEG, HAND].filter(({ far }) => shown(far) < SHOWN)
  for (const pair of [ARM, LEG]) level(layer, pair)
  for (const pair of borrowed) borrow(layer, pair)
  return { fit: { ...onSideFloor(fit, setup), sideWalk: { ...fit.sideWalk, borrowed } }, setup: document }
}

/** How much of the parts' cells the direction's picture shows, the rest being filled behind other parts. */
async function shownShare(asset: AssetHandle, setup: PixelDocument, layer: RigPartLayer): Promise<(parts: string[]) => number> {
  const behind = new Map((await hiddenPartGuides(setup, asset)).map(({ id, spans }) =>
    [id, spans.reduce((sum, s) => sum + (s.painted ? s.width : 0), 0)]))
  const cells = new Map(await Promise.all(layer.parts.map(async ({ id, baseShape }) => {
    const shape = layer.shapes.find((s) => s.id === baseShape)
    const { data } = shape ? decodePng(await asset.blobs.get(shape.image)) : { data: [] }
    return [id, data.filter((v: number, i: number) => i % 4 === 3 && v > 0).length] as const
  })))
  const total = (counts: Map<string, number>, parts: string[]) => parts.reduce((sum, id) => sum + (counts.get(id) ?? 0), 0)
  return (parts) => 1 - total(behind, parts) / Math.max(1, total(cells, parts))
}

/** Move the whole far limb so its shoulder or hip sits where the near one does. */
function level(layer: RigPartLayer, { far, near }: Pair): void {
  const { bones, ik, tips } = layer.skeleton!
  const pivot = (id: string) => bones.find((b) => b.id === id)!.pivot
  const shift = between(pivot(far[0]), pivot(near[0]))
  for (const bone of bones) if (far.includes(bone.id)) {
    bone.pivot = shift(bone.pivot)
    if (tips[bone.id]) tips[bone.id] = shift(tips[bone.id])
  }
  for (const chain of Object.values(ik)) if (far.includes(chain.bones[0])) chain.end = shift(chain.end)
  for (const part of layer.parts) if (far.includes(part.id)) part.anchor = shift(part.anchor)
  for (const place of Object.values(layer.frames).flat()) if (far.includes(place.partId)) Object.assign(place, shift(place))
  // The body's own shapes say where the limb hangs from.
  for (const { partId, anchors } of layer.shapes) if (!far.includes(partId) && anchors?.[far[0]]) anchors[far[0]] = shift(anchors[far[0]])
}

/** Give the far parts the near ones' drawings and bone lengths, hung from the far limb's own first joint. */
function borrow(layer: RigPartLayer, { far, near }: Pair): void {
  const { bones, ik, tips } = layer.skeleton!
  const pivot = (id: string) => bones.find((b) => b.id === id)!.pivot
  const carry = between({ ...pivot(near[0]) }, { ...pivot(far[0]) })
  for (const [i, id] of far.entries()) {
    const twin = near[i]
    bones.find((b) => b.id === id)!.pivot = carry(pivot(twin))
    if (tips[id] && tips[twin]) tips[id] = carry(tips[twin])
    const part = layer.parts.find((p) => p.id === id)!
    const nearPart = layer.parts.find((p) => p.id === twin)!
    part.anchor = carry(nearPart.anchor)
    const shape = layer.shapes.find((s) => s.id === part.baseShape)!
    const { image, pivot: at, anchors } = layer.shapes.find((s) => s.id === nearPart.baseShape)!
    Object.assign(shape, { image, pivot: at && { ...at },
      anchors: anchors && Object.fromEntries(Object.entries(anchors).map(([name, p]) => [far[near.indexOf(name)] ?? name, { ...p }])) })
    // The rig folder takes a part's setup cells from its placement, not from the anchor.
    for (const place of Object.values(layer.frames).flat()) if (place.partId === id) {
      place.x = part.anchor.x - (at?.x ?? 0)
      place.y = part.anchor.y - (at?.y ?? 0)
    }
  }
  const chains = Object.values(ik)
  const own = chains.find((c) => c.bones[0] === far[0])
  const twin = chains.find((c) => c.bones[0] === near[0])
  if (own && twin) own.end = carry(twin.end)
}
