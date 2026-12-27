import { POSE_ANGLE_OFF, POSE_LENGTH_OFF, type PoseCell, posesTooBig, WEAPON_POSE_ANGLES, WEAPON_POSE_LABELS, WEAPON_POSES } from '../../shared/kinds'
import type { CellPoint, StageCheck } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import type { PixelDocument } from '../methods/pixel/document'
import { blankImage, encodePng, parseHex, paste, type Rgba } from '../png'
import { drawnOutlineRule } from '../stages/kindPixelization'

const offset = (image: Rgba, x: number, y: number): number => (y * image.width + x) * 4
const squaredDistance = (a: CellPoint, b: CellPoint): number => (a.x - b.x) ** 2 + (a.y - b.y) ** 2

/** The far end of an item: the opaque cell farthest from its grip. */
export function itemTip(image: Rgba, grip: CellPoint): CellPoint {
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

/** Keep the painted tip fixed and place the hand along the existing axis. */
export function shiftedGrip(image: Rgba, { grip, tip }: PoseCell, angle: number, length: number): CellPoint | null {
  if (!tip || !grip) return grip
  const old = Math.sqrt(squaredDistance(grip, tip))
  if (!old) return grip
  const target = { x: tip.x + (grip.x - tip.x) * length / old, y: tip.y + (grip.y - tip.y) * length / old }
  let best = grip, distance = Infinity
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.data[offset(image, x, y) + 3] !== 255) continue
      const reach = Math.hypot(tip.x - x, y - tip.y)
      if (!reach || Math.abs(reach - length) > POSE_LENGTH_OFF) continue
      const measured = Math.atan2(y - tip.y, tip.x - x) * 180 / Math.PI
      if (Math.abs((measured - angle + 540) % 360 - 180) > POSE_ANGLE_OFF) continue
      const d = squaredDistance({ x, y }, target)
      if (d >= distance) continue
      distance = d
      best = { x, y }
    }
  }
  return best
}

const SIDES = [[0, -1], [-1, 0], [1, 0], [0, 1]] as const

export function opaque(image: Rgba, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < image.width && y < image.height && image.data[offset(image, x, y) + 3] !== 0
}

type OutlineColor = ReturnType<typeof parseHex>
const luma = ([r, g, b]: OutlineColor): number => 0.299 * r + 0.587 * g + 0.114 * b

function matchesOutline(image: Rgba, x: number, y: number, line: OutlineColor): boolean {
  if (!opaque(image, x, y)) return false
  const start = offset(image, x, y)
  return image.data[start + 3] === 255 && line.every((value, channel) => image.data[start + channel] === value)
}

function atEdge(image: Rgba, x: number, y: number): boolean {
  return SIDES.some(([dx, dy]) => !opaque(image, x + dx, y + dy))
}

function restoreOutline(source: Rgba, rotated: Rgba, frame: Rgba, line: OutlineColor,
  mapToSource: (x: number, y: number) => CellPoint, left: number, top: number): number {
  const samples = [-0.375, 0, 0.375]
  let clipped = 0
  for (let y = -1; y <= frame.height; y++) {
    for (let x = -1; x <= frame.width; x++) {
      const rx = x - left, ry = y - top
      if (opaque(rotated, rx, ry)) continue
      // Only close a newly exposed fill edge, never a fill edge already open in the source.
      const neighbors = SIDES.filter(([dx, dy]) => opaque(rotated, rx + dx, ry + dy) &&
        !matchesOutline(rotated, rx + dx, ry + dy, line))
      if (neighbors.length === 0 || neighbors.some(([dx, dy]) => {
        const { x: sx, y: sy } = mapToSource(rx + dx, ry + dy)
        return atEdge(source, sx, sy)
      })) continue

      // The target cell must overlap the original outline under the inverse rotation.
      if (!samples.some((dx) => samples.some((dy) => {
        const { x: sx, y: sy } = mapToSource(rx + dx, ry + dy)
        return matchesOutline(source, sx, sy, line) && atEdge(source, sx, sy)
      }))) continue
      if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) {
        clipped++
        continue
      }
      frame.data.set([...line, 255], offset(frame, x, y))
    }
  }
  return clipped
}

function rotate(source: Rgba, grip: CellPoint, tip: CellPoint, angle: number, width: number, height: number, line?: OutlineColor) {
  const radius = Math.ceil(Math.hypot(source.width, source.height))
  const image = blankImage(radius * 2 + 1, radius * 2 + 1)
  const cos = Math.cos(angle), sin = Math.sin(angle)
  const mapToSource = (x: number, y: number) => ({
    x: Math.round(grip.x + (x - radius) * cos + (y - radius) * sin),
    y: Math.round(grip.y - (x - radius) * sin + (y - radius) * cos)
  })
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
      const { x: sx, y: sy } = mapToSource(x, y)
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
  if (spareX < 0 || spareY < 0) throw new Error(posesTooBig(width, Math.max(right - left, bottom - top) + 1))
  const x = Math.floor(spareX / 2) - left, y = Math.floor(spareY / 2) - top
  const frame = blankImage(width, height)
  paste(frame, image, x, y, undefined, true)
  const clipped = line ? restoreOutline(source, image, frame, line, mapToSource, x, y) : 0
  return { frame, clipped, grip: { x: radius + x, y: radius + y }, tip: { x: nearestTip.x + x, y: nearestTip.y + y } }
}

export function itemGrip(source: Rgba, grip: CellPoint | null): CellPoint {
  if (!grip || grip.x < 0 || grip.x >= source.width || grip.y < 0 || grip.y >= source.height ||
      source.data[offset(source, grip.x, grip.y) + 3] !== 255) {
    throw new Error('05 확정 그림에서 불투명한 칸에 잡는 점을 찍어 주세요.')
  }
  return grip
}

export async function rotateItemPoses(asset: AssetHandle, source: Rgba, point: CellPoint | null, draft: PixelDocument): Promise<{ document: PixelDocument; checks: StageCheck[] }> {
  const { width, height, finish, layers: [layer] } = draft
  const grip = itemGrip(source, point)
  if (finish?.kind !== 'poses' || layer?.kind !== 'pixel') throw new Error('아이템 자세의 작업본을 만들지 못했습니다.')
  const tip = itemTip(source, grip)
  const from = Math.atan2(tip.y - grip.y, tip.x - grip.x)
  const line = await drawnOutlineRule(asset) === 'darkest'
    ? draft.palette.map(parseHex).sort((a, b) => luma(a) - luma(b))[0] : undefined
  const checks: StageCheck[] = []
  for (const pose of WEAPON_POSES) {
    const angle = -WEAPON_POSE_ANGLES[pose] * Math.PI / 180 - from
    const result = rotate(source, grip, tip, angle, width, height, line)
    const { frameId } = finish.poses[pose]
    if (result.clipped) checks.push({
      id: 'rotatedOutlineClipped', label: '외곽선 빈 곳', level: 'notice', ok: false,
      text: `${WEAPON_POSE_LABELS[pose]} 자세에서 돌린 외곽선이 그림 칸을 벗어나 메우지 못했습니다.`,
      amount: `${result.clipped}칸`, cells: [], cellCount: result.clipped, frameId, candidateId: null, proposalId: null
    })
    finish.poses[pose] = { frameId, grip: result.grip, tip: result.tip }
    layer.cels[frameId] = { image: await asset.blobs.put(encodePng(result.frame), 'png'), x: 0, y: 0, z: 0 }
  }
  return { document: draft, checks }
}
