/**
 * M10e 「새로 그릴 모양」 (design 5-5): what a foreshortened group is drawn from. The guide is the model part alone in
 * the group's first cut, turned back to the rest pose's direction so it lies over the part's rest shape; the seed is
 * the rest shape pulled to the group's length along its bone, the first draft an AI or a person redraws. Both are in
 * the new shape's own cells, pivot on the bone's joint, as the build turns it with the bone.
 */
import { Vector3 } from 'three'
import { motionGround, motionPose } from '../../../shared/bodyMotion'
import type { MannequinFit } from '../../../shared/mannequin'
import { cameraFor, partMask, partSilhouettes, posedModel, toScreen } from '../../../shared/mannequinModel'
import type { MotionDoc } from '../../../shared/mannequinMotion'
import type { ShortGroup } from '../../../shared/motions'
import { blankImage, pixelAt, setPixel, type Rgba } from '../../png'
import type { Point, RigSkeleton } from './document'
import { modelBoneMap } from './modelPose'
import { rotate } from './rigSolve'

/** The group's guide on the canvas: cells the model part covers, turned back to the rest direction about the joint. */
export function shortGuide(fit: MannequinFit, motion: MotionDoc, skeleton: RigSkeleton, group: ShortGroup, width: number, height: number): Uint8Array {
  const modelPart = modelBoneMap(skeleton, fit).get(group.bone)
  const bone = skeleton.bones.find((b) => b.id === group.bone)
  const index = motion.cuts.findIndex((c) => c.id === group.guideCut)
  if (!modelPart || !bone || index < 0) throw new Error(`${group.key} 묶음의 가이드를 만들 모형 부위나 컷이 없습니다`)
  const model = posedModel(fit, motionPose(fit, motion, index, undefined, false), motionGround(motion))
  let silhouette: Uint8Array | undefined
  if (group.reveal) {
    const mask = partMask(fit, model, width, height)
    const id = mask.parts.indexOf(group.reveal.modelPart) + 1
    silhouette = mask.cells.map((cell) => Number(cell === id))
  } else silhouette = partSilhouettes(fit, model, width, height).get(modelPart)
  if (!silhouette) throw new Error(`모형에 부위 ${modelPart}가 없습니다`)
  const joint = toScreen(fit, cameraFor(fit.view), new Vector3().applyMatrix4(model.world.get(modelPart)!))
  // Cell edges → the cell whose centre the joint is: the rig's pivot is a cell index.
  return turnBack(silhouette, width, height, { x: joint.x - 0.5, y: joint.y - 0.5 }, bone.pivot, group.turn)
}

/** `mask` (canvas cells) seen from the rest direction: cell P + d shows what the cut showed at J + rotate(d, turn). */
export function turnBack(mask: Uint8Array, width: number, height: number, joint: Point, pivot: Point, turn: number): Uint8Array {
  const out = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const d = rotate({ x: x - pivot.x, y: y - pivot.y }, turn)
      const sx = Math.round(joint.x + d.x)
      const sy = Math.round(joint.y + d.y)
      if (sx >= 0 && sy >= 0 && sx < width && sy < height && mask[sy * width + sx]) out[y * width + x] = 1
    }
  }
  return out
}

/**
 * The rest shape made `scale` times as long along `axis` (unit, shape cells) about its pivot, the way pixel limbs
 * are shortened by hand: the middle of the limb is cut out (or repeated) and both ends keep their outline. `length`
 * is the bone's length along the axis (pivot to the child joint); the cut is that length × (1 − scale).
 */
export function pullShape(image: Rgba, pivot: Point, anchors: Record<string, Point>, axis: Point, scale: number, length?: number): { image: Rgba; pivot: Point; anchors: Record<string, Point> } {
  const u = axis
  const v = { x: -u.y, y: u.x }
  const along = (p: Point): number => (p.x - pivot.x) * u.x + (p.y - pivot.y) * u.y
  const across = (p: Point): number => (p.x - pivot.x) * v.x + (p.y - pivot.y) * v.y
  const cells: Point[] = []
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) if (pixelAt(image, x, y)) cells.push({ x, y })
  if (!cells.length) return { image, pivot, anchors }
  const reach = Math.max(...cells.map(along))
  const bone = length ?? reach
  const mid = Math.max(1, bone / 2)
  const cut = bone * (1 - scale)
  // Source along for a target along: before the middle as drawn; past it moved back by the cut (shorter) or held on
  // the middle row while the extra length lasts (longer).
  const source = (t: number): number => cut >= 0 ? (t < mid - cut / 2 ? t : t + cut) : (t < mid ? t : t < mid - cut ? mid : t + cut)
  const target = (a: number): number => cut >= 0 ? (a < mid - cut / 2 ? a : a < mid + cut / 2 ? mid - cut / 2 : a - cut) : (a < mid ? a : a - cut)
  const place = (p: Point): Point => {
    const t = target(along(p))
    const c = across(p)
    return { x: pivot.x + t * u.x + c * v.x, y: pivot.y + t * u.y + c * v.y }
  }
  const moved = cells.map(place)
  const left = Math.floor(Math.min(pivot.x, ...moved.map((p) => p.x))) - 2
  const top = Math.floor(Math.min(pivot.y, ...moved.map((p) => p.y))) - 2
  const right = Math.ceil(Math.max(pivot.x, ...moved.map((p) => p.x))) + 2
  const bottom = Math.ceil(Math.max(pivot.y, ...moved.map((p) => p.y))) + 2
  const out = blankImage(right - left + 1, bottom - top + 1)
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      const p = { x: x + left, y: y + top }
      const s = source(along(p))
      const c = across(p)
      const sx = Math.round(pivot.x + s * u.x + c * v.x)
      const sy = Math.round(pivot.y + s * u.y + c * v.y)
      if (sx < 0 || sy < 0 || sx >= image.width || sy >= image.height) continue
      const color = pixelAt(image, sx, sy)
      if (color) setPixel(out, x, y, color)
    }
  }
  const shift = (p: Point): Point => {
    const q = place(p)
    return { x: Math.round(q.x) - left, y: Math.round(q.y) - top }
  }
  return { image: out, pivot: { x: pivot.x - left, y: pivot.y - top }, anchors: Object.fromEntries(Object.entries(anchors).map(([id, p]) => [id, shift(p)])) }
}

