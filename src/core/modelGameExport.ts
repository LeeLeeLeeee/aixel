import { modelSendNoBase, modelSendRedraw } from '../shared/motionPose'
import { poseStrides } from '../shared/poseStride'
import type { AssetHandle } from './asset'
import { blankImage, encodePng, paste } from './png'
import { reserveModelMotionId } from './stages/modelMotionIds'
import { poseContext } from './stages/motionPose'
import { drawnReference } from './stages/motions'
import { movedPose } from './stages/planCanvas'
import { nameProblem, planPose } from './stages/poseMotion'
import { cutsOutside, drawPoses } from './stages/poseSheet'

export interface ModelPoseSend {
  id: string
  hash: string
}

export async function modelGameMotions(asset: AssetHandle, send: ModelPoseSend, drawn: ReadonlySet<string>, confirmed: ReadonlySet<string>) {
  const session = await poseContext(asset, send.id)
  if (session.view?.hash !== send.hash) throw new Error('자세가 바뀌었습니다. 화면을 확인한 뒤 다시 보내 주세요.')
  const copy = session.copies.find(({ id }) => id === send.id)!
  if (session.modelSendWhy) throw new Error(session.modelSendWhy)
  if (confirmed.has(copy.name)) throw new Error(modelSendRedraw)

  const dirs = session.directions.flatMap(({ dir, flip, kept, drawable, registered }, i) =>
    drawable && !flip && !kept && (!i || drawn.has(dir)) ? [{ dir: i ? dir : undefined, registered }] : [])
  if (!dirs.length) throw new Error(modelSendNoBase)
  const entries = []
  for (const { dir, registered } of dirs) {
    const name = dir ? `${copy.name}-${dir}` : copy.name
    if (confirmed.has(name)) throw new Error(modelSendRedraw)
    const problem = !registered && await nameProblem(asset, copy, dir)
    if (problem) throw new Error(problem)
    const [planned, source] = await Promise.all([planPose(asset, session, 0, dir), drawnReference(asset, dir)])
    if (!planned || !source) throw new Error('방향 그림을 먼저 확정해 주세요.')
    const { doc, frames, pose, share } = planned
    const { width, height } = source.document
    const fitted = { ...pose, fit: { ...pose.fit, scale: pose.fit.scale * share } }
    const outside = cutsOutside(fitted, frames, { width, height })
    const wide = Math.max(0, ...outside.map((cut) => cut?.across ?? 0))
    const canvas = { width: width + 2 * wide, height }
    const moved = movedPose(fitted, wide)
    const clipped = cutsOutside(moved, frames, canvas).flatMap((cut, i) => cut ? [i + 1] : [])
    if (clipped.length) throw new Error(`${name}: 캔버스 밖으로 나가는 컷이 있습니다 (${clipped.join(', ')}).`)
    const pictures = await drawPoses(moved, frames, canvas, 1)
    const sheet = blankImage(canvas.width * pictures.length, height)
    pictures.forEach((picture, i) => paste(sheet, picture, canvas.width * i, 0, undefined, true))
    const strides = poseStrides(doc, fitted.fit)
    entries.push({
      name,
      motion: {
        motionId: asset.meta.motions[name] ?? await reserveModelMotionId(asset, copy.id, name),
        cutIds: doc.cuts.map(({ id }) => id)
      },
      layout: {
        frameWidth: canvas.width, frameHeight: height, frameCount: doc.cuts.length,
        durations: doc.cuts.map(({ ms }) => ms), loop: doc.loop, directionGroundY: pose.floor,
        pictureSource: 'model',
        ...(strides && { strides }),
        ...(dir && { of: copy.name, dir })
      },
      bytes: encodePng(sheet)
    })
  }
  return entries
}
