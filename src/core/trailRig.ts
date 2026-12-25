/**
 * W221: the parts a person already cut and confirmed in 06, or in a direction's 08, used as the snake's. Only a part's
 * setup shape is offered, and the joints of the part tree are where the snake's joints start. W222: a leg's too.
 */
import { opaqueBox } from '../shared/mannequinHandles'
import { DIRECTIONS, directionPartsLabel, directionPartsStage, RIG_STAGE_LABELS, type Direction } from '../shared/rig'
import {
  jointProblem, TRAIL_BOX_MIN, TRAIL_PARTS, TRAIL_PICTURE_MAX, trailJoints, trailWords, turnsToRight,
  type SnakeDoc, type TrailAction, type TrailDoc, type TrailKind, type TrailPart, type TrailPartId, type TrailPoint, type TrailRigFrom, type TrailRigView, type TrailTilt, type TrailTurns
} from '../shared/trail'
import type { AssetHandle } from './asset'
import type { PixelDocument, Point, RigPart, RigPartLayer, RigPlacement, RigShape } from './methods/pixel/document'
import { rigDrawOrder } from './methods/pixel/render'
import { blankImage, decodePng, encodePng, paste, type Rgba } from './png'
import { StageStore } from './stage'
import { PARTS } from './stages/character'
import { pngUrl } from './stages/pictures'
import { movedLegs } from './trailLegs'
import { firstJoints, tiltedSize, tiltedSpot, turnedPart, turnedPoint, type TrailJoints, type TurnedPart } from './trailPicture'

type Parts = TrailDoc['parts']
interface RigShapes { layer: RigPartLayer; placed: RigPlacement[] }
export interface TrailRig extends RigShapes { stageId: string; version: number; label: string; turns: TrailTurns; facing: Direction; width: number; height: number }

export const rigFrom = (part: TrailPart | undefined): TrailRigFrom | null => part?.from && 'shapeId' in part.from ? part.from : null

function rigShapes(doc: PixelDocument): RigShapes | null {
  const layer = doc.layers.find((l): l is RigPartLayer => l.kind === 'rig-part' && l.parts.length > 0)
  return layer ? { layer, placed: layer.frames[doc.frames[0].id] ?? [] } : null
}

/** The confirmed 06 and 08s. `facing`: the way the 04 picture, and so 06, looks. */
export async function trailRigs(asset: AssetHandle, facing: () => Promise<Direction>): Promise<TrailRig[]> {
  const stages = [{ stageId: PARTS as string, label: RIG_STAGE_LABELS[PARTS], facing },
    ...DIRECTIONS.map((direction) => ({ stageId: directionPartsStage(direction), label: directionPartsLabel(direction), facing: async () => direction }))]
  const found = await Promise.all(stages.map(async (stage) => {
    const version = await new StageStore<PixelDocument>(asset, stage.stageId).latestVersion()
    const shapes = version && rigShapes(version.document)
    if (!shapes) return null
    const { width, height } = version.document
    const looks = await stage.facing()
    return { ...shapes, stageId: stage.stageId, version: version.version, label: stage.label, turns: turnsToRight(looks), facing: looks, width, height }
  }))
  return found.filter((rig) => rig !== null)
}

/** The setup shape with that id, with its part. A shape turned or shortened for a motion is not one. */
function setupShape({ layer }: RigShapes, shapeId: string): { part: RigPart; shape: RigShape } | null {
  const part = layer.parts.find(({ baseShape }) => baseShape === shapeId)
  const shape = layer.shapes.find(({ id }) => id === shapeId)
  return part && shape ? { part, shape } : null
}

async function shapePicture(asset: AssetHandle, { placed }: RigShapes, shape: RigShape): Promise<Rgba> {
  const image = decodePng(await asset.blobs.get(shape.image))
  const swap = placed.find(({ shapeId }) => shapeId === shape.id)?.swap
  if (!swap || !Object.keys(swap).length) return image
  const out = blankImage(image.width, image.height)
  paste(out, image, 0, 0, swap)
  return out
}

