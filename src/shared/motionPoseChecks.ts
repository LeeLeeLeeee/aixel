import limits from '../../resources/rules/motionPose.json'
import { bodyPlanFor } from './bodyPlan'
import { motionForBody, motionGround, motionPose } from './bodyMotion'
import { footContact, placeContact } from './footLock'
import type { MannequinFit } from './mannequin'
import { cameraFor, surfaceDepth, posedModel, toScreen, type PartMask, type PosedModel } from './mannequinModel'
import { plantedParts, poseProblem, type MotionDoc } from './mannequinMotion'
import { exaggeratedPose } from './motionExaggerate'
import { basisOf } from './motionTemplates'
import { partLabel } from './partNames'

export function supportAt(fit: MannequinFit, doc: MotionDoc, i: number): string[] {
  const cut = doc.cuts[i]
  if (cut.support) return cut.support
  if (cut.air || motionGround(doc) === 'none') return []
  return plantedParts(fit, motionPose(fit, doc, i))
}

export function projectMotion(fit: MannequinFit, doc: MotionDoc, amount?: number) {
  doc = motionForBody(doc, fit)
  const template = bodyPlanFor(fit)
  const camera = cameraFor(fit.view)
  const travel = doc.travel * (doc.from?.basis.leg ? basisOf(fit).leg / doc.from.basis.leg : 1)
  const delta = { x: camera.r.z * travel * fit.scale, y: -camera.u.z * travel * fit.scale }
  const series = doc.cuts.map((_, i) => {
    const support = supportAt(fit, doc, i)
    const pose = exaggeratedPose(template, motionPose(fit, doc, i), support, amount)
    const model = posedModel(fit, pose, motionGround(doc))
    const raw = Object.fromEntries(template.contacts.map(id => [id, footContact(model, id)]))
    const problem = poseProblem(fit, pose)
    const warnings = problem ? [problem] : []
    if (Object.values(raw).some(p => p.y < -1e-9)) warnings.push('바닥 아래 발')
    return { model, pose, raw, support, warnings }
  })
  const frames = series.map((frame, i) => {
    const feet = Object.fromEntries(template.contacts.map(id => {
      let start = i
      if (frame.support.includes(id)) {
        while (start > (doc.loop ? i - series.length + 1 : 0) && series.at(start - 1)!.support.includes(id)) start--
        if (start === i - series.length + 1 && series.every(f => f.support.includes(id))) start = 0
      }
      const goal = series.at(start)!.raw[id].clone()
      if (frame.support.includes(id)) {
        goal.y = 0
        goal.z -= (i - start) * travel
        placeContact(frame.model, id, goal)
      }
      const world = footContact(frame.model, id)
      return [id, { world, screen: toScreen(fit, camera, world), rawSlip: 0, slip: 0 }]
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
      foot.slip = slip(previous.feet[id].world, foot.world)
      if (foot.slip > limits.slipPx) frame.warnings.push(`디딤 미끄러짐 ${foot.slip.toFixed(2)}px`)
    }
  }
  return frames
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
  const centers = new Map(model.parts.map(p => [p.id, p.tip.clone().multiplyScalar(0.5).applyMatrix4(model.world.get(p.id)!).dot(d)]))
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
