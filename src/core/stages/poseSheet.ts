/**
 * W126: the model sheet an AI draws a whole motion from. The confirmed poses are shown on the reference picture's own
 * lengths, near limbs white and far ones grey (the parts' colours leaked into the drawings), and nothing is made from
 * the character's cut parts.
 */
import { setImmediate } from 'node:timers/promises'
import { Vector3 } from 'three'
import { bodyPoints, massOf } from '../../shared/bodyMass'
import { opaqueBox } from '../../shared/mannequinHandles'
import { cameraFor, partMask, posedModel, screenBounds, surfaceDepth, toScreen, type PosedModel } from '../../shared/mannequinModel'
import type { MannequinFit, MannequinTemplate } from '../../shared/mannequin'
import { projectDrawMotion, type DrawnHeldArm } from '../../shared/drawMotion'
import type { MotionDoc } from '../../shared/mannequinMotion'
import { projectMotion } from '../../shared/motionPoseChecks'
import type { PlanPose, PoseSize } from '../../shared/motionPlan'
import type { AssetHandle } from '../asset'
import { readLibraryVersion } from '../mannequinLibrary'
import type { ReferenceHead } from './referenceHead'
import { blankImage, pixelAt, setPixel, type Rgba } from '../png'

const NEAR = '#fafafa'
const FAR = '#a5a5ac'
const BODY = '#d7d7dc'
const INK = '#19191e'
/** Sheet dots per picture cell, at most. The model is cast at half the sheet's zoom and doubled. */
const SHEET_ZOOM = 8
/**
 * W133: the longest side (px) of a sheet the AI is sent. The image tool refused one of 11520×4608 (`invalid_image_file`) and
 * took one of 7680×4608; it names no limit, so this stays at about half of what it took.
 */
const SHEET_SIDE = 4096
/** Limbs this near in depth (키 단위) are both shown white. */
export const LEVEL = 0.02

interface Point { x: number; y: number }
export type PosedFrame = ReturnType<typeof projectMotion>[number]

/** The confirmed poses of the motion, as this direction sees them. */
export async function poseFrames(asset: AssetHandle, pose: PlanPose, arm: DrawnHeldArm = { arm: 'none' }): Promise<{ doc: MotionDoc; frames: PosedFrame[] }> {
  const saved = await readLibraryVersion(asset.lib, 'motion', pose.motionId, pose.version)
  if (saved.kind !== 'motion') throw new Error('동작 판을 찾지 못했습니다.')
  const doc = { ...saved, cuts: saved.cuts.map((cut) => ({ ...cut, support: pose.support[cut.id] })) }
  return { doc, frames: projectDrawMotion(pose.fit, doc, pose.amount, arm, saved) }
}

/** Limb name → its parts from the root end: each standing part's chain is a leg, any other sided chain an arm. */
export function limbsOf(template: MannequinTemplate) {
  const def = new Map(template.parts.map((part) => [part.id, part]))
  const limbs = new Map<string, { parts: string[]; leg: boolean; side: 'l' | 'r' }>()
  for (const part of template.parts) {
    if (!part.side) continue
    let top = part
    while (top.parent && def.get(top.parent)?.side === part.side) top = def.get(top.parent)!
    const limb = limbs.get(top.id) ?? { parts: [], leg: false, side: part.side }
    limb.parts.push(part.id)
    limb.leg ||= template.contacts.includes(part.id)
    limbs.set(top.id, limb)
  }
  return limbs
}

/** A person's two legs and a head, standing with the head above the hips: the lengths can be read from the picture. */
function measurable({ template, world }: PosedModel): boolean {
  const limbs = [...limbsOf(template)]
  const legs = limbs.filter(([, { leg }]) => leg)
  if (!template.parts.some(({ id }) => id === 'head') || legs.length !== 2 || legs.length === limbs.length) return false
  const at = (id: string): Vector3 => new Vector3().setFromMatrixPosition(world.get(id)!)
  const up = at('head').sub(at(legs[0][0]).add(at(legs[1][0])).divideScalar(2))
  return up.y > Math.hypot(up.x, up.z)
}

export const jointAt = (fit: MannequinFit, model: PosedModel, id: string) =>
  toScreen(fit, cameraFor(fit.view), new Vector3().setFromMatrixPosition(model.world.get(id)!))

function middle(fit: MannequinFit, model: PosedModel, leg: boolean): Point {
  const points = [...limbsOf(model.template)].filter(([, limb]) => limb.leg === leg).map(([id]) => jointAt(fit, model, id))
  return { x: points.reduce((sum, p) => sum + p.x, 0) / points.length, y: points.reduce((sum, p) => sum + p.y, 0) / points.length }
}

/** The parts of the arms that point along the view, as arms spread wide do when the body is seen from its side. */
export function armsAlongView(fit: MannequinFit, model: PosedModel): Set<string> {
  // On the ground: from above, such an arm still rises or hangs in the picture.
  const ahead = cameraFor(fit.view).d.clone().setY(0).normalize()
  const at = (id: string): Vector3 => new Vector3().setFromMatrixPosition(model.world.get(id)!)
  return new Set([...limbsOf(model.template).values()].flatMap(({ leg, parts }) => {
    const arm = at(parts.at(-1)!).sub(at(parts[0]))
    return !leg && Math.abs(arm.dot(ahead)) > 0.75 * arm.length() ? parts : []
  }))
}

const only = (model: PosedModel, ids: readonly string[]): PosedModel =>
  ({ ...model, parts: model.parts.map((part) => ids.includes(part.id) ? part : { ...part, prims: [] }) })

/** Lowest edge of the parts, in the fit's cells, wherever the canvas ends. */
function lowest(fit: MannequinFit, model: PosedModel, ids: readonly string[]): number {
  const size = Math.ceil(fit.scale * 4)
  const at = jointAt(fit, model, ids[0])
  const shift = { x: size / 2 - at.x, y: size / 2 - at.y }
  const mask = partMask({ ...fit, ground: { x: fit.ground.x + shift.x, y: fit.ground.y + shift.y } }, only(model, ids), size, size)
  for (let i = mask.cells.length - 1; i >= 0; i--) if (mask.cells[i]) return Math.floor(i / size) + 1 - shift.y
  return at.y
}