export async function rigView(asset: AssetHandle, rig: TrailRig, tilt?: TrailTilt): Promise<TrailRigView> {
  const { stageId, version, label, turns, width, height, layer, placed } = rig
  const parts = await Promise.all(rigDrawOrder(layer.parts.map(({ id }) => id), placed).map(async ({ shapeId, x, y }) => {
    const found = setupShape(rig, shapeId)
    const image = found && await shapePicture(asset, rig, found.shape)
    if (!image || !opaqueBox(image)) return null
    if (tilt) {
      const { image: picture, cut } = turnedPart(image, 0, tilt)
      const [middle, whole] = [tiltedSpot([x + image.width / 2, y + image.height / 2], rig, tilt), tiltedSize(image, tilt)]
      return { shapeId, partId: found.part.id, label: found.part.name, picture: pngUrl(encodePng(picture)), box: {
        x: Math.round(middle[0] - whole.width / 2) + cut[0], y: Math.round(middle[1] - whole.height / 2) + cut[1], width: picture.width, height: picture.height
      } }
    }
    return { shapeId, partId: found.part.id, label: found.part.name, picture: pngUrl(encodePng(image)), box: { x, y, width: image.width, height: image.height } }
  }))
  return { stageId, version, label, turns, ...(tilt && { tilt }), ...(tilt ? tiltedSize(rig, tilt) : { width, height }), parts: parts.filter((part) => part !== null) }
}

/** The part as the snake or the leg takes it. Its joints are set by `settleJoints`. */
async function rigPart(asset: AssetHandle, kind: TrailKind, id: TrailPartId, rig: TrailRig, shapeId: string, { turns, tilt }: Pick<TrailRigFrom, 'turns' | 'tilt'>): Promise<TrailPart> {
  const word = trailWords(kind)[id]
  const found = setupShape(rig, shapeId)
  if (!found) throw new Error(`${word} 자리에 고른 부위가 최신 ${rig.label} 판에 없습니다. 다시 골라 주세요.`)
  const { image } = turnedPart(await shapePicture(asset, rig, found.shape), turns, tilt)
  const { width, height } = image
  if (Math.max(width, height) > TRAIL_PICTURE_MAX || Math.min(width, height) < TRAIL_BOX_MIN) {
    throw new Error(`${word} 자리에 고른 부위가 ${width}×${height}px입니다. 한 변이 ${TRAIL_BOX_MIN}~${TRAIL_PICTURE_MAX}px인 부위를 골라 주세요.`)
  }
  if (!opaqueBox(image)) throw new Error(`${word} 자리에 고른 부위가 비어 있습니다.`)
  return { image: await asset.blobs.put(encodePng(image), 'png'), width, height, from: { stageId: rig.stageId, version: rig.version, shapeId, turns, ...(tilt && { tilt }) }, ...firstJoints(id, image, kind) }
}

// ── 연결점 ──

/** `clean`: the joints of 06/08 could be used as they were. */
interface StartJoints { points: TrailJoints; clean: Partial<Record<'front' | 'back', boolean>>; shape: RigShape; turn: TurnedPart }

/** The child of `part` that carries the part `to`, or is it. */
function childToward({ layer }: RigShapes, part: RigPart, to: string | undefined): string | undefined {
  const byId = new Map(layer.parts.map((p) => [p.id, p]))
  for (let at = to === undefined ? undefined : byId.get(to); at?.parent; at = byId.get(at.parent)) {
    if (at.parent === part.id) return at.id
  }
  return undefined
}

/** The cell of `part`'s shape where the tree goes on toward the part `to`. */
function jointToward(rig: RigShapes, { part, shape }: { part: RigPart; shape: RigShape }, to: string | undefined): Point | undefined {
  const child = childToward(rig, part, to)
  if (child !== undefined) return shape.anchors?.[child]
  return part.parent === null ? undefined : shape.pivot
}

