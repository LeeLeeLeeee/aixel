import { redrawFit } from '../../../resources/stages/picture-pixels.json'
import { planKeys } from '../../shared/motionPlan'
import type { RedrawTarget } from '../../shared/picturePixels'
import type { AssetHandle } from '../asset'
import type { PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import type { DraftFile } from '../stage'
import type { MotionSettings } from './motions'
import { celKey, walkBasis, type PlanCheckFile } from './plannedMotion'
import { oppositeSupport, walkMask } from './walkChecks'

function median(rows: number[]) {
  rows.sort((a, b) => a - b)
  return Math.round((rows[Math.floor((rows.length - 1) / 2)] + rows[Math.floor(rows.length / 2)]) / 2)
}

export function neighborTarget(refs: (RedrawTarget | null)[], index: number, loop: boolean): RedrawTarget | undefined {
  const neighbors = new Set<RedrawTarget>()
  for (const direction of [-1, 1]) {
    let found = 0
    for (let distance = 1; distance < refs.length && found < redrawFit.neighborCountPerSide; distance++) {
      const i = index + direction * distance
      const ref = refs[loop ? (i + refs.length) % refs.length : i]
      if (!ref) continue
      neighbors.add(ref)
      found++
    }
  }
  if (!neighbors.size) return
  const floors = [...neighbors].flatMap(ref => ref.floor === undefined ? [] : [ref.floor])
  return { height: median([...neighbors].map(ref => ref.height)), ...(floors.length && { floor: median(floors) }) }
}

export async function redrawTargets(asset: AssetHandle, draft: DraftFile<PixelDocument>, settings: MotionSettings,
  checks: PlanCheckFile, send: string[], footTolerance: number) {
  const plan = settings.aiPlan!
  const { loop } = settings.request
  const keys = planKeys(plan.cuts, loop)
  const { document } = draft
  const basis = await walkBasis(asset, draft.origin?.inputs[0] ?? settings.source, settings.dir).catch(() => null)
  const refs = await Promise.all(plan.cuts.map(async cut => {
    const { cutId, grounded } = cut
    if (!grounded || send.includes(cutId) || plan.drawn?.[cutId] !== keys[cutId]) return null
    const key = celKey(document, cutId)
    if (!key) return null
    const mask = walkMask(cutId, await renderFrame(document, { blobs: asset.blobs }, cutId, PREVIEW_KINDS, true))
    if (!mask) return null
    const check = checks[cutId]
    const floor = check?.image === key ? check.footY : undefined
    if (floor === undefined || !Number.isInteger(floor) || floor < 0 || floor > mask.bottom || mask.bottom - floor > footTolerance) {
      return { height: mask.height }
    }
    if (basis && oppositeSupport(mask, cut, check, basis.floor, basis.direction)) return { height: mask.height }
    return { height: mask.height, floor }
  }))
  const targets: Record<string, RedrawTarget> = {}
  for (const [i, cut] of plan.cuts.entries()) {
    if (!cut.grounded || !send.includes(cut.cutId)) continue
    const target = neighborTarget(refs, i, loop)
    if (target) targets[cut.cutId] = target
  }
  return targets
}
