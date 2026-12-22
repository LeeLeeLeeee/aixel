import { WEAPON_POSE_ANGLES, WEAPON_POSES } from '../../shared/kinds'
import type { CellPoint } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import type { PixelDocument } from '../methods/pixel/document'
import { blankImage, encodePng, paste, type Rgba } from '../png'

const offset = (image: Rgba, x: number, y: number): number => (y * image.width + x) * 4
const squaredDistance = (a: CellPoint, b: CellPoint): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2

function sourceTip(image: Rgba, grip: CellPoint): CellPoint {
  let tip = grip
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.data[offset(image, x, y) + 3] !== 255) continue
      if (squaredDistance({ x, y }, grip) > squaredDistance(tip, grip)) tip = { x, y }
    }
  }
  if (tip === grip) throw new Error('원본에서 잡는 점과 다른 끝점 칸이 필요합니다.')
  return tip
}

function rotate(source: Rgba, grip: CellPoint, tip: CellPoint, angle: number, width: number, height: number) {
  const radius = Math.ceil(Math.hypot(source.width, source.height))
  const image = blankImage(radius * 2 + 1, radius * 2 + 1)
  const cos = Math.cos(angle), sin = Math.sin(angle)
  const desiredTip = {
    x: radius + (tip.x - grip.x) * cos - (tip.y - grip.y) * sin,
    y: radius + (tip.x - grip.x) * sin + (tip.y - grip.y) * cos
  }
  let left = image.width, right = -1, top = image.height, bottom = -1
  let nearestTip: CellPoint | null = null
  let tipDistance = Infinity
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      // Inverse nearest-neighbor sampling keeps the original colors and avoids holes from forward mapping.
      const sx = Math.round(grip.x + (x - radius) * cos + (y - radius) * sin)
      const sy = Math.round(grip.y - (x - radius) * sin + (y - radius) * cos)
      if (sx < 0 || sy < 0 || sx >= source.width || sy >= source.height) continue
      const start = offset(source, sx, sy)
      const alpha = source.data[start + 3]
      if (!alpha) continue
      image.data.set(source.data.subarray(start, start + 4), offset(image, x, y))
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      if (alpha !== 255 || (x === radius && y === radius)) continue
      const distance = squaredDistance({ x, y }, desiredTip)
      if (distance < tipDistance) {
        nearestTip = { x, y }
        tipDistance = distance
      }
    }
  }
  if (!nearestTip) throw new Error('자세를 돌린 뒤 끝점이 놓일 칸을 찾지 못했습니다.')
  const spareX = width - (right - left + 1), spareY = height - (bottom - top + 1)
  if (spareX < 0 || spareY < 0) throw new Error('돌린 그림이 아이템 크기를 넘습니다. 원본을 줄이거나 AI로 다시 그려 주세요.')
  const x = Math.floor(spareX / 2) - left, y = Math.floor(spareY / 2) - top
  const frame = blankImage(width, height)
  paste(frame, image, x, y, undefined, true)
  return { frame, grip: { x: radius + x, y: radius + y }, tip: { x: nearestTip.x + x, y: nearestTip.y + y } }
}

export async function rotateItemPoses(asset: AssetHandle, source: Rgba, grip: CellPoint | null, draft: PixelDocument): Promise<PixelDocument> {
  const { width, height, finish, layers: [layer] } = draft
  if (!grip || grip.x < 0 || grip.x >= source.width || grip.y < 0 || grip.y >= source.height ||
      source.data[offset(source, grip.x, grip.y) + 3] !== 255) {
    throw new Error('05 확정 그림에서 불투명한 칸에 잡는 점을 찍어 주세요.')
  }
  if (finish?.kind !== 'poses' || layer?.kind !== 'pixel') throw new Error('아이템 자세의 작업본을 만들지 못했습니다.')
  const tip = sourceTip(source, grip)
  const from = Math.atan2(tip.y - grip.y, tip.x - grip.x)
  for (const pose of WEAPON_POSES) {
    const angle = -WEAPON_POSE_ANGLES[pose] * Math.PI / 180 - from
    const result = rotate(source, grip, tip, angle, width, height)
    const { frameId } = finish.poses[pose]
    finish.poses[pose] = { frameId, grip: result.grip, tip: result.tip }
    layer.cels[frameId] = { image: await asset.blobs.put(encodePng(result.frame), 'png'), x: 0, y: 0, z: 0 }
  }
  return draft
}
