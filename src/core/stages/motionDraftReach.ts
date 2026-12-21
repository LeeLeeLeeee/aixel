import { limbEnd } from '../../shared/bodyMotion'
import type { MannequinFit } from '../../shared/mannequin'
import { projectJoints, type PosedModel } from '../../shared/mannequinModel'
import type { RigPose } from '../../shared/rig'
import type { Point, RigSkeleton } from '../methods/pixel/document'
import { solveSkeleton, solvedCell } from '../methods/pixel/rigSolve'
import { blankImage, type Rgba } from '../png'

const delta = (a: Point, b: Point): Point => ({ x: b.x - a.x, y: b.y - a.y })
const length = ({ x, y }: Point) => Math.hypot(x, y)
const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y })
const round = ({ x, y }: Point): Point => ({ x: Math.round(x), y: Math.round(y) })

type Reach = { from: Point; to: Point; axes?: [Point, Point] }

/** The 2D rig's end-on rest lengths can clamp an authored reach well short of the model.
 * Carry the projected shoulder, elbow and end into this draft without widening the limbs. */
export function draftReach(fit: MannequinFit, model: PosedModel, name: string, support: string[], skeleton: RigSkeleton,
  bones: Map<string, string>, pose: RigPose): Map<string, Reach> {
  const chain = model.template.chains[name]
  const end = chain && limbEnd(model.template, chain[1])
  if (!chain || !end || support.includes(end) || end === chain[1]) return new Map()
  const ids = [...chain, end]
  const jointBones = ids.map(id => skeleton.bones.find(bone => bones.get(bone.id) === id)?.id)
  const joints = projectJoints(fit, model)
  const solved = solveSkeleton(skeleton, pose)
  const from = jointBones.map(id => id && solved.get(id)).map(bone => bone ? solvedCell(bone) : undefined)
  const to = ids.map(id => joints.find(j => j.part === id && j.kind === 'joint'))
  const [a, b, c] = from
  const [x, y, z] = to
  if (!a || !b || !c || !x || !y || !z) return new Map()
  const oldUpper = delta(a, b), oldLower = delta(b, c)
  const newUpper = delta(x, y), newLower = delta(y, z)
  // Two cells exceed the combined rounding error of the joint locations.
  if (length(delta(x, z)) - length(delta(a, c)) < 2 ||
      length(newUpper) + length(newLower) - length(oldUpper) - length(oldLower) < 2 ||
      [oldUpper, oldLower, newUpper, newLower].some(p => !length(p))) return new Map()
  const reach = new Map<string, Reach>([
    [jointBones[0]!, { from: a, to: x, axes: [oldUpper, newUpper] }],
    [jointBones[1]!, { from: b, to: y, axes: [oldLower, newLower] }],
    [jointBones[2]!, { from: c, to: z }]
  ])
  for (const { id, parent } of skeleton.bones) {
    if (parent && reach.get(parent)?.from === c) reach.set(id, { from: c, to: z })
  }
  return reach
}

interface Tile extends Point {
  image: Rgba
  pivot?: Point
}

export function fitReach(tile: Tile, reach?: Reach): Tile & { sourceCell?: (x: number, y: number) => Point } {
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
  const left = Math.floor(Math.min(...corners.map(p => p.x)))
  const top = Math.floor(Math.min(...corners.map(p => p.y)))
  const right = Math.ceil(Math.max(...corners.map(p => p.x)))
  const bottom = Math.ceil(Math.max(...corners.map(p => p.y)))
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