/** Moves joints the game cannot use as little as it takes; joints that still do not fit start over. */
function fitted(kind: TrailKind, id: TrailPartId, raw: TrailJoints, image: Rgba): Pick<StartJoints, 'points' | 'clean'> {
  if (kind === 'walk') return id === 'body' ? { points: {}, clean: {} } : fittedLimb(id, raw, image)
  const names = trailJoints(kind)[id]
  const { width, height } = image
  let points: TrailJoints = {}
  if (names.every((name) => raw[name])) {
    const [min, max] = [id === 'tail' ? 1 : 0, id === 'head' ? Math.ceil(width / 2) - 1 : width - 1]
    const level = id === 'body' ? Math.round((raw.front![1] + raw.back![1]) / 2) : null
    points = Object.fromEntries(names.map((name) => {
      const [x, y] = raw[name]!
      return [name, [Math.min(max, Math.max(min, x)), Math.min(height - 1, Math.max(0, level ?? y))]]
    }))
  }
  if (names.some((name) => !points[name]) || jointProblem(id, { width, ...points })) points = firstJoints(id, image)
  return { points, clean: Object.fromEntries(names.map((name) => [name, String(points[name]) === String(raw[name])])) }
}

/** A joint the tree does not have (the foot; the knee before the other part is picked) is the end away from the other. */
function fittedLimb(id: TrailPartId, raw: TrailJoints, image: Rgba): Pick<StartJoints, 'points' | 'clean'> {
  const inside = (point: TrailPoint | undefined): TrailPoint | undefined => point &&
    [Math.min(image.width - 1, Math.max(0, point[0])), Math.min(image.height - 1, Math.max(0, point[1]))]
  const front = inside(raw.front)
  const ends = firstJoints(id, image, 'walk', front)
  const points: TrailJoints = { front: front ?? ends.front, back: inside(raw.back) ?? ends.back }
  const clean = (name: 'front' | 'back'): boolean => !raw[name] || String(raw[name]) === String(points[name])
  if (jointProblem(id, { width: image.width, ...points }, 'walk')) return { points: ends, clean: { front: !raw.front, back: !raw.back } }
  return { points, clean: { front: clean('front'), back: clean('back') } }
}

/** Where the joints of the parts taken from 06/08 start, by the versions they were taken from. */
export async function startJoints(asset: AssetHandle, { kind, parts }: Pick<TrailDoc, 'kind' | 'parts'>): Promise<Partial<Record<TrailPartId, StartJoints>>> {
  const found = await Promise.all(TRAIL_PARTS.map(async (id) => {
    const from = rigFrom(parts[id])
    if (!from) return null
    // A version copied elsewhere without its 06/08 has no joints to read.
    const version = await new StageStore<PixelDocument>(asset, from.stageId).readVersion(from.version).catch(() => null)
    const rig = version && rigShapes(version.document)
    const shape = rig && setupShape(rig, from.shapeId)
    return shape ? { id, from, rig, ...shape } : null
  }))
  const picked = found.filter((item) => item !== null)
  return Object.fromEntries(await Promise.all(picked.map(async (item) => {
    const { id, from, rig, shape } = item
    const partId = (other: TrailPartId): string | undefined => picked.find((p) => p.id === other && p.from.stageId === from.stageId)?.part.id
    const turn = turnedPart(await shapePicture(asset, rig, shape), from.turns, from.tilt)
    const at = (point: Point | undefined): TrailPoint | undefined => point && turn.at([point.x, point.y])
    const toward = (other: TrailPartId): TrailPoint | undefined => at(jointToward(rig, item, partId(other)))
    const knee = childToward(rig, item.part, partId('tail'))
    const raw: TrailJoints = kind === 'walk' ? id === 'head' ? { front: toward('body'), back: knee === undefined ? undefined : at(shape.anchors?.[knee]) } : { front: toward('head') }
      : id === 'head' ? { back: toward('body') } : id === 'tail' ? { front: toward('body') }
      : partId('head') && partId('tail') ? { front: toward('head'), back: toward('tail') } : {}
    return [id, { ...fitted(kind, id, raw, turn.image), shape, turn }] as const
  })))
}

const sameJoints = (a: TrailJoints, b: TrailJoints): boolean => String([a.front, a.back]) === String([b.front, b.back])
const sameShape = (a: TrailRigFrom | null, b: TrailRigFrom | null): boolean =>
  !!a && !!b && a.stageId === b.stageId && a.shapeId === b.shapeId && a.turns === b.turns && a.tilt === b.tilt

