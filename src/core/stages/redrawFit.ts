import { redrawFit } from '../../../resources/stages/picture-pixels.json'
import { planKeys } from '../../shared/motionPlan'
import type { RedrawTarget } from '../../shared/picturePixels'
import type { AssetHandle } from '../asset'
import type { PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import type { DraftFile } from '../stage'
import type { MotionSettings } from './motions'
import { celKey, isSizeOff, walkBasis, type PlanCheckFile } from './plannedMotion'
import { oppositeSupport, walkMask } from './walkChecks'

function median(rows: number[]) {
  rows.sort((a, b) => a - b)
  return Math.round((rows[Math.floor((rows.length - 1) / 2)] + rows[Math.floor(rows.length / 2)]) / 2)
}

/** The nearest known cuts on each side. */
function neighborsOf<T extends object>(refs: (T | null)[], index: number, loop: boolean): T[] {
  const neighbors = new Set<T>()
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
  return [...neighbors]
}

export function neighborTarget(refs: ({ height: number; floor?: number } | null)[], index: number, loop: boolean): RedrawTarget | undefined {
  const neighbors = neighborsOf(refs, index, loop)
  if (!neighbors.length) return
  const floors = neighbors.flatMap(ref => ref.floor === undefined ? [] : [ref.floor])
  return { height: median(neighbors.map(ref => ref.height)), ...(floors.length && { floor: median(floors) }) }
}

/** W145: a pose bends the body, so its height says little of its size. How much is painted hardly changes from cut to cut. */
export async function areaTargets(asset: AssetHandle, document: PixelDocument, settings: MotionSettings, checks: PlanCheckFile, send: string[]) {
  const plan = settings.aiPlan!
  const { loop } = settings.request
  const keys = planKeys(plan.cuts, loop)
  const refs = await Promise.all(plan.cuts.map(async ({ cutId }) => {
    const key = celKey(document, cutId)
    if (!key || send.includes(cutId) || plan.drawn?.[cutId] !== keys[cutId] || isSizeOff(checks[cutId], key)) return null
    return { area: await paintedArea(asset, document, cutId) }
  }))
  const targets: Record<string, RedrawTarget> = {}
  for (const [i, { cutId }] of plan.cuts.entries()) {
    const near = send.includes(cutId) ? neighborsOf(refs, i, loop) : []
    if (near.length) targets[cutId] = { area: near.reduce((sum, { area }) => sum + area, 0) / near.length }
  }
  return targets
}

/** The square root of a cut's painted cells. */
async function paintedArea(asset: AssetHandle, document: PixelDocument, cutId: string): Promise<number> {
  const { data } = await renderFrame(document, { blobs: asset.blobs }, cutId, PREVIEW_KINDS)
  let cells = 0
  for (let i = 3; i < data.length; i += 4) if (data[i] >= 128) cells++
  return Math.sqrt(cells)
}

/** Whether the pixel step would change this cut's size for that target (the same limits as `fit_redraw`). */
export async function canResize(asset: AssetHandle, document: PixelDocument, cutId: string, target: RedrawTarget | undefined): Promise<boolean> {
  if (!target?.area) return false
  const ratio = await paintedArea(asset, document, cutId) / target.area
  return Math.abs(ratio - 1) > redrawFit.areaTolerance && Math.max(ratio, 1 / ratio) <= redrawFit.areaReach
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
