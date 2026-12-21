import type { MannequinFit } from '../../shared/mannequin'
import { partMask, type PosedModel } from '../../shared/mannequinModel'
import { expectedOcclusions, visibleChecks, type VisibleCut } from '../../shared/motionPoseChecks'
import type { PolishView } from '../../shared/motions'
import type { PixelDocument } from '../methods/pixel/document'
import { BODY_KINDS, renderFrame } from '../methods/pixel/render'
import { blankImage, encodePng, pixelAt, setPixel, type Rgba } from '../png'
import type { StageStore } from '../stage'
import { motionParts } from './motionLayers'
import { adjacentKeys } from './motionPolish'
import { measurePolish, outdatedCuts, poseStamp, type PolishState } from './motionPolishState'
import { currentPoses } from './motionPolishPlan'
import type { MotionSettings } from './motions'
import { opaque, overdrawMotion, type MotionPart } from './motionLocks'
import { rigLayer } from './rigStages'
import { pngUrl } from './pictures'

const picture = (image: Rgba) => pngUrl(encodePng(image))

/** Use the reviewed layers in draw order, including any edits after receipt. */
export function polishVisibility(parts: MotionPart[], hidden: Rgba, summary: VisibleCut, projection?: { fit: MannequinFit; model: PosedModel }): VisibleCut {
  const { width, height } = hidden
  const owners: string[] = []
  const coverage = new Map<string, Set<number>>()
  for (const part of parts) {
    const { bone, image } = part
    const cells = coverage.get(bone) ?? new Set<number>()
    coverage.set(bone, cells)
    for (let j = 0; j < width * height; j++) {
      if (!opaque(image, j)) continue
      if (owners[j]) setPixel(hidden, j % width, Math.floor(j / width), '#00c9ff')
      owners[j] = bone
      cells.add(j)
    }
    overdrawMotion(parts, part, (source, cell) => { owners[cell] = source.bone })
  }
  if (!projection) return summary
  const { fit, model } = projection
  const occluded = expectedOcclusions(fit, model, partMask(fit, model, width, height), summary, coverage, owners)
  return { ...summary, occluded }
}

export async function polishView(stage: StageStore<PixelDocument>, state: PolishState, doc: PixelDocument, settings: MotionSettings, hand: string[] = []): Promise<PolishView> {
  const { plan, received } = state
  const { width, height } = doc
  const ground = rigLayer(doc)?.skeleton?.groundY
  const measurements = await measurePolish(stage, plan, doc)
  const summaries: VisibleCut[] = []
  const { live, projections } = await currentPoses(stage.asset, settings, plan)
  const outdated = outdatedCuts(state, live, doc)
  const frames = await Promise.all(plan.cuts.map(async ({ id, key }, i) => {
    const render = (source: PixelDocument) => renderFrame(source, stage.asset, id, BODY_KINDS)
    const [before, draft, after, raw, baseline, parts] = await Promise.all([
      render(plan.raw), render(plan.shaded), render(doc), render(state.raw), render(state.shaded), motionParts(stage.asset, doc, id, plan.info)
    ])
    const changed = blankImage(width, height)
    const hidden = blankImage(width, height)
    summaries[i] = polishVisibility(parts, hidden, measurements[i].summary, projections?.[i])
    for (let j = 0; j < width * height; j++) {
      const x = j % width
      const y = Math.floor(j / width)
      if (pixelAt(draft, x, y) !== pixelAt(after, x, y)) setPixel(changed, x, y, '#ff3b98')
      // A hand edit made after receipt must still show when depth shading is off.
      if (pixelAt(after, x, y) !== pixelAt(baseline, x, y)) setPixel(raw, x, y, pixelAt(after, x, y))
    }
    const { checks, hiddenContacts, hiddenProps, visibleSoles, supportBottom } = measurements[i]
    const notices = [...hiddenContacts.map(bone => '디딤 접점 가림 · ' + bone),
      ...hiddenProps.map(id => '소품 가림 · ' + id), ...visibleSoles.map(s => '보이는 밑창 ' + s.difference + 'px · ' + s.id)]
    const shadeSkipped = received[id] ? state.shadeSkipped?.[id] : plan.cuts[i].shadeSkipped
    const keysPending = adjacentKeys(live, i).filter(k => !received[k.id] || outdated.includes(k.id)).map(k => k.id)
    const footLine = ground !== undefined && supportBottom !== null ? { row: supportBottom, ground } : null
    return { id, key, keysPending, checks, footLine, foreign: measurements[i].foreign, notices, shadeSkipped, received: !!received[id], hand: hand.includes(id), stale: outdated.includes(id),
      before: picture(before), draft: picture(draft), raw: picture(raw), after: picture(after), changed: picture(changed), hidden: picture(hidden) }
  }))
  const alerts = visibleChecks(summaries, plan.loop)
  frames.forEach((frame, i) => frame.notices.unshift(...alerts[i]))
  return { width, height, frames, poseStamp: poseStamp(live) }
}
