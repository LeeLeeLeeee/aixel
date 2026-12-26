/**
 * M10c: 05 관절 and 06 부위 filled from the 3D model (design 6-5). The model's rest pose, projected from the base
 * direction's camera, gives the bones, IK chains, tips, near and far sides and the back-to-front slot order; its part
 * mask is 06's first cut and each part drawn alone bounds the hidden cells 06 fills. Pure math, no Python.
 */
import { Vector3 } from 'three'
import { bodyPlanFor } from '../../../shared/bodyPlan'
import { plantChainShares, type PlantChainFit } from '../../../shared/drawPose'
export { PLANT_CHAIN_SHOWN_MIN, type PlantChainFit } from '../../../shared/drawPose'
import type { MannequinFit, MannequinPose, MannequinTemplate, PartDef } from '../../../shared/mannequin'
import { opaqueBox } from '../../../shared/mannequinHandles'
import { cameraFor, partMask, partSilhouettes, posedModel, straightPrim, toScreen, type PosedModel } from '../../../shared/mannequinModel'
import type { Rgba } from '../../png'
import { limbEnd } from '../../../shared/bodyMotion'
import type { Point, RigBone, RigSkeleton, RigSlot } from './document'
import { bindDrawnSideLegs, canCutDrawnSideLegs, drawnSideLegMask } from './drawnSideLegs'
import { partLabel } from './rigNames'
import { fitPartNames } from '../../../shared/bodyWords'

/** The slot a model part is cut into: one part one slot, except the parts the body plan draws with another (주둥이 → 머리). */
export function modelSlot(template: MannequinTemplate, part: string): string {
  return template.slots[part] ?? part
}

/** Depth differences below this (키 단위) keep the template's order (design 6-4). */
const SAME_DEPTH = 0.02

function cell(fit: MannequinFit, p: Vector3): Point & { depth: number } {
  const s = toScreen(fit, cameraFor(fit.view), p)
  return { x: Math.floor(s.x), y: Math.floor(s.y), depth: s.depth }
}

function jointOf(model: PosedModel, id: string): Vector3 {
  const m = model.world.get(id)
  if (!m) throw new Error(`모형에 부위 ${id}가 없습니다`)
  return new Vector3().applyMatrix4(m)
}

function tipOf(model: PosedModel, id: string): Vector3 {
  const part = model.parts.find((p) => p.id === id)
  const m = model.world.get(id)
  if (!part || !m) throw new Error(`모형에 부위 ${id}가 없습니다`)
  return part.tip.clone().applyMatrix4(m)
}

/** The topmost part on the same side (a limb's root: 위팔, 허벅지), which decides the whole limb's side. */
function limbRoot(defs: readonly PartDef[], def: PartDef): PartDef {
  let at = def
  for (;;) {
    const parent = defs.find((p) => p.id === at.parent)
    if (!parent || parent.side !== def.side) return at
    at = parent
  }
}

/** Half width in cells of the limb a part draws: a capsule's radius, a box's thinnest half side. */
function radiusOf(model: PosedModel, id: string, scale: number): number {
  const part = model.parts.find((p) => p.id === id)
  const r = Math.min(...(part?.prims ?? []).map(straightPrim).map((prim) => prim.kind === 'box' ? Math.min(prim.half.x, prim.half.y, prim.half.z) : prim.kind === 'flat' ? prim.thick / 2 : prim.r))
  return Number.isFinite(r) ? Math.max(1, Math.round(r * scale)) : 1
}

/**
 * Which way a chain's middle joint bends on screen (`RigIkChain.bend`): 1 when bending the lower bone by its own
 * `bend` angle puts the middle joint on the + angle side (counter-clockwise on screen) of the upper → end line.
 */
function bendSide(fit: MannequinFit, chain: [string, string], end: string): 1 | -1 {
  const template = bodyPlanFor(fit)
  const lower = template.parts.find((p) => p.id === chain[1])
  const angle = lower?.angles.find((a) => a.name === 'bend')
  const sideOf = (pose: MannequinPose): number => {
    const model = posedModel(fit, pose)
    const [a, m, b] = [jointOf(model, chain[0]), jointOf(model, chain[1]), end === chain[1] ? tipOf(model, end) : jointOf(model, end)].map((p) => toScreen(fit, cameraFor(fit.view), p))
    // Screen y points down: turning (vx, vy) a quarter counter-clockwise as seen gives (vy, −vx).
    const vx = b.x - a.x, vy = b.y - a.y
    return (m.x - a.x) * vy + (m.y - a.y) * -vx
  }
  if (angle) {
    const key = `${chain[1]}.bend`
    const now = fit.rest[key] ?? 0
    const bent = now + 30 <= angle.max ? now + 30 : now - 30
    const s = sideOf({ ...fit.rest, [key]: bent })
    if (Math.abs(s) > 0.5) return s > 0 ? 1 : -1
  }
  return sideOf(fit.rest) < 0 ? -1 : 1
}

