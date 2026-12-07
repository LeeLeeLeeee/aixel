import type { RigMotionPlan, RigPose } from '../../../shared/rig'
import type { Point, RigPartLayer, RigPlacement, RigSkeleton } from './document'
import type { PartrigPartsJson } from './rigFolder'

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

/** Counter-clockwise on screen (y grows down), as `rig2d.rot`. */
function rotate(v: Point, degrees: number): Point {
  const c = Math.cos((degrees * Math.PI) / 180)
  const s = Math.sin((degrees * Math.PI) / 180)
  return { x: v.x * c + v.y * s, y: -v.x * s + v.y * c }
}

/** Python's `round`: halves go to the even neighbour. */
function roundHalfEven(n: number): number {
  const floor = Math.floor(n)
  const diff = n - floor
  if (Math.abs(diff - 0.5) > 1e-9) return Math.round(n)
  return floor % 2 === 0 ? floor : floor + 1
}

const tenth = (n: number): number => Math.round(n * 10) / 10

/**
 * Replay the existing drawings as rig poses. A turned variant (`p130_5`) becomes the bone's turn, so the bones stand
 * where the cut draws its pivots and a further turn starts from the cut's pose; the variant itself is reused as the
 * drawing for that angle. Bones follow `rig2d.solve`: a child sits at its parent's pivot plus the setup distance turned
 * by the parent's angle, plus `move`. A relative move is the cut's offset from the parent's anchor (minus any cell
 * by which partrig's anchor differs from the turned setup distance, so the build still lands on the drawn cell); a part
 * placed on the canvas keeps its position (`fixedParts`). A variant without an angle in its name is shown by `attach`.
 */
export function partrigMotionPlan(loop: boolean, layer: RigPartLayer, setup: RigSkeleton): RigMotionPlan {
  const shapes = new Map(layer.shapes.map((shape) => [shape.id, shape] as const))
  const base = new Map(layer.parts.map(({ id, baseShape }) => [id, baseShape]))
  const rest = new Map(setup.bones.map(({ id, pivot }) => [id, pivot]))
  const poses = Object.values(layer.frames).map((placements): RigPose => {
    const placed = new Map(placements.map((p) => [p.partId, p]))
    const world = new Map<string, number>()
    const solved = new Map<string, Point>()
    const chosen = new Map<string, Point>()
    const pose: RigPose = { rot: {}, world: {}, ik: {}, move: {}, attach: {}, order: {} }
    pose.order = Object.fromEntries(placements.filter(({ z }) => z !== 0).map(({ partId, z }) => [partId, z]))
    for (const { id, parent, pivot } of setup.bones) {
      const part = placed.get(id)
      const shape = part ? shapes.get(part.shapeId) : undefined
      const parentPart = parent === null ? undefined : placed.get(parent)
      const parentWorld = parent === null ? 0 : world.get(parent) ?? 0
      const setupGap = parent === null ? origin : subtract(pivot, rest.get(parent)!)
      const expected = parent === null ? pivot : add(solved.get(parent)!, rotate(setupGap, parentWorld))
      let drawnAt = parentWorld
      let target: Point | null = null
      if (!part || !shape) pose.attach[id] = null
      else {
        const angle = part.shapeId === base.get(id) ? 0 : shape.angle
        if (angle === null) pose.attach[id] = part.shapeId
        drawnAt = angle ?? 0
        const actual = add(part, shape.pivot ?? origin)
        const parentShape = parentPart ? shapes.get(parentPart.shapeId) : undefined
        if (parentPart && parentShape && part.offset) {
          const hang = parentShape.anchors?.[id]
          const turned = rotate(setupGap, parentWorld)
          const drift = hang ? subtract(subtract(hang, parentShape.pivot ?? origin), { x: roundHalfEven(turned.x), y: roundHalfEven(turned.y) }) : origin
          const parentActual = add(parentPart, parentShape.pivot ?? origin)
          target = subtract(add(chosen.get(parent!)!, subtract(actual, parentActual)), drift)
        } else {
          target = actual
          if (parentPart) (pose.fixedParts ??= []).push(id)
        }
      }
      const turn = tenth(drawnAt - parentWorld)
      if (turn !== 0) pose.rot[id] = turn
      world.set(id, parentWorld + turn)
      const move = target ? { x: Math.round(target.x - expected.x), y: Math.round(target.y - expected.y) } : origin
      if (move.x !== 0 || move.y !== 0) pose.move[id] = move
      const bone = add(expected, move)
      solved.set(id, bone)
      chosen.set(id, target ?? { x: roundHalfEven(bone.x), y: roundHalfEven(bone.y) })
    }
    return pose
  })
  return { poses, cuts: poses.map((pose) => ({ turn: Object.keys(pose.order).length > 0 })), ground: 'none', loop, travel: 0, hit: null, reconstructed: true }
}