/** The painted run through `x` on a row, or null. */
function runAt(picture: Rgba, x: number, y: number): [number, number] | null {
  const painted = (at: number): boolean => at >= 0 && at < picture.width && pixelAt(picture, at, y) !== null
  if (!painted(x)) return null
  let [left, right] = [x, x]
  while (painted(left - 1)) left--
  while (painted(right + 1)) right++
  return [left, right]
}

/**
 * The head's first and last column in the rows above `bottom`, and the row it ends at. W132: under a 모형 set a little low the
 * shoulders and held-out arms are in these rows too. They start in the lower half, far wider than all above, and stay so
 * to the end; a hat's brim narrows again to the face.
 */
function headSpan(picture: Rgba, box: Edges, bottom: number): Edges | null {
  const rows: { y: number; left: number; right: number }[] = []
  for (let y = box.top; y < bottom; y++) {
    const xs: number[] = []
    for (let x = box.left; x <= box.right; x++) if (pixelAt(picture, x, y)) xs.push(x)
    if (xs.length) rows.push({ y, left: xs[0], right: xs.at(-1)! })
  }
  if (!rows.length) return null
  const widths = rows.map(({ left, right }) => right - left + 1)
  const body = rows.findIndex((_, at) => at >= rows.length / 2 && Math.min(...widths.slice(at)) > Math.max(...widths.slice(0, at)) * 1.5)
  const head = body < 0 ? rows : rows.slice(0, body)
  return { left: Math.min(...head.map(({ left }) => left)), right: Math.max(...head.map(({ right }) => right)), top: box.top,
    bottom: body < 0 ? bottom : rows[body].y }
}

/** The row where the legs part, when the picture stands with a gap between them. */
function crotch(picture: Rgba, box: { left: number; right: number; top: number; bottom: number }): number | null {
  let top: number | null = null
  for (let y = box.bottom - 1; y > (box.top + box.bottom) / 2; y--) {
    const runs: [number, number][] = []
    for (let x = box.left; x <= box.right; x++) {
      const run = runAt(picture, x, y)
      if (!run) continue
      runs.push(run)
      x = run[1]
    }
    // Two legs of about one width; a hanging hand beside them is a third run.
    if (runs.length < 2) break
    top = y
  }
  return top
}

/** The row the 모형 stands on in its own picture, or null for a body without feet. */
export function soleRow(fit: MannequinFit): number | null {
  const model = posedModel(fit)
  return model.template.contacts.length ? Math.round(lowest(fit, model, model.template.contacts)) - 1 : null
}

export interface PoseBase { fit: MannequinFit; picture: Rgba }

/**
 * How the direction's picture differs from its 모형. The base picture shows the whole body from the front with its legs
 * apart, so the shares of the height (chin, shoulder, hip) are read there and looked for in this picture. Undefined: a
 * body that does not stand so, or lengths no such body has (W133); the 모형 is then drawn as it was fitted.
 */
export function measurePose(base: PoseBase, fit: MannequinFit, picture: Rgba): PoseSize | undefined {
  const drawn = posedModel(base.fit)
  const { contacts, parts } = drawn.template
  if (!measurable(drawn)) return undefined
  const from = opaqueBox(base.picture)
  const to = opaqueBox(picture)
  if (!from || !to) return undefined
  const height = from.bottom - from.top + 1
  const share = (to.bottom - to.top + 1) / height
  const row = (at: number): number => to.top + (at - from.top) * share
  const hip0 = middle(base.fit, drawn, true)
  const parted = crotch(base.picture, from)
  // The hip joint is a little above where the legs part.
  const hipRow = parted === null ? hip0.y : Math.max(hip0.y, parted - height * 0.05)
  const chinRow = lowest(base.fit, drawn, ['head'])
  const shoulderRow = Math.min(hipRow - 2, Math.max(middle(base.fit, drawn, false).y, chinRow + height * 0.04))

  const rest = posedModel(fit)
  const hip = middle(fit, rest, true)
  const shoulder = middle(fit, rest, false)
  const leg = share * (from.bottom + 1 - hipRow) / (lowest(fit, rest, contacts) - hip.y)

  const middleX = Math.round((to.left + to.right) / 2)
  const waist: number[] = []
  for (let y = Math.ceil(row((shoulderRow * 2 + hipRow) / 3)); y <= row(hipRow); y++) {
    const run = runAt(picture, Math.round(hip.x), y) ?? runAt(picture, middleX, y)
    if (run) waist.push(run[1] - run[0] + 1)
  }
  waist.sort((a, b) => a - b)
  const trunk = parts.filter(({ side, id }) => !side && id !== 'head').map(({ id }) => id)
  const body = waist[waist.length >> 1] / widthOf(fit, rest, trunk)
  // A held-out arm shows its whole length in the base picture; one that hangs keeps the legs' share.
  const arms = [...limbsOf(drawn.template).values()].filter((limb) => !limb.leg).flatMap((limb) => limb.parts)
  const reach = widthOf(base.fit, drawn, arms)
  const arm = reach > widthOf(base.fit, drawn, trunk) * 2 ? share * (from.right - from.left + 1) / reach : leg

  const bottom = row(chinRow)
  // The hands can reach the chin's rows; the head is read above them.
  const { left, right } = headSpan(picture, to, to.top + (bottom - to.top) * 0.75)!
  const raise = share * (hipRow - shoulderRow) / (hip.y - shoulder.y)
  if (!(body > 0.4 && body < 2.2) || ![arm, leg].every((value) => value > 0.4 && value < 1.6) || !(raise > 0.2 && raise < 1.6)) return undefined
  const neck = jointAt(fit, rest, 'head')
  const joint = { x: hip.x + (neck.x - hip.x) * raise, y: row(hipRow) - (hip.y - neck.y) * raise }
  const round = (value: number): number => Math.round(value * 1000) / 1000
  return { body: round(body), arm: round(arm), leg: round(leg), shoulder: round(raise), hip: round(share * (from.bottom + 1 - hipRow)), head: {
    width: right - left + 1, height: round(bottom - to.top), x: round((left + right + 1) / 2 - joint.x), bottom: round(bottom - joint.y)
  } }
}

