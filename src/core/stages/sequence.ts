import { cameraFor, partSilhouettes, toScreen } from '../../shared/mannequinModel'
import type { CutBox, CutPlaces, SequenceMotion } from '../../shared/sequence'
import type { StageTarget } from '../../shared/stages'
import type { PlanPose } from '../../shared/motionPlan'
import { openAsset, type AssetHandle } from '../asset'
import { openLibrary } from '../library'
import type { PixelDocument } from '../methods/pixel/document'
import { renderFrame } from '../methods/pixel/render'
import { encodePng, type Rgba } from '../png'
import { documentHash, StageStore } from '../stage'
import { cutKinds } from './drawnCuts'
import { finishPreviewFor } from './finishStep'
import { motionStageId, readMotion } from './motions'
import { pngUrl } from './pictures'
import { poseFrames } from './poseSheet'

/** The parts read as the body, by body plan. */
const BODY = ['torso', 'chest']

function boxOf(cells: Uint8Array | undefined, width: number): CutBox | null {
  if (!cells) return null
  const box = { left: Infinity, top: Infinity, right: -1, bottom: -1 }
  cells.forEach((on, i) => {
    if (!on) return
    const [x, y] = [i % width, Math.floor(i / width)]
    box.left = Math.min(box.left, x)
    box.right = Math.max(box.right, x)
    box.top = Math.min(box.top, y)
    box.bottom = Math.max(box.bottom, y)
  })
  return box.right < 0 ? null : box
}

/** Cut id → where the 모형 has its parts. Empty when the pose can no longer be read: nothing is measured then. */
async function placesOf(asset: AssetHandle, pose: PlanPose, width: number, height: number): Promise<Map<string, CutPlaces>> {
  const { doc, frames } = await poseFrames(asset, pose)
  return new Map(frames.map(({ model, support, feet }, i) => {
    const seen = partSilhouettes(pose.fit, model, width, height)
    const body = BODY.find((id) => seen.has(id))
    return [doc.cuts[i].id, {
      feet: Object.fromEntries(support.filter((id) => feet[id]).map((id) => [id, toScreen(pose.fit, cameraFor(pose.fit.view), feet[id].world).x])),
      body: body ? boxOf(seen.get(body), width) : null, head: boxOf(seen.get('head'), width)
    }]
  }))
}

/** How far a cut was moved whole since `first`, the picture its pose was drawn into; 0, 0 when it was also redrawn. */
export function movedSince(first: Rgba, now: Rgba): { x: number; y: number } {
  const still = { x: 0, y: 0 }
  const corner = ({ width, data }: Rgba): [number, number] => {
    let [left, top] = [Infinity, Infinity]
    for (let i = 3; i < data.length; i += 4) {
      if (!data[i]) continue
      left = Math.min(left, (i >> 2) % width)
      top = Math.min(top, Math.floor((i >> 2) / width))
    }
    return [left, top]
  }
  if (first.width !== now.width || first.height !== now.height) return still
  const [from, to] = [corner(first), corner(now)]
  const by = { x: to[0] - from[0], y: to[1] - from[1] }
  if (!Number.isFinite(by.x) || !by.x && !by.y) return still
  const cell = ({ width, height, data }: Rgba, x: number, y: number): number =>
    x < 0 || y < 0 || x >= width || y >= height || !data[(y * width + x) * 4 + 3] ? 0
      : (data[(y * width + x) * 4] << 16 | data[(y * width + x) * 4 + 1] << 8 | data[(y * width + x) * 4 + 2]) + 1
  for (let y = 0; y < now.height; y++) for (let x = 0; x < now.width; x++) if (cell(now, x, y) !== cell(first, x - by.x, y - by.y)) return still
  return by
}

const shifted = (places: CutPlaces, { x, y }: { x: number; y: number }): CutPlaces => {
  const box = (part: CutBox | null): CutBox | null => part && { left: part.left + x, right: part.right + x, top: part.top + y, bottom: part.bottom + y }
  return { feet: Object.fromEntries(Object.entries(places.feet).map(([id, at]) => [id, at + x])), body: box(places.body), head: box(places.head) }
}

/** The drawn motions that face the same way as `target`'s: its work draft, else its confirmed 판. Nothing is written. */
export async function sequenceMotions(target: StageTarget, only?: string): Promise<SequenceMotion[]> {
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  const facing = (await readMotion(new StageStore<PixelDocument>(asset, target.stageId))).dir
  const out: SequenceMotion[] = []
  for (const [name, id] of Object.entries(asset.meta.motions)) {
    const stage = new StageStore<PixelDocument>(asset, motionStageId(id))
    if (only && stage.stageId !== only) continue
    const settings = await readMotion(stage).catch(() => null)
    if (!settings || settings.dir !== facing) continue
    const document = await stage.hasDraft() ? (await stage.readDraft()).document : (await stage.latestVersion())?.document
    if (!document?.frames.length) continue
    const { width, height } = document
    const pose = settings.aiPlan?.pose
    const places = pose ? await placesOf(asset, pose, width, height).catch(() => null) : null
    const render = (from: PixelDocument, frameId: string) => renderFrame(from, { blobs: asset.blobs }, frameId, cutKinds(settings), settings.imported?.smooth)
    const first = places && await stage.latestVersion() ? (await stage.readVersion(1)).document : null
    out.push({
      stageId: stage.stageId, name: settings.of ?? name, hash: documentHash(document), width, height, floor: pose?.floor ?? height - 1,
      finish: settings.imported ? null : await finishPreviewFor(asset, stage.stageId, document),
      cuts: await Promise.all(document.frames.map(async ({ id: frameId, durationMs }) => {
        const picture = await render(document, frameId)
        const found = places?.get(frameId)
        const by = found && first?.frames.some((frame) => frame.id === frameId) ? movedSince(await render(first, frameId), picture) : { x: 0, y: 0 }
        return { id: frameId, durationMs, preview: pngUrl(encodePng(picture)), places: found ? shifted(found, by) : null }
      }))
    })
  }
  return out
}
