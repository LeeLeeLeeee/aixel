import { limbEnd } from '../../shared/bodyMotion'
import type { MannequinFit } from '../../shared/mannequin'
import { cameraFor, projectJoints, toScreen, type PosedModel } from '../../shared/mannequinModel'
import type { RigPose } from '../../shared/rig'
import type { Point, RigSkeleton } from '../methods/pixel/document'
import { rotate, solveSkeleton, solvedCell } from '../methods/pixel/rigSolve'
import { blankImage, type Rgba } from '../png'

const delta = (a: Point, b: Point): Point => ({ x: b.x - a.x, y: b.y - a.y })
const length = ({ x, y }: Point) => Math.hypot(x, y)
const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y })
const round = ({ x, y }: Point): Point => ({ x: Math.round(x), y: Math.round(y) })

type Reach = { from: Point; to: Point; axes?: [Point, Point] }

/** Carry the model's limb vectors into the draft, anchored at the drawn shoulder. */
export function draftReach(fit: MannequinFit, model: PosedModel, name: string, support: string[], skeleton: RigSkeleton,
  bones: Map<string, string>, pose: RigPose): Map<string, Reach> {
  const chain = model.template.chains[name]
  const end = chain && limbEnd(model.template, chain[1])
  const reach = new Map<string, Reach>()
  if (!chain || !end || support.includes(end)) return reach
  const merged = end === chain[1]
  const ids = [...chain, end]
  const [upper, lower, tip] = ids.map(id => skeleton.bones.find(bone => bones.get(bone.id) === id))
  if (!upper || !lower || !tip) return reach
  const joints = projectJoints(fit, model)
  const [x, y, endJoint] = ids.map(id => joints.find(j => j.part === id && j.kind === 'joint'))
  const solved = solveSkeleton(skeleton, pose)
  const top = solved.get(upper.id)!, middle = solved.get(lower.id)!
  const a = solvedCell(top), b = solvedCell(middle)
  let c = solvedCell(solved.get(tip.id)!)
  let z: Point | undefined = endJoint
  if (merged) {
    const part = model.parts.find(part => part.id === end)
    const transform = model.world.get(end)
    if (!part || !transform) return reach
    const screen = toScreen(fit, cameraFor(fit.view), part.tip.clone().applyMatrix4(transform))
    z = { x: Math.floor(screen.x), y: Math.floor(screen.y) }
    const restTip = skeleton.tips[lower.id] ?? Object.values(skeleton.ik).find(ik => ik.bones[1] === lower.id)?.end
    if (restTip) c = solvedCell({ ...middle, pivot: add(middle.pivot, rotate(delta(lower.pivot, restTip), middle.angle)) })
  }
  if (!x || !y || !z) return reach
  const oldUpper = delta(a, b), oldLower = delta(b, c)
  const newUpper = delta(x, y), newLower = delta(y, z)
  // Two cells exceed the combined rounding error of the joint locations.
  if (length(delta(x, z)) - length(delta(a, c)) < 2 ||
      length(newUpper) + length(newLower) - length(oldUpper) - length(oldLower) < 2) return reach
  // Coincident screen cells still represent a segment. Use one cell along its
  // solved direction so the authored drawing can stretch without dividing by zero.
  const axes = (before: Point, after: Point, angle: number): Reach['axes'] =>
    length(after) ? [length(before) ? before : rotate({ x: 1, y: 0 }, angle), after] : undefined
  const elbow = add(a, newUpper), hand = add(elbow, newLower)
  reach.set(upper.id, { from: a, to: a, axes: axes(oldUpper, newUpper, top.angle) })
  reach.set(lower.id, { from: b, to: elbow, axes: axes(oldLower, newLower, middle.angle) })
  if (!merged) {
    reach.set(tip.id, { from: c, to: hand })
    for (const { id, parent } of skeleton.bones) {
      if (parent && reach.get(parent)?.from === c) reach.set(id, { from: c, to: hand })
    }
  }
  return reach
}

interface Tile extends Point {
  image: Rgba
  pivot?: Point
}

export function fitReach(tile: Tile, reach: Reach | undefined, canvas: Pick<Rgba, 'width' | 'height'>): Tile & { sourceCell?: (x: number, y: number) => Point } {
  if (!reach) return tile
  const { image, pivot, x, y } = tile
  const { from, to, axes } = reach
  if (!axes) return { ...tile, ...add(tile, delta(from, to)) }
  const [before, after] = axes
  const transform = (p: Point, origin: Point, target: Point, a: Point, b: Point): Point => {
    const d = delta(origin, p)
    const along = (d.x * a.x + d.y * a.y) / (a.x ** 2 + a.y ** 2)
    const across = (d.y * a.x - d.x * a.y) / (length(a) * length(b))
    return { x: target.x + b.x * along - b.y * across, y: target.y + b.y * along + b.x * across }
  }
  const corners = [x, x + image.width - 1].flatMap(a =>
    [y, y + image.height - 1].map(b => transform({ x: a, y: b }, from, to, before, after)))
  const left = Math.max(0, Math.floor(Math.min(...corners.map(p => p.x))))
  const top = Math.max(0, Math.floor(Math.min(...corners.map(p => p.y))))
  const right = Math.min(canvas.width - 1, Math.ceil(Math.max(...corners.map(p => p.x))))
  const bottom = Math.min(canvas.height - 1, Math.ceil(Math.max(...corners.map(p => p.y))))
  if (right < left || bottom < top) return { image: blankImage(0, 0), x: left, y: top }
  const turned = blankImage(right - left + 1, bottom - top + 1)
  const sourceCell = (col: number, row: number) =>
    delta(tile, round(transform({ x: col + left, y: row + top }, to, from, after, before)))
  for (let row = 0; row < turned.height; row++) {
    for (let col = 0; col < turned.width; col++) {
      const p = sourceCell(col, row)
      if (p.x < 0 || p.y < 0 || p.x >= image.width || p.y >= image.height) continue
      const i = (p.y * image.width + p.x) * 4
      turned.data.set(image.data.subarray(i, i + 4), (row * turned.width + col) * 4)
    }
  }
  const placedPivot = pivot && delta({ x: left, y: top }, round(transform(add(tile, pivot), from, to, before, after)))
  return { image: turned, x: left, y: top, pivot: placedPivot, sourceCell }
}
