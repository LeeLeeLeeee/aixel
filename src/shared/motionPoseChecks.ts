import { Vector3 } from 'three'
import limits from '../../resources/rules/motionPose.json'
import { bodyPlanFor } from './bodyPlan'
import { limbEnd, motionForBody, motionGround, motionMatch, motionPose, motionRestPose, rootCellsPerUnit } from './bodyMotion'
import { contactDrop, footContact, liftHeel, placeContact } from './footLock'
import type { MannequinFit, MannequinPose } from './mannequin'
import { cameraFor, partMask, projectJoints, surfaceDepth, posedModel, toScreen, type PartMask, type PosedModel } from './mannequinModel'
import { cutPose, plantedParts, poseProblem, type MotionDoc } from './mannequinMotion'
import { exaggeratedPose } from './motionExaggerate'
import { curledIn, partMiddle } from './partCurl'
import { basisOf } from './motionTemplates'
import { partLabel } from './partNames'

export function supportAt(fit: MannequinFit, doc: MotionDoc, i: number): string[] {
  const cut = doc.cuts[i]
  if (cut.support) return cut.support
  if (cut.air || motionGround(doc) === 'none') return []
  return plantedParts(fit, motionPose(fit, doc, i))
}

/**
 * W111: seen from above, a foot in front of the body lands below the floor row and one behind above it, so a walk's feet
 * and the standing picture's do not meet. The front of a new walk puts its front standing foot where the feet of the
 * picture are, and lowers the body by what bringing the legs in added to its height.
 */
function frontStance(fit: MannequinFit) {
  if (!fit.newWalk || !fit.view.elevation) return
  const legsIn = posedModel(fit, motionRestPose(fit))
  const drawn = posedModel(fit, motionRestPose({ ...fit, newWalk: undefined }))
  const root = bodyPlanFor(fit).parts.find(p => !p.parent)!.id
  const height = (model: PosedModel) => model.world.get(root)!.elements[13]
  // Almost half a cell higher: the highest cut still rounds to the standing row, and the lowest to at most two below it.
  return { lower: height(legsIn) - height(drawn) - 0.45 / rootCellsPerUnit(fit), z: (id: string) => footContact(legsIn, id).z }
}