function widthOf(fit: MannequinFit, model: PosedModel, ids: readonly string[]): number {
  const { left, right } = screenBounds(fit, only(model, ids))
  return right - left
}

/** `fit` scaled by `k`, its point `from` put at `to`. */
const about = (fit: MannequinFit, k: number, from: Point, to: Point): MannequinFit =>
  ({ ...fit, scale: fit.scale * k, ground: { x: to.x - k * (from.x - fit.ground.x), y: to.y - k * (from.y - fit.ground.y) } })

type Place = (cut: number, part: string) => MannequinFit

type DrawingPose = PlanPose & { drawHeadSize?: PoseSize['head'] }
const headSize = (pose: DrawingPose) => pose.drawHeadSize ?? pose.size?.head

export interface Edges { left: number; right: number; top: number; bottom: number }

/** The shift that brings low…high inside 0…size with a cell to spare, or as near as it goes when it is longer. */
function into(low: number, high: number, size: number): number {
  if (low >= 0 && high <= size) return 0
  if (high - low > size - 2) return Math.round((size - low - high) / 2)
  return low < 1 ? Math.ceil(1 - low) : high > size - 1 ? Math.floor(size - 1 - high) : 0
}

/** The edges of `parts` where `place` puts them. */
function edgesOf(place: Place, model: PosedModel, cut: number, parts: readonly string[]): Edges {
  const boxes = parts.map((id) => screenBounds(place(cut, id), only(model, [id])))
  return {
    left: Math.min(...boxes.map(({ left }) => left)), right: Math.max(...boxes.map(({ right }) => right)),
    top: Math.min(...boxes.map(({ top }) => top)), bottom: Math.max(...boxes.map(({ bottom }) => bottom))
  }
}

/** The model's body span in each cut, on the same scale as its drawing guide. */
export function poseHeights(pose: PlanPose, frames: PosedFrame[], canvas: { width: number; height: number }): number[] {
  const place = posePlacer(pose, frames, canvas)
  return frames.map(({ model }, cut) => {
    const parts = model.template.parts.map(({ id }) => id).filter(id => id !== 'head' || !pose.size)
    const body = edgesOf(place, model, cut, parts)
    const face = pose.size ? headBounds(head(pose, model, place, cut)) : body
    const height = Math.round(Math.min(canvas.height, Math.max(body.bottom, face.bottom)) - Math.max(0, Math.min(body.top, face.top)))
    if (pose.size || height > 24) return height
    // A thin folded wing or tail can extend past the body in a small guide.
    const zoom = SHEET_ZOOM / 2
    const width = canvas.width * zoom
    const { cells } = partMask(zoomed(place(cut, ''), zoom), model, width, canvas.height * zoom)
    let top = -1, bottom = -1
    for (let y = 0; y < canvas.height * zoom; y++) {
      let run = 0
      for (let x = 0; x < width; x++) {
        run = cells[y * width + x] ? run + 1 : 0
        if (run < 3 * zoom) continue
        if (top < 0) top = y
        bottom = y
        break
      }
    }
    return top < 0 ? height : Math.round((bottom - top + 1) / zoom)
  })
}

/** `placed`, kept inside the sheet's cell (W133). */
export function posePlacer(pose: DrawingPose, frames: PosedFrame[], { width, height }: { width: number; height: number }): Place {
  const place = placed(pose, frames)
  if (!pose.size) return wholeInCell(pose, frames, { width, height }, place(0, ''))
  // A cut whose head or trunk left the picture's side (a roll moves along) is shifted back into it.
  const shifts = frames.map(({ model, support }, cut) => {
    const limbs = [...limbsOf(model.template).values()].flatMap(({ parts }) => parts)
    const lying = !support.length && headTilt(pose, model) ? [headBounds(head(pose, model, place, cut))] : []
    const across = (parts: string[]): { left: number; right: number; top: number; bottom: number } => {
      const boxes = [...parts.filter((id) => !pose.drawHeadSize || id !== 'head').map((id) => screenBounds(place(cut, id), only(model, [id]))), ...lying]
      if (pose.drawHeadSize && !lying.length && parts.includes('head')) boxes.push(headBounds(head(pose, model, place, cut)))
      return { left: Math.min(...boxes.map(({ left }) => left)), right: Math.max(...boxes.map(({ right }) => right)), top: Math.min(...boxes.map(({ top }) => top)), bottom: Math.max(...boxes.map(({ bottom }) => bottom)) }
    }
    const all = model.template.parts.map(({ id }) => id)
    // A body lying down shows its arms and legs too, not only its head and trunk.
    const body = across(lying.length ? all : all.filter((id) => !limbs.includes(id)))
    // Seen from above, what lies nearer is lower: a body lying toward the viewer is moved up into the picture (W134), one away from it down.
    const y = lying.length ? Math.min(Math.max(0, Math.ceil(1 - body.top)), Math.floor(height - 1 - body.bottom)) : 0
    if (body.left >= 0 && body.right <= width) return { x: 0, y }
    const { left, right } = across(all)
    if (right - left > width - 2) return { x: Math.round((width - left - right) / 2), y }
    return { x: left < 1 ? Math.ceil(1 - left) : right > width - 1 ? Math.floor(width - 1 - right) : 0, y }
  })
  return (cut, part) => {
    const fit = place(cut, part)
    const { x, y } = shifts[cut]
    return x || y ? { ...fit, ground: { x: fit.ground.x + x, y: fit.ground.y + y } } : fit
  }
}