/**
 * The 05 skeleton of the model's rest pose, as seen from the fit's camera on the 04 canvas: a bone per model part
 * (pivot = its joint cell), IK chains from the template's limb chains, tips at the parts with no child, `side` from
 * which of a limb pair is nearer the camera (`centre` when neither is), and slots back to front by camera depth.
 * Ground and height follow the picture, excluding overhanging props from the floor. A custom side view can also get its leg joints from the picture.
 */
export function skeletonFromModel(fit: MannequinFit, body: 'biped' | 'quadruped' | 'custom', picture: Rgba): RigSkeleton {
  const box = opaqueBox(picture)
  if (!box) throw new Error('관절을 맞출 손질 그림이 없습니다')
  const template = bodyPlanFor(fit)
  const model = posedModel(fit)
  const defs = template.parts
  const depth = (id: string): number => cell(fit, jointOf(model, id).add(tipOf(model, id)).multiplyScalar(0.5)).depth
  const side = (def: PartDef): NonNullable<RigBone['side']> => {
    if (!def.side) return 'centre'
    const root = limbRoot(defs, def)
    const twin = root.id.replace(`_${root.side}_`, `_${root.side === 'l' ? 'r' : 'l'}_`).replace(new RegExp(`_${root.side}$`), `_${root.side === 'l' ? 'r' : 'l'}`)
    const mine = cell(fit, jointOf(model, root.id)).depth
    const other = cell(fit, jointOf(model, twin)).depth
    return Math.abs(mine - other) < SAME_DEPTH ? 'centre' : mine > other ? 'near' : 'far'
  }
  const bones: RigBone[] = defs.map((def) => {
    const { x, y } = cell(fit, jointOf(model, def.id))
    return { id: def.id, parent: def.parent, pivot: { x, y }, radius: radiusOf(model, def.id, fit.scale), partId: modelSlot(template, def.id), side: side(def) }
  })
  const ik: RigSkeleton['ik'] = {}
  const ends = new Set<string>()
  for (const [name, chain] of Object.entries(template.chains)) {
    const end = limbEnd(template, chain[1])
    if (!end) continue
    ends.add(chain[1])
    const { x, y } = cell(fit, end === chain[1] ? tipOf(model, end) : jointOf(model, end))
    ik[name] = { bones: [chain[0], chain[1]], end: { x, y }, bend: bendSide(fit, chain, end) }
  }
  const tips: Record<string, Point> = {}
  for (const def of defs) {
    // M11b (design v4 4-1): a wheel turns by swapping pictures, not by its bone; it has no tip to reach.
    if (ends.has(def.id) || defs.some((p) => p.parent === def.id) || def.kind === 'wheel') continue
    const { x, y } = cell(fit, tipOf(model, def.id))
    tips[def.id] = { x, y }
  }
  const slotList = new Map<string, RigSlot>()
  for (const bone of bones) {
    const slot = slotList.get(bone.partId)
    if (slot) slot.bones.push(bone.id)
    else slotList.set(bone.partId, { id: bone.partId, bone: bone.id, bones: [bone.id], shown: true })
  }
  const order = new Map(defs.map((def, i) => [def.id, i]))
  const slots = [...slotList.values()].sort((a, b) => {
    const da = depth(a.bone), db = depth(b.bone)
    return Math.abs(da - db) < SAME_DEPTH ? order.get(a.bone)! - order.get(b.bone)! : da - db
  })
  const floor = Math.ceil(fit.ground.y) - 1
  let groundY = box.bottom
  if (floor >= 0 && box.bottom > floor) {
    // In a tilted view the near foot can project below the model's ground point.
    const mask = partMask(fit, model, picture.width, picture.height)
    const last = mask.cells.findLastIndex((part, index) =>
      part !== 0 && template.contacts.includes(mask.parts[part - 1]) && picture.data[index * 4 + 3] !== 0)
    groundY = Math.min(box.bottom, Math.max(floor, Math.floor(last / picture.width)))
  }
  const skeleton: RigSkeleton = { body, groundY, height: box.bottom - box.top + 1, bones, ik, tips, rest: null, slots }
  bindDrawnSideLegs(fit, model, picture, skeleton)
  skeleton.rest = {
    pivots: Object.fromEntries(bones.map(({ id, pivot }) => [id, pivot])),
    ends: Object.fromEntries(Object.entries(ik).map(([id, chain]) => [id, chain.end]))
  }
  return skeleton
}

/**
 * `model.json` for a 06 run folder (Python `split.with_model`): the part mask of the rest pose, a part index per
 * cell (−1 none), and each part's own silhouette as cells. Python maps a model part to the slot holding its bone.
 */
export function modelFolderJson(fit: MannequinFit, width: number, height: number): { parts: string[]; mask: number[][]; silhouettes: Record<string, [number, number][]> } {
  const model = posedModel(fit)
  const mask = partMask(fit, model, width, height)
  const rows: number[][] = []
  for (let y = 0; y < height; y++) rows.push(Array.from(mask.cells.subarray(y * width, (y + 1) * width), (c) => c - 1))
  const silhouettes: Record<string, [number, number][]> = {}
  for (const [id, cells] of partSilhouettes(fit, model, width, height)) {
    const list: [number, number][] = []
    cells.forEach((on, i) => {
      if (on) list.push([i % width, Math.floor(i / width)])
    })
    silhouettes[id] = list
  }
  return { parts: mask.parts, mask: rows, silhouettes }
}