/** Guide cells in a shape's cells: canvas cell P + d (P the bone's rest pivot) is shape cell pivot + d. */
export function guideInShape(guide: Uint8Array, width: number, height: number, bonePivot: Point, shapePivot: Point): Point[] {
  const out: Point[] = []
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) if (guide[y * width + x]) out.push({ x: x - bonePivot.x + shapePivot.x, y: y - bonePivot.y + shapePivot.y })
  }
  return out
}

/** The shape on a canvas grown (with a cell of margin) to hold `cells` too: room to draw the whole guide. */
export function widenShape(image: Rgba, pivot: Point, anchors: Record<string, Point>, cells: Point[]): { image: Rgba; pivot: Point; anchors: Record<string, Point> } {
  const xs = [0, image.width - 1, ...cells.map((c) => c.x)]
  const ys = [0, image.height - 1, ...cells.map((c) => c.y)]
  const left = Math.min(0, Math.min(...xs) - 1)
  const top = Math.min(0, Math.min(...ys) - 1)
  const right = Math.max(image.width - 1, Math.max(...xs) + 1)
  const bottom = Math.max(image.height - 1, Math.max(...ys) + 1)
  if (left === 0 && top === 0 && right === image.width - 1 && bottom === image.height - 1) return { image, pivot, anchors }
  const out = blankImage(right - left + 1, bottom - top + 1)
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const color = pixelAt(image, x, y)
      if (color) setPixel(out, x - left, y - top, color)
    }
  }
  const shift = (p: Point): Point => ({ x: p.x - left, y: p.y - top })
  return { image: out, pivot: shift(pivot), anchors: Object.fromEntries(Object.entries(anchors).map(([id, p]) => [id, shift(p)])) }
}

const GUIDE = '#b9c7dc'
const JOINT = '#1b1b1b'

/**
 * The guide and the shape as the screen and the drawing run see them, in the shape's cells (grown to the guide):
 * the guide in a pale colour with the joint dark, and the shape drawn over the guide. `zoom` scales both.
 */
export function shortPictures(guideCells: Point[], shape: { image: Rgba; pivot: Point }, zoom: number): { guide: Rgba; over: Rgba } {
  const { width, height } = shape.image
  const guide = blankImage(width, height)
  for (const c of guideCells) if (c.x >= 0 && c.y >= 0 && c.x < width && c.y < height) setPixel(guide, c.x, c.y, GUIDE)
  const over = blankImage(width, height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = pixelAt(shape.image, x, y) ?? pixelAt(guide, x, y)
      if (color) setPixel(over, x, y, color)
    }
  }
  setPixel(guide, shape.pivot.x, shape.pivot.y, JOINT)
  return { guide: scaleUp(guide, zoom), over: scaleUp(over, zoom) }
}

function scaleUp(image: Rgba, zoom: number): Rgba {
  if (zoom === 1) return image
  const out = blankImage(image.width * zoom, image.height * zoom)
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      const color = pixelAt(image, Math.floor(x / zoom), Math.floor(y / zoom))
      if (color) setPixel(out, x, y, color)
    }
  }
  return out
}

/** The guide as text rows over the shape's cells (`#` guide, `.` outside), for the drawing run's prompt. */
export function guideRows(guideCells: Point[], width: number, height: number): string[] {
  const rows = Array.from({ length: height }, () => Array.from({ length: width }, () => '.'))
  for (const c of guideCells) if (c.x >= 0 && c.y >= 0 && c.x < width && c.y < height) rows[c.y][c.x] = '#'
  return rows.map((row) => row.join(''))
}