/**
 * A 모형 drawn as fitted, whole in its cell. A cut in the air is moved, as the pixel step moves its picture. A standing
 * one keeps its floor line, so where it reaches over the top the whole motion is drawn smaller, every cut alike.
 */
function wholeInCell(pose: PlanPose, frames: PosedFrame[], { width, height }: { width: number; height: number }, fit: MannequinFit): Place {
  const floor = { x: fit.ground.x, y: pose.floor + 1 }
  const cuts = frames.map(({ model, support }) => ({ ...screenBounds(fit, model), stands: support.length > 0 }))
  const less = (length: number, size: number): number => length > size ? (size - 2) / length : 1
  const k = Math.min(...cuts.flatMap(({ left, right, top, bottom, stands }) => [less(right - left, width),
    !stands ? less(bottom - top, height) : top < 0 ? (floor.y - 1) / (floor.y - top) : 1]))
  const small = cuts.map(({ left, right, top, bottom, stands }) => ({
    left: floor.x + (left - floor.x) * k, right: floor.x + (right - floor.x) * k,
    top: floor.y + (top - floor.y) * k, bottom: floor.y + (bottom - floor.y) * k, stands
  }))
  // A motion all in the air moves together first, so its body jumps no more than it has to.
  const together = small.some(({ stands }) => stands) ? 0
    : into(Math.min(...small.map(({ top }) => top)), Math.max(...small.map(({ bottom }) => bottom)), height)
  const fits = small.map(({ left, right, top, bottom, stands }) => about(fit, k, floor, {
    x: floor.x + into(left, right, width), y: floor.y + (stands ? 0 : together + into(top + together, bottom + together, height))
  }))
  return (cut) => fits[cut]
}

/** W233: where the weight of each cut's body is on the model sheet (canvas cells), moved as the sheet moved the cut, and the cells one 키 takes there. */
export function sheetMiddles(pose: DrawingPose, frames: PosedFrame[], canvas: { width: number; height: number }): { scale: number; middles: Point[] } {
  const place = posePlacer(pose, frames, canvas)
  const camera = cameraFor(pose.fit.view)
  const fit: MannequinFit = pose.size ? pose.fit : place(0, '')
  const size = pose.size && { ...pose.size, head: headSize(pose)! }
  const limbs = new Set([...limbsOf(frames[0].model.template).values()].flatMap(({ parts }) => parts))
  return { scale: fit.scale, middles: frames.map(({ model }, cut) => {
    const [plain, drawn] = [bodyPoints(pose.fit, model), bodyPoints(pose.fit, model, size)]
    // The same spot of the trunk in space and on the sheet tells how far the sheet moved the body.
    const trunk = ({ part }: { part: string }): boolean => !pose.size || !limbs.has(part) && part !== 'head'
    const spot = plain.edges.find(trunk)!
    const [on, from] = [toScreen(place(cut, spot.part), camera, spot.at), toScreen(fit, camera, drawn.edges.find(trunk)!.at)]
    const { x, y } = toScreen(fit, camera, massOf(drawn.weights).middle)
    const across = x + on.x - from.x
    return { x: pose.mirror ? 2 * pose.fit.ground.x - across : across, y: y + on.y - from.y }
  }) }
}

/** W232: where the middle of each cut's drawn body is across the picture (cells from the model's ground point), before a cut that left the canvas is shifted back. */
export function poseMiddles(pose: PlanPose, frames: PosedFrame[]): number[] {
  // Wide enough for a body `root.z` puts anywhere, and all of it above the last row.
  const [width, height] = [Math.ceil(pose.fit.scale * 8), Math.ceil(pose.fit.scale * 5)]
  const { x, y } = pose.fit.ground
  const own = placed(pose, frames)
  const place: Place = (cut, part) => {
    const fit = own(cut, part)
    return { ...fit, ground: { x: fit.ground.x - x + width / 2, y: fit.ground.y - y + height * 0.8 } }
  }
  return frames.map(({ model }, cut) => {
    const owner = new Uint8Array(width * height)
    for (const { id } of model.template.parts) {
      if (id === 'head' && pose.size) continue
      partMask(place(cut, id), only(model, [id]), width, height).cells.forEach((cell, i) => { if (cell) owner[i] = 1 })
    }
    if (pose.size) drawHead(owner, width, height, 1, 1, head(pose, model, place, cut))
    let [count, sum] = [0, 0]
    owner.forEach((cell, i) => {
      if (!cell) return
      count++
      sum += i % width + 0.5
    })
    return count ? sum / count - width / 2 : 0
  })
}

/** `up`, `across`: cells past the canvas (0: inside). `part`: what reaches highest. `stands`: the cut keeps its feet on the floor row. */
export interface Outside { up: number; across: number; part: string; stands: boolean }

/** How far each cut, at the character's own size, reaches past the canvas its picture must fit in; null when it fits. */
export function cutsOutside(pose: DrawingPose, frames: PosedFrame[], { width, height }: { width: number; height: number }, strictBounds = false): (Outside | null)[] {
  const measured = !!pose.size
  const measuredHead = !!headSize(pose)
  const place = measured ? posePlacer(pose, frames, { width, height }) : placed(pose, frames)
  // Less than half a cell paints nothing.
  const past = (cells: number, spare: number): number => cells > spare ? Math.ceil(cells) : 0
  return frames.map(({ model, support }, cut) => {
    const parts = model.template.parts.map(({ id }) => id)
    const { left, right, bottom } = edgesOf(place, model, cut, parts.filter((id) => !measuredHead || id !== 'head'))
    const tops = parts.map((id) => ({ id, top: measuredHead && id === 'head' ? headBounds(head(pose, model, place, cut)).top : edgesOf(place, model, cut, [id]).top }))
    const { id: part, top } = tops.reduce((a, b) => b.top < a.top ? b : a)
    const stands = support.length > 0
    // The pixel step puts every standing cut's feet on the floor row, however far the body came forward on the screen (W148).
    const absolute = measured || strictBounds
    // For an unsupported model, wholeInCell shifts the cut up when it fits. The canvas only grows upwards.
    const below = !measured && bottom - top <= height ? 0 : bottom - height
    const up = stands ? past(bottom - top - (pose.floor + 1), 0.5) : absolute ? past(Math.max(-top, below), 0.5) : past(bottom - top - height, 1)
    const across = absolute ? past(Math.max(-left, right - width), 0.5) : past(right - left - width, 1)
    return up || across ? { up, across, part, stands } : null
  })
}

