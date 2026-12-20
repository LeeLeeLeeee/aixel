import { visibleChecks } from '../../shared/motionPoseChecks'
import type { PolishView } from '../../shared/motions'
import { layerFrameImage } from '../ai/view'
import type { PixelDocument } from '../methods/pixel/document'
import { BODY_KINDS, renderFrame } from '../methods/pixel/render'
import { blankImage, encodePng, pixelAt, setPixel, type Rgba } from '../png'
import type { StageStore } from '../stage'
import { motionParts, SHADOW } from './motionLayers'
import { adjacentKeys } from './motionPolish'
import { measurePolish, outdatedCuts, poseStamp, type PolishState } from './motionPolishState'
import { currentPoses } from './motionPolishPlan'
import type { MotionSettings } from './motions'
import { opaque } from './motionLocks'
import { pngUrl } from './pictures'

const picture = (image: Rgba) => pngUrl(encodePng(image))

export async function polishView(stage: StageStore<PixelDocument>, state: PolishState, doc: PixelDocument, hand: string[] = [], settings?: MotionSettings): Promise<PolishView> {
  const { plan, received } = state
  const { width, height } = doc
  const measurements = await measurePolish(stage, plan, doc)
  const alerts = visibleChecks(measurements.map(m => m.summary), plan.loop)
  const live = settings ? await currentPoses(stage.asset, settings, plan) : plan
  const outdated = outdatedCuts(state, live, doc)
  const frames = await Promise.all(plan.cuts.map(async ({ id, key }, i) => {
    const render = (source: PixelDocument) => renderFrame(source, stage.asset, id, BODY_KINDS)
    const [before, draft, after, raw, baseline, parts] = await Promise.all([
      render(plan.raw), render(plan.shaded), render(doc), render(state.raw), render(state.shaded), motionParts(stage.asset, doc, id, plan.info)
    ])
    const changed = blankImage(width, height)
    const hidden = blankImage(width, height)
    for (let j = 0; j < width * height; j++) {
      const x = j % width
      const y = Math.floor(j / width)
      if (pixelAt(draft, x, y) !== pixelAt(after, x, y)) setPixel(changed, x, y, '#ff3b98')
      if (parts.filter(p => opaque(p.image, j)).length > 1) setPixel(hidden, x, y, '#00c9ff')
      // A hand edit made after receipt must still show when depth shading is off.
      if (pixelAt(after, x, y) !== pixelAt(baseline, x, y)) setPixel(raw, x, y, pixelAt(after, x, y))
    }
    const { checks, hiddenContacts, hiddenProps, visibleSoles } = measurements[i]
    const notices = [...alerts[i], ...hiddenContacts.map(bone => '디딤 접점 가림 · ' + bone),
      ...hiddenProps.map(id => '소품 가림 · ' + id), ...visibleSoles.map(s => '보이는 밑창 ' + s.difference + 'px · ' + s.id)]
    const shadeSkipped = received[id] ? state.shadeSkipped?.[id] : plan.cuts[i].shadeSkipped
    const keysPending = adjacentKeys(live, i).filter(k => !received[k.id] || outdated.includes(k.id)).map(k => k.id)
    return { id, key, keysPending, checks, foreign: measurements[i].foreign, notices, shadeSkipped, received: !!received[id], hand: hand.includes(id), stale: outdated.includes(id),
      before: picture(before), draft: picture(draft), raw: picture(raw), after: picture(after), changed: picture(changed), hidden: picture(hidden) }
  }))
  const shadow = picture(await layerFrameImage(plan.raw, stage.asset, SHADOW, plan.cuts[0].id))
  return { width, height, shadow, frames, poseStamp: poseStamp(live) }
}