export function rigCutModel(fit: MannequinFit, picture: Rgba, skeleton?: RigSkeleton): ReturnType<typeof modelFolderJson> {
  const drawn = skeleton?.body === 'custom' ? drawnSideLegMask(fit, posedModel(fit), picture, skeleton) : null
  return drawn ??
    modelFolderJson(fit, picture.width, picture.height)
}

export function usesDrawnSideLegs(fit: MannequinFit, picture: Rgba, skeleton: RigSkeleton): boolean {
  return skeleton.body === 'custom' && canCutDrawnSideLegs(fit, posedModel(fit), picture, skeleton)
}

/** A 05 joint more than this many cells from the model's (「모형과 다른 관절」). */
export const MODEL_JOINT_GAP = 3

/** 05 joints of model parts that lie more than `MODEL_JOINT_GAP` cells from where the model puts them. */
export function modelJointGaps(skeleton: RigSkeleton, fit: MannequinFit): { id: string; label: string; cells: number }[] {
  const model = posedModel(fit)
  const names = fitPartNames(fit)
  const out: { id: string; label: string; cells: number }[] = []
  for (const bone of skeleton.bones) {
    if (!model.world.has(bone.id)) continue
    const at = cell(fit, jointOf(model, bone.id))
    const gap = Math.hypot(bone.pivot.x - at.x, bone.pivot.y - at.y)
    if (gap > MODEL_JOINT_GAP) out.push({ id: bone.id, label: partLabel(bone.id, names), cells: Math.round(gap) })
  }
  return out
}

/** A model part with less than this share of its shown cells on the picture is 「그림과 어긋나는 부위」. */
export const MODEL_PART_ON_PICTURE_MIN = 50

/**
 * How the 모형 the joints came from lies on the 04 picture before 06 cuts by it (리뷰 4, 2026-12-08): the painted cells
 * it covers (= its own cells on paint; the rest go to the nearest bone), the shown parts mostly off the picture, and the parts it hides
 * altogether (06 fills those from the model's outline). `uncovered` are the painted cells no part covers.
 */
export function modelOverlap(fit: MannequinFit, picture: Rgba): {
  mask: ReturnType<typeof partMask>; painted: number; covered: number; modelCells: number
  off: { id: string; label: string; share: number }[]; hidden: { id: string; label: string }[]; uncovered: Point[]
} {
  const { mask, shown, on, painted, covered, modelCells, uncovered } = partCounts(fit, picture)
  const off = mask.parts.flatMap((id, i) => {
    const share = shown[i] ? Math.round((on[i] / shown[i]) * 100) : 100
    return shown[i] >= 4 && share < MODEL_PART_ON_PICTURE_MIN ? [{ id, label: partLabel(id, fitPartNames(fit)), share }] : []
  })
  const hidden = mask.parts.flatMap((id, i) => (on[i] <= 1 ? [{ id, label: partLabel(id, fitPartNames(fit)) }] : []))
  return { mask, painted, covered, modelCells, off, hidden, uncovered }
}

/** Each model part's shown cells and those on painted cells, over the picture's canvas (modelOverlap, plantChainFits). */
export function partCounts(fit: MannequinFit, picture: Rgba): {
  mask: ReturnType<typeof partMask>; shown: number[]; on: number[]; painted: number; covered: number; modelCells: number; uncovered: Point[]
} {
  const mask = partMask(fit, posedModel(fit), picture.width, picture.height)
  const shown = mask.parts.map(() => 0)
  const on = mask.parts.map(() => 0)
  let painted = 0, covered = 0, modelCells = 0
  const uncovered: Point[] = []
  for (let y = 0; y < picture.height; y++) {
    for (let x = 0; x < picture.width; x++) {
      const part = mask.cells[y * picture.width + x] - 1
      const paint = picture.data[(y * picture.width + x) * 4 + 3] > 0
      if (paint) painted++
      if (part >= 0) {
        modelCells++
        shown[part]++
        if (paint) {
          on[part]++
          covered++
        }
      } else if (paint) uncovered.push({ x, y })
    }
  }
  return { mask, shown, on, painted, covered, modelCells, uncovered }
}

/**
 * M50 (m50-design 2판 5번): how each 디딤 chain of the model lies on the 04 picture, from the same part counts as
 * modelOverlap so 모형 and 05 관절 judge a part alike.
 */
export function plantChainFits(fit: MannequinFit, picture: Rgba, counts: { mask: { parts: string[] }; shown: number[]; on: number[] } = partCounts(fit, picture)): PlantChainFit[] {
  return plantChainShares(bodyPlanFor(fit), { parts: counts.mask.parts, shown: counts.shown, on: counts.on })
}