/** How each part of each cut is put on the picture: its group's own size, about the joint the group hangs from. */
function placed(pose: PlanPose, frames: PosedFrame[]): Place {
  const { fit, size, floor } = pose
  const settle = (soles: number[]): number => soles.length ? floor + 1 - Math.max(...soles) : 0
  if (!size) {
    const dy = settle(frames.flatMap(({ model, support }) => support.map((id) => lowest(fit, model, [id]))))
    const settled = { ...fit, ground: { ...fit.ground, y: fit.ground.y + dy } }
    return () => settled
  }
  const home = middle(fit, posedModel(fit), true)
  const hips = frames.map(({ model }) => middle(fit, model, true))
  const to = hips.map((hip) => ({ x: home.x + (hip.x - home.x) * size.leg, y: floor + 1 - size.hip + (hip.y - home.y) * size.leg }))
  // One shift for the whole motion, so the body's own rise and fall stays.
  const dy = settle(frames.flatMap(({ model, support }, i) => support.map((id) => to[i].y + (lowest(fit, model, [id]) - hips[i].y) * size.leg)))
  for (const point of to) point.y += dy
  const limbs = [...limbsOf(frames[0].model.template)]
  return (cut, part) => {
    const { model } = frames[cut]
    const limb = limbs.find(([, { parts }]) => parts.includes(part))
    const on = (point: Point): Point => ({ x: to[cut].x + (point.x - hips[cut].x) * size.shoulder, y: to[cut].y + (point.y - hips[cut].y) * size.shoulder })
    if (limb?.[1].leg) return about(fit, size.leg, hips[cut], to[cut])
    if (limb) {
      const joint = jointAt(fit, model, limb[0])
      // The shoulders keep the trunk's width.
      const at = { x: to[cut].x + (joint.x - hips[cut].x) * size.body, y: on(joint).y }
      return about(fit, size.arm, joint, at)
    }
    if (part === 'head') { const joint = jointAt(fit, model, 'head'); return about(fit, size.body, joint, on(joint)) }
    return about(fit, size.body, hips[cut], to[cut])
  }
}

/** Limb id → whether it is the far one of its pair (by the depth of its end, 키 단위). */
export interface LimbDepthPair { near: string; far: string; chain: string; leg: boolean; boot?: boolean }

function depthLimbs(fit: MannequinFit, model: PosedModel) {
  const { d } = cameraFor(fit.view)
  const limbs = [...limbsOf(model.template)].map(([id, limb]) => {
    const end = model.world.get(limb.parts.at(-1)!)!
    return { id, ...limb, depth: new Vector3().setFromMatrixPosition(end).dot(d) }
  })
  return limbs.flatMap((far) => {
    const near = limbs.find((other) => other.side !== far.side && other.leg === far.leg && other.id === mirrorId(far.id))
    return near && near.depth - far.depth > LEVEL ? [{ near, far }] : []
  })
}

export function farLimbs(fit: MannequinFit, model: PosedModel): Set<string> {
  return new Set(depthLimbs(fit, model).map(({ far }) => far.id))
}

export function limbDepthPairs(fit: MannequinFit, model: PosedModel): LimbDepthPair[] {
  // Straight front and back show both sides. A horizontal screen reflection preserves camera depth.
  if (Math.abs(cameraFor(fit.view).d.x) < LEVEL) return []
  return depthLimbs(fit, model).flatMap(({ near, far }) => far.parts.flatMap((id) =>
    near.parts.includes(mirrorId(id)) ? [{ near: mirrorId(id), far: id, chain: near.id, leg: far.leg, ...(far.leg && id === far.parts.at(-1) && { boot: true }) }] : []))
}

/** 「앞쪽 두 다리」: a limb pair's name on a body with more than one pair of legs. `model` stands straight, facing +z. */
export function limbPairName(model: PosedModel, chain: string): string | undefined {
  const limbs = limbsOf(model.template)
  const legs = [...limbs].filter(([id, { leg, side }]) => leg && side === 'l' && limbs.has(mirrorId(id)))
    .map(([id]) => ({ id, z: new Vector3().setFromMatrixPosition(model.world.get(id)!).z })).sort((a, b) => b.z - a.z)
  if (legs.length < 2) return undefined
  const at = legs.findIndex(({ id }) => id === chain || id === mirrorId(chain))
  if (at < 0) return model.template.chainKinds?.some((spec) => spec.kind === 'wing' && spec.parts.includes(chain)) ? '두 날개' : '두 팔'
  return at === 0 ? '앞쪽 두 다리' : at === legs.length - 1 ? '뒤쪽 두 다리' : `앞에서 ${at + 1}번째 두 다리`
}

const mirrorId = (id: string): string => id.replace(/(^|_)([lr])(?=_|$)/, (_, before: string, side: string) => before + (side === 'l' ? 'r' : 'l'))

/** Dots per picture cell for a sheet of `columns`×`rows` pictures: even, and lower only where the sheet would pass `SHEET_SIDE`. */
export function sheetZoom(canvas: { width: number; height: number }, { columns, rows }: { columns: number; rows: number }): number {
  const fits = Math.floor(SHEET_SIDE / Math.max(canvas.width * columns, canvas.height * rows) / 2) * 2
  return Math.max(2, Math.min(SHEET_ZOOM, fits))
}