const ENDS = [['head', 'back', 'front'], ['tail', 'front', 'back']] as const
type Ends = SnakeDoc['joined']

/** Whether the end's two joints came from the same 06/08 as they were, or were moved by a person. */
function meets(parts: Parts, start: Awaited<ReturnType<typeof startJoints>>, end: 'head' | 'tail', own: 'front' | 'back', ring: 'front' | 'back'): boolean {
  if (rigFrom(parts[end])?.stageId !== rigFrom(parts.body)?.stageId) return false
  const usable = (id: TrailPartId, joint: 'front' | 'back'): boolean => {
    const from = start[id]
    return !!from && (!!from.clean[joint] || String(parts[id]![joint]) !== String(from.points[joint]))
  }
  return usable(end, own) && usable('body', ring)
}

/**
 * Sets the joints of the parts taken from 06/08. A joint a person moved stays on its pixel, and so do the hips and feet
 * of a body made again; the others follow the part tree. A newly picked end of a snake is joined when both of its joints
 * could be used as they were.
 */
async function settleJoints(asset: AssetHandle, before: TrailDoc, parts: Parts): Promise<TrailDoc> {
  const { kind } = before
  const [old, start] = await Promise.all([startJoints(asset, before), startJoints(asset, { kind, parts })])
  const next: Parts = { ...parts }
  let legs = before.kind === 'walk' ? before.legs : []
  if (before.parts.body && parts.body !== before.parts.body) legs = movedLegs(legs, before.parts.body, parts.body!)
  for (const id of TRAIL_PARTS) {
    const now = start[id]
    if (!now) continue
    const [part, was] = [parts[id]!, before.parts[id]]
    const from = rigFrom(part)!
    let points = now.points
    if (was && sameShape(rigFrom(was), from) && (kind === 'walk' && id === 'body' || !(old[id] && sameJoints(was, old[id].points)))) {
      const [grown, had] = [now.shape.grown, old[id]?.shape.grown]
      const [dx, dy] = old[id] ? [(grown?.x ?? 0) - (had?.x ?? 0), (grown?.y ?? 0) - (had?.y ?? 0)] : [0, 0]
      const carry = (point: TrailPoint): TrailPoint => {
        const [x, y] = old[id]?.turn.from(point) ?? (from.tilt ? now.turn.from(point) : turnedPoint(point, was, (4 - from.turns) % 4 as TrailTurns))
        return now.turn.at([x + dx, y + dy])
      }
      if (before.kind === 'walk' && id === 'body') legs = movedLegs(before.legs, was, part, carry)
      const kept: TrailJoints = Object.fromEntries(trailJoints(kind)[id].map((joint) => [joint, carry(was[joint]!)]))
      const inside = Object.values(kept).every(([x, y]) => x >= 0 && y >= 0 && x < part.width && y < part.height)
      if (inside && !jointProblem(id, { width: part.width, ...kept }, kind)) points = kept
    }
    next[id] = { ...part, ...points }
  }
  if (before.kind === 'walk') return { ...before, parts: next, legs }
  const isNew = (id: TrailPartId): boolean => parts[id] !== before.parts[id] && !sameShape(rigFrom(before.parts[id]), rigFrom(parts[id]))
  const moved = (id: TrailPartId, joint: 'front' | 'back'): boolean => String(next[id]?.[joint]) !== String(before.parts[id]?.[joint])
  const joined = Object.fromEntries(ENDS.map(([end, own, ring]) => {
    if (isNew(end) || isNew('body')) return [end, meets(next, start, end, own, ring)]
    return [end, before.joined[end] && (!(moved(end, own) || moved('body', ring)) || meets(next, start, end, own, ring))]
  })) as unknown as Ends
  return { ...before, parts: next, joined }
}