export function projectMotion(fit: MannequinFit, doc: MotionDoc, amount?: number, adjust?: (pose: MannequinPose, cutIndex: number) => MannequinPose) {
  const made = doc
  const { compatible } = motionMatch(made, fit)
  doc = motionForBody(doc, fit)
  const template = bodyPlanFor(fit)
  const camera = cameraFor(fit.view)
  const travel = doc.travel * (doc.from?.basis.leg ? basisOf(fit).leg / doc.from.basis.leg : 1)
  const bipedTravel = template.contacts.length === 2 && travel > 0
  const delta = { x: camera.r.z * travel * fit.scale, y: -camera.u.z * travel * fit.scale }
  const series = doc.cuts.map((_, i) => {
    const support = supportAt(fit, doc, i)
    const moved = exaggeratedPose(template, motionPose(fit, doc, i), support, amount)
    const pose = adjust ? adjust(moved, i) : moved
    const model = posedModel(fit, pose, motionGround(doc))
    const raw = Object.fromEntries(template.contacts.map(id => [id, footContact(model, id)]))
    const problem = poseProblem(fit, pose)
    const warnings = problem ? [problem] : []
    // W232: a curl this 모형 does not have shows straight, so the cut says so.
    const straight = curledIn(bodyPlanFor(made), Object.fromEntries(Object.entries(cutPose(made, i)).filter(([key]) => !compatible(key))))
    if (straight.length) warnings.push(`${straight.join(', ')} 벤드 빠짐 · 이 모형은 벤드가 꺼진 부위라 펴짐`)
    if (Object.values(raw).some(p => p.y < -1e-9)) warnings.push('바닥 아래 발')
    return { model, pose, raw, support, warnings }
  })
  const stance = frontStance(fit)
  const frames = series.map((frame, i) => {
    const frontZ = Math.max(...frame.support.map(id => frame.raw[id]?.z ?? -Infinity))
    const releasing = (id: string) => !stance && bipedTravel &&
      frame.raw[id].z < frontZ && new Vector3(0, 0, 1).transformDirection(frame.model.world.get(id)!).y < -0.1
    const goals = template.contacts.map(id => {
      let start = i
      const release = releasing(id)
      if (frame.support.includes(id) && !release) {
        while (start > (doc.loop ? i - series.length + 1 : 0) && series.at(start - 1)!.support.includes(id)) start--
        if (start === i - series.length + 1 && series.every(f => f.support.includes(id))) start = 0
      }
      const goal = series.at(start)!.raw[id].clone()
      if (frame.support.includes(id)) {
        goal.y = 0
        goal.z -= (i - start) * travel
      }
      return { id, goal, locked: goal.clone(), release }
    })
    const [loaded] = goals.filter(({ id }) => frame.support.includes(id)).sort((a, b) => frame.raw[b.id].z - frame.raw[a.id].z)
    if (!stance && bipedTravel && loaded) {
      const drop = contactDrop(frame.model, loaded.id, loaded.goal)
      for (const matrix of frame.model.world.values()) matrix.elements[13] -= drop
    }
    if (stance) {
      const [front] = goals.filter(({ id }) => frame.support.includes(id)).sort((a, b) => b.goal.z - a.goal.z)
      for (const foot of goals) foot.goal.z = foot === front ? stance.z(foot.id) : Math.min(foot.goal.z, stance.z(foot.id))
      for (const matrix of frame.model.world.values()) matrix.elements[13] -= stance.lower
    }
    const feet = Object.fromEntries(goals.map(({ id, goal, locked, release }) => {
      if (!release && (stance || frame.support.includes(id))) {
        const reached = placeContact(frame.model, id, goal, stance ? camera.u : undefined)
        if (!reached && !stance && bipedTravel && id !== loaded?.id) liftHeel(frame.model, id, goal)
      }
      const world = footContact(frame.model, id)
      // A foot kept in place by the stance does not slide: the walk itself says how far it moved.
      return [id, { world, locked: stance ? locked : world, screen: toScreen(fit, camera, world), rawSlip: 0, slip: 0 }]
    }))
    return { ...frame, feet }
  })
  for (const [i, frame] of frames.entries()) {
    const previous = frames.at(i - 1)!
    if (!i && !doc.loop) continue
    for (const id of frame.support) {
      if (!previous.support.includes(id) || !frame.feet[id]) continue
      const foot = frame.feet[id]
      const slip = (from: typeof foot.world, to: typeof foot.world) => {
        const a = toScreen(fit, camera, from)
        const b = toScreen(fit, camera, to)
        return Math.hypot(b.x - a.x + delta.x, b.y - a.y + delta.y)
      }
      foot.rawSlip = slip(previous.raw[id], frame.raw[id])
      foot.slip = slip(previous.feet[id].locked, foot.locked)
    }
  }
  return frames
}

/** Compare the authored focal limb's visible silhouette, relative to the body.
 * A limb fully behind the body in this view is ordinary occlusion. */
export function focalSilhouette(fit: MannequinFit, doc: MotionDoc, frames: ReturnType<typeof projectMotion>, width: number, height: number) {
  const hit = doc.hit
  if (!hit || frames.length < 2) return
  const index = doc.cuts.findIndex(cut => cut.id === hit.cutId)
  const frame = frames[index]
  const chain = frame?.model.template.chains[hit.chain]
  if (!chain) return
  const end = limbEnd(frame.model.template, chain[1])
  if (!end) return
  const endShape = ({ model }: typeof frame) => {
    const mask = partMask(fit, model, width, height)
    const owner = mask.parts.indexOf(end) + 1
    const rootId = model.template.parts.find(part => !part.parent)?.id
    const root = projectJoints(fit, model).find(p => p.kind === 'joint' && p.part === rootId)
    if (!root || !owner) return { size: 0, x: 0, y: 0, cells: [] }
    let x = 0, y = 0
    const cells: number[] = []
    mask.cells.forEach((part, j) => {
      if (part !== owner) return
      cells.push(j)
      x += j % width - root.x
      y += Math.floor(j / width) - root.y
    })
    const size = cells.length
    return { size, x: size ? x / size : 0, y: size ? y / size : 0, cells }
  }
  const shape = endShape(frame)
  if (!shape.size) return
  // Compare within one visible end width, with one cell for raster rounding.
  const neighbors = [
    { index: index > 1 ? 0 : -1, label: '첫 컷' },
    { index: index > 0 ? index - 1 : doc.loop ? frames.length - 1 : -1, label: '앞 컷' }
  ]
  const seen = new Set<number>()
  const similar = neighbors.flatMap(({ index: other, label }) => {
    if (other < 0 || seen.has(other)) return []
    seen.add(other)
    const compared = endShape(frames[other])
    if (!compared.size) return []
    const largest = Math.max(shape.size, compared.size)
    const areaRatio = Math.min(shape.size, compared.size) / largest
    const close = Math.hypot(compared.x - shape.x, compared.y - shape.y) <= Math.max(2, 2 * Math.sqrt(largest / Math.PI) + 1)
    return close && areaRatio >= 0.4 ? [label] : []
  })
  if (similar.length) return { index, warning: `핵심 컷 실루엣 변화가 작음 · ${partLabel(end)} · ${similar.join('·')}과 비슷함` }
  const { model } = frame
  const parents = new Map(model.template.parts.map(part => [part.id, part.parent]))
  const body: string[] = []
  for (let parent = parents.get(chain[0]); parent; parent = parents.get(parent)) body.push(parent)
  const depth = surfaceDepth(fit, model, width)
  const againstBody = shape.cells.filter(j => body.some(id => Number.isFinite(depth(id, j)))).length
  if (againstBody > shape.size / 2) {
    return { index, warning: `핵심 컷 실루엣 변화가 작음 · ${partLabel(end)} · 몸 윤곽 안에 겹침` }
  }
}