/** W231: a far limb showing less than this share of itself is behind the body or the near limb. A walk's least far leg shows 0.44. */
const HIDDEN = 0.1

/** The far limbs hidden in a cut whose body is turned over; a body that is up has both its legs drawn as in the 기준 그림. */
export interface HiddenFar { arms: boolean; legs: boolean }

/** Keep small limbs readable when the model accompanies a drawing request. */
export const directPoseZoom = ({ width, height }: { width: number; height: number }): number =>
  Math.max(2, Math.min(8, Math.floor(640 / Math.max(width, height) / 2) * 2))

/** One picture per cut, `zoom` dots a cell. Game export can also collect the lowest rasterized support row, a drawing request which far limbs are hidden. */
export async function drawPoses(pose: DrawingPose, frames: PosedFrame[], canvas: { width: number; height: number }, zoom = SHEET_ZOOM, supportRows?: number[],
  hidden?: HiddenFar[]): Promise<Rgba[]> {
  const dot = zoom === 1 ? 1 : 2
  const cast = zoom / dot
  const place = posePlacer(pose, frames, canvas)
  const width = canvas.width * cast
  const height = canvas.height * cast
  const draw = ({ model, support }: PosedFrame, cut: number): Rgba => {
    const limbs = limbsOf(model.template)
    const far = farLimbs(pose.fit, model)
    const own = new Set([...limbs.values()].flatMap(({ parts }) => parts))
    const groups = [
      ...[...limbs].map(([id, { parts }]) => ({ parts, color: far.has(id) ? FAR : NEAR })),
      { parts: model.template.parts.map(({ id }) => id).filter((id) => !own.has(id) && (id !== 'head' || !headSize(pose))), color: BODY }
    ]
    const owner = new Uint8Array(width * height)
    const nearest = new Float64Array(width * height).fill(Infinity)
    const whole = groups.map(() => 0)
    if (supportRows && support.length) {
      // Measure each contacting part on its own so another part cannot hide its sole.
      const sole = Math.max(...support.map((part) => {
        const fit = zoomed(place(cut, part), cast)
        const { cells } = partMask(fit, only(model, [part]), width, height)
        const last = cells.findLastIndex(Boolean)
        return Math.floor(last / width)
      }))
      if (sole >= 0) supportRows[cut] = (sole + 1) * dot - 1
    }
    groups.forEach(({ parts }, g) => {
      const fit = zoomed(place(cut, parts[0]), cast)
      const alone = only(model, parts)
      const mask = partMask(fit, alone, width, height)
      const depth = surfaceDepth(fit, alone, width)
      mask.cells.forEach((cell, i) => {
        if (!cell) return
        whole[g]++
        const at = depth(mask.parts[cell - 1], i)
        if (at >= nearest[i]) return
        nearest[i] = at
        owner[i] = g + 1
      })
    })
    if (headSize(pose)) drawHead(owner, width, height, cast, groups.length + 1, head(pose, model, place, cut))
    if (hidden) {
      const seen = whole.map((_, g) => owner.reduce((sum, id) => sum + (id === g + 1 ? 1 : 0), 0))
      const all = (legs: boolean): boolean => {
        const shown = [...limbs].flatMap(([id, { leg }], g) => far.has(id) && leg === legs ? [seen[g] / Math.max(1, whole[g])] : [])
        return shown.length > 0 && shown.every((share) => share < HIDDEN)
      }
      const turned = model.world.has('head') && headTilt(pose, model) !== 0
      hidden[cut] = { arms: turned && all(false), legs: turned && all(true) }
    }
    const colors = [...groups.map(({ color }) => color), BODY]
    const image = blankImage(width * dot, height * dot)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const id = owner[y * width + x]
        if (!id) continue
        const edge = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
          const a = x + dx, b = y + dy
          return a < 0 || b < 0 || a >= width || b >= height || owner[b * width + a] !== id
        })
        for (let k = 0; k < dot * dot; k++) setPixel(image, x * dot + k % dot, y * dot + Math.floor(k / dot), edge ? INK : colors[id - 1])
      }
    }
    if (headSize(pose) && !pose.mirror) drawEyes(image, zoom, pose, model, head(pose, model, place, cut))
    return pose.mirror ? mirrored(image, pose.fit.ground.x * zoom) : image
  }
  const drawn: Rgba[] = []
  for (const [cut, frame] of frames.entries()) {
    // This runs in the app's main process: a big character's cuts must not hold the screen together.
    await setImmediate()
    drawn.push(draw(frame, cut))
  }
  return drawn
}

const zoomed = (fit: MannequinFit, zoom: number): MannequinFit =>
  ({ ...fit, scale: fit.scale * zoom, ground: { x: fit.ground.x * zoom, y: fit.ground.y * zoom } })

/** W134: a head leaning less than this on the screen is drawn upright; past it the body is falling or lying, and the head goes along. */
const TILTED = Math.PI / 4

/** How far the head leans to the right on the screen (radians); 0 while the body is up. */
export function headTilt(pose: PlanPose, model: PosedModel): number {
  const joint = model.world.get('head')
  if (!joint) return 0
  const { r, u } = cameraFor(pose.fit.view)
  const up = new Vector3(0, 1, 0).transformDirection(joint)
  // Past TILTED in space first: from above, a head nodding down can lean far on the screen while the body stands.
  if (Math.acos(Math.min(1, up.y)) < TILTED) return 0
  const tilt = Math.atan2(up.dot(r), up.dot(u))
  return Math.abs(tilt) < TILTED / 2 ? 0 : tilt
}

