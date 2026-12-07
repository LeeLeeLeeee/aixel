import type { RigMotionPlan, RigPose } from '../../../shared/rig'
import type { Point, RigPartLayer, RigPlacement, RigSkeleton } from './document'
import type { PartrigMotionJson, PartrigPartsJson } from './rigFolder'

const origin: Point = { x: 0, y: 0 }
const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y })
const subtract = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y })
const at = ({ x, y }: Point): Point => ({ x, y })

/** Recover the setup from the base variants and the attachment points that partrig kept on the drawings. */
export function partrigSetup(layer: RigPartLayer, header: PartrigPartsJson, frameId: string): RigPartLayer & { skeleton: RigSkeleton } {
  const shapes = new Map(layer.shapes.map((shape) => [shape.id, shape]))
  const parts = new Map(layer.parts.map((part) => [part.id, part]))
  const cuts = Object.values(layer.frames)
  // A cut that shows all the base variants provides a common origin for every part.
  const bases = new Set(layer.parts.map(({ baseShape }) => baseShape))
  const common = cuts.find((cut) => cut.length === parts.size && cut.every(({ shapeId }) => bases.has(shapeId)))
  const placements = new Map<string, RigPlacement>()
  const joints = new Map<string, { anchor: Point; pivot: Point }>()
  const bones: RigSkeleton['bones'] = []
  const visiting = new Set<string>()

  function place(id: string): RigPlacement {
    const placed = placements.get(id)
    if (placed) return placed
    const part = parts.get(id)
    const shape = shapes.get(part?.baseShape ?? '')
    if (!part || !shape) throw new Error(`partrig: ${id}의 부위나 기준 모양을 찾을 수 없습니다`)
    if (visiting.has(id)) throw new Error(`partrig: ${id}의 부모 연결이 원을 이룹니다`)
    visiting.add(id)
    const parent = part.parent === null ? null : place(part.parent)
    const sample = common?.find((p) => p.partId === id) ??
      cuts.find((cut) => cut.some((p) => p.shapeId === shape.id))?.find((p) => p.shapeId === shape.id)
    const first = sample ?? cuts.find((cut) => cut.some((p) => p.partId === id))?.find((p) => p.partId === id)
    const ref = shape.pivot ?? origin
    const hang = parent ? shapes.get(parent.shapeId)?.anchors?.[id] : undefined
    const inherited = parent && hang ? add(parent, hang) : null
    const position = common && sample ? at(sample)
      : inherited ? subtract(add(inherited, sample?.offset ?? origin), ref)
        : first ? subtract(add(first, shapes.get(first.shapeId)?.pivot ?? origin), ref) : origin
    const pivot = add(position, ref)
    const placement: RigPlacement = { partId: id, shapeId: shape.id, ...position, z: 0, swap: {} }
    if (inherited && (sample?.offset || !sample)) placement.offset = subtract(pivot, inherited)
    placements.set(id, placement)
    joints.set(id, { pivot, anchor: inherited ?? pivot })
    bones.push({ id, parent: part.parent, partId: id, pivot, radius: part.role === 'equip' ? 0 : 2 })
    visiting.delete(id)
    return placement
  }

  const ordered = layer.parts.map(({ id }) => place(id))
  const skeleton: RigSkeleton = {
    body: 'custom', groundY: header.ground_y, height: 1, bones, ik: {}, tips: {}, rest: null,
    slots: layer.parts.map(({ id, role }) => ({
      id, bone: id, bones: [id], shown: true, ...(role === 'fx' ? { fx: true } : {})
    }))
  }
  return {
    ...layer, skeleton, frames: { [frameId]: ordered },
    parts: layer.parts.map((part) => ({ ...part, ...joints.get(part.id)!, joint: part.id, bones: [part.id] }))
  }
}

/** Replay the existing drawings. A relative move is the offset from the parent's anchor; a fixed part keeps its canvas position. */
export function partrigMotionPlan(motion: Pick<PartrigMotionJson, 'repeat'>, layer: RigPartLayer, setup: RigSkeleton): RigMotionPlan {
  const shapes = new Map(layer.shapes.map((shape) => [shape.id, shape] as const))
  const base = new Map(layer.parts.map(({ id, baseShape }) => [id, baseShape]))
  const rest = new Map(setup.bones.map(({ id, pivot }) => [id, pivot]))
  const poses = Object.values(layer.frames).map((placements): RigPose => {
    const placed = new Map(placements.map((p) => [p.partId, p]))
    const pivots = new Map<string, Point>()
    const pose: RigPose = { rot: {}, world: {}, ik: {}, move: {}, attach: {}, order: {} }
    pose.order = Object.fromEntries(placements.filter(({ z }) => z !== 0).map(({ partId, z }) => [partId, z]))
    for (const { id, parent, pivot } of setup.bones) {
      const part = placed.get(id)
      const parentPart = parent === null ? undefined : placed.get(parent)
      const expected = parent === null ? pivot : add(pivots.get(parent)!, subtract(pivot, rest.get(parent)!))
      let target = expected
      if (!part) pose.attach[id] = null
      else {
        if (part.shapeId !== base.get(id)) pose.attach[id] = part.shapeId
        if (parentPart && part.offset) target = add(expected, part.offset)
        else {
          target = add(part, shapes.get(part.shapeId)?.pivot ?? origin)
          if (parentPart) (pose.fixedParts ??= []).push(id)
        }
      }
      pose.move[id] = subtract(target, expected)
      pivots.set(id, target)
    }
    return pose
  })
  return { poses, cuts: poses.map((pose) => ({ turn: Object.keys(pose.order).length > 0 })), ground: 'none', loop: motion.repeat !== 1, travel: 0, hit: null, reconstructed: true }
}