/** Takes the picked parts from the newest confirmed 06/08. */
export async function reuseParts(asset: AssetHandle, doc: TrailDoc, rigs: TrailRig[], { source, parts: picks }: Pick<Extract<TrailAction, { kind: 'reuse' }>, 'source' | 'parts'>): Promise<TrailDoc> {
  const rig = rigs.find(({ stageId }) => stageId === source.stageId)
  if (!rig) throw new Error('확정한 부위가 없습니다. 부위를 확정한 뒤 다시 골라 주세요.')
  if (![0, 1, 2, 3].includes(source.turns)) throw new Error('돌린 횟수가 올바르지 않습니다')
  const parts: Parts = { ...doc.parts }
  for (const id of TRAIL_PARTS) {
    const shapeId = picks[id]
    if (shapeId !== undefined) parts[id] = await rigPart(asset, doc.kind, id, rig, shapeId, { turns: source.turns, ...(source.tilt && { tilt: source.tilt }) })
  }
  return settleJoints(asset, doc, parts)
}

/** Where the body of 06/08 carries the picked leg, in the body as it is used here. */
export async function rigHip(asset: AssetHandle, { parts }: TrailDoc): Promise<TrailPoint | null> {
  const [leg, from] = [rigFrom(parts.head), rigFrom(parts.body)]
  if (!leg || !from || leg.stageId !== from.stageId || leg.version !== from.version) return null
  const rig = rigShapes((await new StageStore<PixelDocument>(asset, from.stageId).readVersion(from.version)).document)
  const [body, upper] = [rig && setupShape(rig, from.shapeId), rig && setupShape(rig, leg.shapeId)]
  const child = body && upper ? childToward(rig!, body.part, upper.part.id) : undefined
  const at = child !== undefined ? body!.shape.anchors?.[child] : undefined
  if (!at) return null
  const { width, height } = parts.body!
  const [x, y] = turnedPart(await shapePicture(asset, rig!, body!.shape), from.turns, from.tilt).at([at.x, at.y])
  return x >= 0 && y >= 0 && x < width && y < height ? [x, y] : null
}

/**
 * The ends of a snake left apart because their joints had to be moved, until a person joins them or moves a joint. For
 * legs: the parts whose joints had to be moved, until a person moves them.
 */
export async function movedEnds(asset: AssetHandle, doc: TrailDoc): Promise<('head' | 'tail')[]> {
  const { parts } = doc
  const start = await startJoints(asset, doc)
  if (doc.kind === 'walk') {
    return (['head', 'tail'] as const).filter((id) => trailJoints('walk')[id].some((name) =>
      start[id]?.clean[name] === false && String(start[id].points[name]) === String(parts[id]![name])))
  }
  const { joined } = doc
  return ENDS.filter(([end, own, ring]) => !joined[end] && start[end] && start.body && !meets(parts, start, end, own, ring)).map(([end]) => end)
}

/** Why a part taken from 06/08 is not what the newest confirmed one gives, or null. */
export async function rigBehind(asset: AssetHandle, { kind, parts }: TrailDoc, id: TrailPartId, rigs: TrailRig[]): Promise<'version' | 'gone' | null> {
  const from = rigFrom(parts[id])!
  const rig = rigs.find(({ stageId }) => stageId === from.stageId)
  if (!rig) return 'gone'
  if (from.version >= rig.version) return null
  const found = setupShape(rig, from.shapeId)
  if (!found) return 'gone'
  const [now, used] = [turnedPart(await shapePicture(asset, rig, found.shape), from.turns, from.tilt).image, decodePng(await asset.blobs.get(parts[id]!.image))]
  if (!samePicture(now, used)) return 'version'
  // The joints depend on the other parts too, so all of them are read from the newest version.
  const its = TRAIL_PARTS.flatMap((other) => {
    const made = rigFrom(parts[other])
    return made?.stageId === rig.stageId ? [[other, { ...parts[other]!, from: { ...made, version: rig.version } }] as const] : []
  })
  // A neighbour gone from it is told by itself; the joints can be compared once another is picked.
  if (!its.every(([, part]) => setupShape(rig, part.from.shapeId))) return null
  const newest: Parts = Object.fromEntries(its)
  const [old, start] = await Promise.all([startJoints(asset, { kind, parts }), startJoints(asset, { kind, parts: newest })])
  return old[id] && !sameJoints(old[id].points, start[id]!.points) ? 'version' : null
}

export const samePicture = (a: Rgba, b: Rgba): boolean => a.width === b.width && a.height === b.height && Buffer.compare(Buffer.from(a.data), Buffer.from(b.data)) === 0