/** The measured head on its joint, `tilt` about its middle. */
function head(pose: DrawingPose, model: PosedModel, place: Place, cut: number) {
  const { width, height, x, bottom } = headSize(pose)!
  const joint = jointAt(place(cut, 'head'), model, 'head')
  const tilt = headTilt(pose, model)
  const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)]
  const y = bottom - height / 2
  const [cx, cy] = [joint.x + x * cos - y * sin, joint.y + x * sin + y * cos]
  return { left: cx - width / 2, right: cx + width / 2, top: cy - height / 2, bottom: cy + height / 2, tilt }
}

function headBounds({ left, right, top, bottom, tilt }: Box): Edges {
  const [cos, sin] = [Math.abs(Math.cos(tilt)), Math.abs(Math.sin(tilt))]
  const [cx, cy, rx, ry] = [(left + right) / 2, (top + bottom) / 2, (right - left) / 2, (bottom - top) / 2]
  // A rounded box reaches a little less than its corners.
  const [x, y] = [Math.max(rx * cos, ry * sin, 0.85 * (rx * cos + ry * sin)), Math.max(ry * cos, rx * sin, 0.85 * (ry * cos + rx * sin))]
  return { left: cx - x, right: cx + x, top: cy - y, bottom: cy + y }
}

type Box = ReturnType<typeof head>

/** Where a cut may be drawn (W166), in canvas cells, edges included. */
export interface CutArea {
  /** The model's box in the pose with what the 기준 그림 has beyond its standing model (a brim, a scarf). */
  aim: Edges
  /** `aim` and some room to spare, and at the sides the `aim` of the cuts before and after; the canvas and the floor row end it. */
  limit: Edges
  /** The row the top of the head should be on; null without a measured head or for a body lying down. */
  headTop: number | null
  turnedHead?: { x: number; y: number; tilt: number }
}

/** Each cut's area, and the head's box in the 기준 그림 (edges past the last cell). `spare`: share of the standing size. */
export async function cutAreas(pose: DrawingPose, frames: PosedFrame[], base: Rgba, spare: number, loop: boolean, reference?: Edges, referenceSize?: PoseSize['head']): Promise<{ areas: CutArea[]; head: Edges | null }> {
  const box = opaqueBox(base)
  if (!box) throw new Error('기준 그림이 비어 있습니다.')
  const standing = posedModel(pose.fit)
  const rest = [{ ...frames[0], model: standing, support: standing.template.contacts }]
  const boxes = async (list: PosedFrame[]) => (await drawPoses(pose, list, base, 2)).map((picture) => {
    const drawn = opaqueBox(picture)
    if (!drawn) throw new Error('모형이 캔버스 밖에 있습니다.')
    return { left: drawn.left >> 1, right: drawn.right >> 1, top: drawn.top >> 1, bottom: drawn.bottom >> 1 }
  })
  const [[stand], posed] = await Promise.all([boxes(rest), boxes(frames)])
  const beyond = [stand.left - box.left, box.right - stand.right, stand.top - box.top].map((cells) => Math.max(0, cells))
  const [side, up] = [Math.floor((box.right - box.left + 1) * spare), Math.floor((box.bottom - box.top + 1) * spare)]
  const place = posePlacer(pose, frames, base)
  const own = reference ?? headIn(pose, rest[0], posePlacer(pose, rest, base), base, box)
  /** The model's head, without the hat the 기준 그림 may have on it. */
  const bare = (at: Place, model: PosedModel, cut: number): number => screenBounds(at(cut, 'head'), only(model, ['head'])).top
  const headPose = referenceSize ? { ...pose, drawHeadSize: referenceSize } : pose
  const areas = frames.map(({ model }, cut): CutArea => {
    const at = posed[cut]
    const turned = !!own && headTilt(pose, model) !== 0
    const face = turned && headSize(headPose) ? head(headPose, model, place, cut) : null
    const x = face ? (face.left + face.right) / 2 : 0
    const [left, right, top] = turned ? beyond.map(() => Math.max(...beyond)) : beyond
    const inside = (edges: Edges): Edges => ({
      left: Math.max(0, edges.left), right: Math.min(base.width - 1, edges.right), top: Math.max(0, edges.top), bottom: Math.min(base.height - 1, Math.max(pose.floor, at.bottom))
    })
    const aim = { left: at.left - left, right: at.right + right, top: at.top - top, bottom: at.bottom }
    return {
      aim: inside(aim), limit: inside({ ...aim, left: aim.left - side, right: aim.right + side, top: aim.top - up }),
      ...(face && { turnedHead: {
        x: pose.mirror ? 2 * pose.fit.ground.x - x : x, y: (face.top + face.bottom) / 2,
        tilt: Math.round(face.tilt * 180 / Math.PI * (pose.mirror ? -1 : 1))
      } }),
      headTop: !own || turned ? null : headSize(headPose) ? Math.round(head(headPose, model, place, cut).top)
        : own.top + Math.round(bare(place, model, cut) - bare(posePlacer(pose, rest, base), standing, 0))
    }
  })
  // A scarf trails: where the legs come together it still reaches where it was a cut ago, or it would shorten and flicker.
  const near = (cut: number): CutArea[] => [cut - 1, cut + 1].flatMap((at) => areas[loop ? (at + areas.length) % areas.length : at] ?? [])
  return { head: own, areas: areas.map((area, cut) => ({ ...area, limit: { ...area.limit,
    left: Math.min(area.limit.left, ...near(cut).map(({ aim }) => aim.left)), right: Math.max(area.limit.right, ...near(cut).map(({ aim }) => aim.right))
  } })) }
}

/** The model editor shows the same lower edge used when there is no better source. */
export function modelChin(fit: MannequinFit, picture: Rgba) {
  const model = posedModel(fit)
  const box = opaqueBox(picture)
  if (!box || !model.world.has('head')) return null
  const { left, right } = screenBounds(fit, only(model, ['head']))
  const row = fit.chinRow ?? Math.max(box.top, Math.min(picture.height - 1, Math.round(lowest(fit, model, ['head'])) - 1))
  return { left: Math.max(0, Math.floor(left)), right: Math.min(picture.width, Math.ceil(right)), top: box.top, row }
}