export interface VisibleCut {
  visible: Record<string, number>
  occluded?: Set<string>
  feet: string[]
  hands: string[]
  support: string[]
  legBottom: number | null
  soleBottom: number | null
}

export function redrawWarning(id: string, exposed: number, angle?: number | null): string | undefined {
  if (exposed <= limits.maxExposedFillPx) return
  const turn = Math.abs(angle ?? 0) % 360
  const degrees = Math.min(turn, 360 - turn)
  return `그림 다시 필요 · ${partLabel(id)} 숨은 채움 ${exposed}px 노출 (${Math.round(degrees * 10) / 10}°)`
}

/** Ignore a hidden sprite only when its model projects behind other parts and
 * its covering layers are nearer. Outside either silhouette use the segment centres. */
export function expectedOcclusions(fit: MannequinFit, model: PosedModel, { width, parts, cells }: PartMask,
  { visible, hands, feet }: Pick<VisibleCut, 'visible' | 'hands' | 'feet'>, coverage: Map<string, Set<number>>, owners: string[]): Set<string> {
  const hidden = [...hands, ...feet].filter(id => visible[id] <= limits.visibleCells && coverage.get(id)?.size)
  if (!hidden.length) return new Set()
  const behind = model.parts.filter(p => hidden.includes(p.id) && !cells.includes(parts.indexOf(p.id) + 1))
  if (!behind.length) return new Set()
  const depth = surfaceDepth(fit, model, width)
  const { d } = cameraFor(fit.view)
  const centers = new Map(model.parts.map(p => [p.id, partMiddle(p).applyMatrix4(model.world.get(p.id)!).dot(d)]))
  const occluded = new Set<string>()
  for (const { id } of behind) {
    const nearer = (j: number) => {
      const end = depth(id, j), front = depth(owners[j], j)
      if (Number.isFinite(end) && Number.isFinite(front)) return front < end - 1e-9
      return (centers.get(owners[j]) ?? -Infinity) > centers.get(id)!
    }
    // A model part entirely off canvas is no evidence of occlusion.
    if ([...coverage.get(id)!].every(nearer) && cells.some((_, j) => Number.isFinite(depth(id, j)))) occluded.add(id)
  }
  return occluded
}

export function visibleChecks(frames: VisibleCut[], loop: boolean): string[][] {
  return frames.map(({ visible, occluded, feet, hands, support, legBottom, soleBottom }, i) => {
    const issues: string[] = []
    const hidden = (id: string) => visible[id] <= limits.visibleCells && !occluded?.has(id)
    if (feet.some(hidden)) issues.push('발 가림')
    if (feet.some(id => support.includes(id) && hidden(id))) issues.push('디딤발 가림')
    if (hands.some(hidden)) issues.push('손 가림')
    if (legBottom !== null && soleBottom !== null && legBottom - soleBottom > limits.legBelowPx) issues.push(`밑창 아래 다리 ${legBottom - soleBottom}px`)
    if (!loop && (!i || i === frames.length - 1)) return issues
    const prev = frames.at(i - 1)!.visible
    const next = frames[(i + 1) % frames.length].visible
    for (const [id, size] of Object.entries(visible)) {
      if (prev[id] && next[id] && size >= limits.growth * Math.max(prev[id], next[id])) issues.push(`부위 커짐 · ${id}`)
    }
    return issues
  })
}
