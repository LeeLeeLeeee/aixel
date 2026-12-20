import { motionGround } from '../../shared/bodyMotion'
import { fitFacing } from '../../shared/mannequin'
import { projectJoints } from '../../shared/mannequinModel'
import { cutRgba } from '../../shared/mannequinSheet'
import { projectMotion } from '../../shared/motionPoseChecks'
import { hashJson } from '../hash'
import type { AssetHandle } from '../asset'
import { applyDepthShade, depthShade } from '../methods/pixel/depthShade'
import type { PixelDocument } from '../methods/pixel/document'
import { blankImage, encodePng, paste } from '../png'
import { draftPictures, type DraftPlacement } from './motionDraftPicture'
import { motionLayerDraft, motionParts, type PartInfo } from './motionLayers'
import { opaque } from './motionLocks'
import type { PolishCut, PolishPlan } from './motionPolish'
import { isPoseCopy, poseContext } from './motionPose'
import type { MotionSettings } from './motions'
import { body } from './pictures'
import { rigLayer } from './rigStages'
import { readPinned } from './state'

/** Apply the preview's depth rule to the exposed cells only. Keep hidden artwork intact. */
export async function shadeMotionCut(asset: AssetHandle, info: Record<string, PartInfo>, doc: PixelDocument, cut: PolishCut) {
  const { width, height } = doc
  const parts = await motionParts(asset, doc, cut.id, info)
  const flat = blankImage(width, height)
  const owners: string[] = []
  const coverage = new Map<string, Set<number>>()
  const top = new Map<number, typeof parts[number]>()
  for (const part of parts) {
    paste(flat, part.image, 0, 0)
    const covered = coverage.get(part.bone) ?? new Set<number>()
    coverage.set(part.bone, covered)
    for (let j = 0; j < width * height; j++) {
      if (!opaque(part.image, j)) continue
      owners[j] = part.bone
      top.set(j, part)
      covered.add(j)
    }
  }
  const rear = new Set(cut.rear)
  applyDepthShade(flat, rear, owners, coverage, doc.ramps ?? [], doc.palette)
  for (const [j, part] of top) {
    if (rear.has(part.bone)) part.image.data.set(flat.data.subarray(j * 4, j * 4 + 4), j * 4)
  }
  for (const part of parts) {
    if (!rear.has(part.bone)) continue
    const layer = doc.layers.find(l => l.id === part.id)
    if (layer?.kind !== 'pixel' || !layer.cels[cut.id]) continue
    const image = await asset.blobs.put(encodePng(part.image), 'png')
    layer.cels[cut.id] = { ...layer.cels[cut.id], x: 0, y: 0, image }
  }
  return doc
}

// Screen y is shifted during placement. Compare world contacts so merely reopening
// the result does not mark a planted foot as changed.
function poseHash({ pose, feet, support }: DraftPlacement['frames'][number]) {
  return hashJson([pose, support, Object.values(feet).map(f => f.world.toArray())])
}

/** Compare the live pose with the accepted cuts without rebuilding any PNGs. */
export async function currentPoses(asset: AssetHandle, settings: MotionSettings, plan: PolishPlan): Promise<PolishPlan> {
  const session = await poseContext(asset, settings.model?.motionId)
  const doc = session.view?.document
  const direction = session.directions.find(d => d.dir === plan.direction)
  if (!doc || doc.kind !== 'motion' || !direction || doc.cuts.length !== plan.cuts.length ||
    doc.cuts.some((c, i) => c.id !== plan.cuts[i].id)) {
    return { ...plan, cuts: plan.cuts.map(c => ({ ...c, poseHash: '' })) }
  }
  const fit = fitFacing(session.fit, session.directions[0].dir, direction.dir)
  const frames = projectMotion(fit, doc, direction.amount)
  return { ...plan, loop: doc.loop, cuts: plan.cuts.map((c, i) => ({
    ...c, key: !!doc.keys[c.id], poseHash: poseHash(frames[i])
  })) }
}

export async function polishPlan(asset: AssetHandle, settings: MotionSettings, options: {resourceRoot: string; pythonPath?: string}): Promise<PolishPlan> {
  const session = await poseContext(asset, settings.model?.motionId)
  const doc = session.view?.document
  const direction = session.directions.find(d => d.dir === (settings.dir ?? session.directions[0].dir))
  if (!session.view?.confirmWhy || session.view.version !== settings.model?.version ||
    !doc || doc.kind !== 'motion' || !direction || direction.flip || !session.copies.some(c => isPoseCopy(settings, c))) {
    throw new Error('이 방향의 키를 먼저 확정해 주세요.')
  }
  const fit = fitFacing(session.fit, session.directions[0].dir, direction.dir)
  const setup = (await readPinned(asset, settings.source)).document
  let draft: DraftPlacement | undefined
  await draftPictures(asset, setup, fit, doc, direction.amount, options, result => { draft = result })
  if (!draft) throw new Error('부위 배치를 만들 수 없습니다.')
  const { frames, document, placements, dy } = draft
  const { width, height } = document
  const { raw, info, allowed } = await motionLayerDraft(asset, document, fit, rigLayer(setup)!, placements)
  raw.tags = [{ name: settings.request.name, from: raw.frames[0].id, to: raw.frames.at(-1)!.id, direction: 'forward', repeat: doc.loop ? 0 : 1 }]
  const shaded = structuredClone(raw)
  const cuts: PolishCut[] = []
  for (const [i, frame] of frames.entries()) {
    const id = doc.cuts[i].id
    const data = cutRgba(fit, frame.pose, width, height, true, motionGround(doc), frame.model)
    const pose = await asset.blobs.put(encodePng({ width, height, data }), 'png')
    const root = frame.model.template.parts.find(p => !p.parent)!.id
    const anchors = projectJoints(fit, frame.model).filter(j => j.kind === 'joint' && (j.part === root || frame.support.includes(j.part)))
      .map(j => ({ x: j.x, y: j.y + dy }))
    const feet = Object.fromEntries(Object.entries(frame.feet).map(([bone, f]) => [bone, { x: Math.floor(f.screen.x), y: Math.floor(f.screen.y) }]))
    const cut = { id, key: !!doc.keys[id], pose, poseHash: poseHash(frame), rear: [...depthShade(fit, frame.model)], anchors, feet, support: frame.support }
    cuts.push(cut)
    await shadeMotionCut(asset, info, shaded, cut)
  }
  const reference = await asset.blobs.put(encodePng(await body(asset, setup)), 'png')
  return { action: settings.request.name, direction: direction.dir, loop: doc.loop, cuts, reference, raw, shaded, info, allowed }
}