/** Apply the reference at drawing time without changing the proportions frozen in the motion. */
export function drawingHead(pose: PlanPose, first: PosedFrame, base: Rgba, source: { chin: number | null; part?: ReferenceHead }):
{ pose: DrawingPose; reference?: ReferenceHead } {
  if (source.chin === null && !source.part) return { pose }
  const standing = posedModel(pose.fit)
  const box = opaqueBox(base)
  if (!box || !standing.world.has('head')) return { pose }
  const rest = { ...first, model: standing, support: standing.template.contacts }
  const place = posePlacer(pose, [rest], base)
  const legacy = headIn(pose, rest, place, base, box)
  const chin = modelChin(pose.fit, base)
  const fallback = legacy ?? (chin && { left: chin.left, right: chin.right, top: chin.top, bottom: chin.row + 1 })
  const reference = source.part ?? (fallback && source.chin !== null
    ? { box: { ...fallback, bottom: source.chin + 1 } } : undefined)
  if (!reference) return { pose }
  const { left, right, top, bottom } = reference.box
  if (right <= left || bottom <= top) return { pose }
  const at = jointAt(place(0, 'head'), standing, 'head')
  const middle = (left + right) / 2
  const drawHeadSize = { width: right - left, height: bottom - top,
    x: (pose.mirror ? 2 * pose.fit.ground.x - middle : middle) - at.x, bottom: bottom - at.y }
  return { pose: { ...pose, drawHeadSize }, reference }
}

/**
 * The head's box in the 기준 그림 (edges past the last cell). A character seen from one side only has no measured head: what is
 * above the model's shoulders stands in for it, as no arm moves there.
 */
function headIn(pose: PlanPose, { model }: PosedFrame, place: Place, base: Rgba, box: Edges): Edges | null {
  if (!model.template.parts.some(({ id }) => id === 'head')) return null
  if (pose.size) {
    const { left, right, top, bottom } = head(pose, model, place, 0)
    const flip = (x: number): number => pose.mirror ? 2 * pose.fit.ground.x - x : x
    const [from, to] = [flip(left), flip(right)].sort((a, b) => a - b)
    return { left: Math.max(0, Math.round(from)), right: Math.min(base.width, Math.round(to)), top: Math.max(0, Math.round(top)), bottom: Math.min(base.height, Math.round(bottom)) }
  }
  if (![...limbsOf(model.template).values()].some(({ leg }) => !leg)) return null
  const bottom = Math.round(middle(place(0, 'head'), model, false).y)
  const span = headSpan(base, box, bottom)
  return span && { left: span.left, right: span.right + 1, top: box.top, bottom: span.bottom }
}

function drawHead(owner: Uint8Array, width: number, height: number, cast: number, id: number, box: Box): void {
  const [cx, cy, rx, ry] = [(box.left + box.right) / 2, (box.top + box.bottom) / 2, (box.right - box.left) / 2, (box.bottom - box.top) / 2]
  const [cos, sin] = [Math.cos(box.tilt), Math.sin(box.tilt)]
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [dx, dy] = [(x + 0.5) / cast - cx, (y + 0.5) / cast - cy]
      const [a, b] = [(dx * cos + dy * sin) / rx, (dy * cos - dx * sin) / ry]
      // A rounded box: a big-headed character's hair fills more than an oval.
      if (a ** 4 + b ** 4 <= 1) owner[y * width + x] = id
    }
  }
}

/** Turned over about the body's middle, so the character stays where the picture has it. */
function mirrored(image: Rgba, axis: number): Rgba {
  const out = blankImage(image.width, image.height)
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const from = Math.round(2 * axis) - 1 - x
      if (from < 0 || from >= image.width) continue
      const at = (y * image.width + from) * 4
      out.data.set(image.data.subarray(at, at + 4), (y * image.width + x) * 4)
    }
  }
  return out
}

/** Two dots where the face looks, so a front, side and back view cannot be taken for each other. */
function drawEyes(image: Rgba, zoom: number, pose: PlanPose, model: PosedModel, box: Box): void {
  const { r, u, d } = cameraFor(pose.fit.view)
  const turn = model.world.get('head')!
  const half = (box.right - box.left) / 2
  for (const side of [-0.4, 0.4]) {
    const eye = new Vector3(side, 0, 0.9).transformDirection(turn)
    if (eye.dot(d) <= 0.1) continue
    const [cos, sin] = [Math.cos(box.tilt), Math.sin(box.tilt)]
    // Across the head as it stands on the screen, then turned with it.
    const across = (box.tilt ? eye.dot(r) * cos - eye.dot(u) * sin : eye.dot(r)) * half * 0.85
    const down = (box.bottom - box.top) * 0.18
    const x = (box.left + half + across * cos - down * sin) * zoom
    const y = ((box.top + box.bottom) / 2 + across * sin + down * cos) * zoom
    for (let dy = -zoom; dy <= zoom; dy++) {
      for (let dx = -zoom / 2; dx <= zoom / 2; dx++) {
        const [a, b] = [Math.round(x + dx), Math.round(y + dy)]
        if (a >= 0 && b >= 0 && a < image.width && b < image.height) setPixel(image, a, b, INK)
      }
    }
  }
}

/** The cuts on white in one grid, in the order of the drawing request's table. */
export function poseSheet(cuts: readonly Rgba[], columns: number): Rgba {
  const [{ width, height }] = cuts
  const sheet = blankImage(width * columns, height * Math.ceil(cuts.length / columns))
  sheet.data.fill(255)
  cuts.forEach((cut, i) => {
    const [x0, y0] = [(i % columns) * width, Math.floor(i / columns) * height]
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const from = (y * width + x) * 4
        if (cut.data[from + 3]) sheet.data.set(cut.data.subarray(from, from + 4), ((y0 + y) * sheet.width + x0 + x) * 4)
      }
    }
  })
  return sheet
}
