import { motionGround } from '../../shared/bodyMotion'
import { poseDirectionFit } from '../../shared/motionPose'
import { projectJoints } from '../../shared/mannequinModel'
import { cutRgba } from '../../shared/mannequinSheet'
import { projectMotion } from '../../shared/motionPoseChecks'
import { hashJson } from '../hash'
import type { AssetHandle } from '../asset'
import { applyDepthShade, depthShade } from '../methods/pixel/depthShade'
import type { PixelDocument } from '../methods/pixel/document'
import { blankImage, encodePng, paste, pastePixel } from '../png'
import { draftPictures, type DraftPlacement } from './motionDraftPicture'
import { motionLayerDraft, motionParts, type PartInfo, type PlacedPart } from './motionLayers'
import { opaque, overdrawMotion } from './motionLocks'
import type { PolishCut, PolishPlan } from './motionPolish'
import { isPoseCopy, poseContext } from './motionPose'
import { characterModel } from './modelOffer'
import type { MotionSettings } from './motions'
import { body } from './pictures'
import { rigLayer } from './rigStages'
import { onSideFloor } from './sideWalk'
import { readPinned } from './state'

/** Apply the preview's depth rule to the exposed cells only. Keep hidden artwork intact. */
export async function shadeMotionCut(asset: AssetHandle, info: Record<string, PartInfo>, doc: PixelDocument, cut: PolishCut, allowed: PolishPlan['allowed']) {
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
    overdrawMotion(parts, part, (source, j) => {
      pastePixel(flat, source.image, j, j)
      owners[j] = source.bone
      top.set(j, source)
    })
  }
  const rear = new Set(cut.rear)
  const skipped = applyDepthShade(flat, rear, owners, coverage, doc.ramps ?? [], i => allowed[top.get(i)!.id] ?? [])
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
  return skipped
}

/** Only shoes move to fit the floor. Keep the drawn root and its unshifted 3D comparison. */
export function motionAnchors(joints: ReturnType<typeof projectJoints>, root: string, support: string[], dy: number, center?: PlacedPart) {
  const joint = joints.find(j => j.kind === 'joint' && j.part === root)!
  const projected = { x: joint.x, y: joint.y }
  const placed = center?.pivot ? { x: center.x + center.pivot.x, y: center.y + center.pivot.y } : projected
  const ankles = joints.filter(j => j.kind === 'joint' && support.includes(j.part) && j.part !== root)
    .map(j => ({ x: j.x, y: j.y + dy }))
  return { anchors: [placed, ...ankles], projected }
}

// Compare world contacts so reopening a cut does not change its pose hash.
function poseHash({ pose, feet, support }: DraftPlacement['frames'][number]) {
  return hashJson([pose, support, Object.values(feet).map(f => f.world.toArray())])
}

/** Compare the live pose with the accepted cuts without rebuilding any PNGs. */
export async function currentPoses(asset: AssetHandle, settings: MotionSettings, plan: PolishPlan) {
  const session = await poseContext(asset, settings.model?.motionId)
  const doc = session.view?.document
  const direction = session.directions.find(d => d.dir === plan.direction)
  if (!doc || doc.kind !== 'motion' || !direction || doc.cuts.length !== plan.cuts.length ||
    doc.cuts.some((c, i) => c.id !== plan.cuts[i].id)) {
    return { live: { ...plan, cuts: plan.cuts.map(c => ({ ...c, poseHash: '' })) } }
  }
  const source = settings.dir ? await readPinned(asset, settings.source) : undefined
  const placed = source && (await characterModel(asset, source)).fit
  const facing = poseDirectionFit(session, { dir: direction.dir, fit: placed })
  const fit = source ? onSideFloor(facing, source.document) : facing
  const frames = projectMotion(fit, doc, direction.amount)
  const live = { ...plan, loop: doc.loop, cuts: plan.cuts.map((c, i) => ({
    ...c, key: !!doc.keys[c.id], poseHash: poseHash(frames[i])
  })) }
  const projections = frames.map(({ model, feet }, i) => {
    const cut = plan.cuts[i]
    if (live.cuts[i].poseHash !== cut.poseHash) return
    // Each cut keeps its original cycle shift. Older drafts pinned the projected contact row.
    const id = Object.keys(cut.feet)[0]
    const dy = cut.footShift ?? (id ? cut.feet[id].y - Math.floor(feet[id].screen.y) : 0)
    return { model, fit: { ...fit, ground: { ...fit.ground, y: fit.ground.y + dy } } }
  })
  return { live, projections }
}

export async function polishPlan(asset: AssetHandle, settings: MotionSettings, options: {resourceRoot: string; pythonPath?: string}, registered = settings): Promise<PolishPlan> {
  const session = await poseContext(asset, settings.model?.motionId)
  const doc = session.view?.document
  const direction = session.directions.find(d => d.dir === (settings.dir ?? session.directions[0].dir))
  if (!session.view?.confirmWhy || session.view.version !== settings.model?.version ||
    !doc || doc.kind !== 'motion' || !direction || direction.flip || !session.copies.some(c => isPoseCopy(registered, c))) {
    throw new Error('이 방향의 키를 먼저 확정해 주세요.')
  }
  const source = await readPinned(asset, settings.source)
  const placed = settings.dir ? (await characterModel(asset, source)).fit : undefined
  const facing = poseDirectionFit(session, { dir: direction.dir, fit: placed })
  let draft: DraftPlacement | undefined
  await draftPictures(asset, source.document, facing, doc, direction.amount, options, result => { draft = result })
  if (!draft) throw new Error('부위 배치를 만들 수 없습니다.')
  const { frames, document, placements, allowed, dy, footTargets, fit, setup } = draft
  const { width, height } = document
  const { raw, info } = await motionLayerDraft(asset, document, rigLayer(setup)!, placements)
  raw.tags = [{ name: settings.request.name, from: raw.frames[0].id, to: raw.frames.at(-1)!.id, direction: 'forward', repeat: doc.loop ? 0 : 1 }]
  const shaded = structuredClone(raw)
  const cuts: PolishCut[] = []
  const aligned = { ...fit, ground: { ...fit.ground, y: fit.ground.y + dy } }
  for (const [i, frame] of frames.entries()) {
    const id = doc.cuts[i].id
    const data = cutRgba(aligned, frame.pose, width, height, true, motionGround(doc), frame.model)
    const pose = await asset.blobs.put(encodePng({ width, height, data }), 'png')
    const root = frame.model.template.parts.find(p => !p.parent)!.id
    const center = placements.get(id)?.find(p => info[p.partId]?.center)
    const targets = motionAnchors(projectJoints(fit, frame.model), root, frame.support, dy, center)
    const cut: PolishCut = { id, key: !!doc.keys[id], pose, poseHash: poseHash(frame), rear: [...depthShade(fit, frame.model)],
      ...targets, feet: footTargets[i], footShift: dy, support: frame.support }
    cuts.push(cut)
    cut.shadeSkipped = await shadeMotionCut(asset, info, shaded, cut, allowed)
  }
  const reference = await asset.blobs.put(encodePng(await body(asset, source.document)), 'png')
  return { action: settings.request.name, direction: direction.dir, loop: doc.loop, cuts, reference, raw, shaded, info, allowed }
}
