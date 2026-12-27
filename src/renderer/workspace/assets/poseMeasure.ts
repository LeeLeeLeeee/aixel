import type { CellPoint } from '../../../shared/stages'
import { POSE_ANGLE_OFF, POSE_LENGTH_OFF } from '../../../shared/kinds'

/** Both bottom and foot are edges just below the last painted row. */
export function poseDepth(handY: number, gripY: number, bottom: number, foot: number): number {
  return Math.max(0, handY - gripY + bottom - foot)
}

export function defaultPoseCut(cuts: { motion?: string; depth: number }[]): number {
  if (!cuts.length) return 0
  const min = Math.min(...cuts.map(cut => cut.depth))
  const best = cuts.filter(cut => cut.depth === min)
  const first = best.filter(cut => cut.motion === best[0].motion)
  return cuts.indexOf(first[Math.floor(first.length / 2)])
}

export type Painted = (at: CellPoint) => boolean

const signed = (value: number): string => value < 0 ? `−${-value}` : `${value}`

/** What is wrong with a pose's two points (null: nothing), and their angle and length in words once both are placed. */
export function measurePose({ grip, tip }: { grip: CellPoint | null; tip: CellPoint | null }, angle: number, iconLength: number | null, painted: Painted): { problem: string | null; angle: string; length: string } {
  if (!grip || !tip) return { problem: grip ? '끝점 없음' : tip ? '잡는 점 없음' : '점 없음', angle: `기준 ${signed(angle)}°`, length: '' }
  const measured = Math.atan2(grip.y - tip.y, tip.x - grip.x) * 180 / Math.PI
  const length = Math.hypot(tip.x - grip.x, tip.y - grip.y)
  const off = Math.abs((measured - angle + 540) % 360 - 180)
  return {
    problem: !painted(grip) || !painted(tip) ? '빈 칸 위의 점' : !length ? '두 점이 같은 칸'
      : off > POSE_ANGLE_OFF ? '각도가 벗어남' : iconLength !== null && Math.abs(length - iconLength) > POSE_LENGTH_OFF ? '길이가 벗어남' : null,
    angle: `${signed(+measured.toFixed(1))}° · 기준 ${signed(angle)}°`,
    length: `${length.toFixed(1)}px${iconLength === null ? '' : ` · 아이콘 ${iconLength.toFixed(1)}px`}`
  }
}

/** The painted cell a dropped point holds to: its own, else the nearest one around it, else its own again. */
export function toPainted(at: CellPoint, painted: Painted): CellPoint {
  if (painted(at)) return at
  const near = [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => ({ x: at.x + dx, y: at.y + dy }))).filter(painted)
  const far = (cell: CellPoint): number => Math.hypot(cell.x - at.x, cell.y - at.y)
  return near.sort((a, b) => far(a) - far(b))[0] ?? at
}

/** Where the far end belongs around the grip: the pose's angle and the icon's length, each with what the check allows. */
export function tipZone(grip: CellPoint, angle: number, iconLength: number): string {
  const low = Math.max(0, iconLength - POSE_LENGTH_OFF), high = iconLength + POSE_LENGTH_OFF
  const at = (degrees: number, reach: number): string => {
    const radians = degrees * Math.PI / 180
    return `${(grip.x + 0.5 + Math.cos(radians) * reach).toFixed(3)} ${(grip.y + 0.5 - Math.sin(radians) * reach).toFixed(3)}`
  }
  const from = angle - POSE_ANGLE_OFF, to = angle + POSE_ANGLE_OFF
  return `M${at(from, low)}A${low} ${low} 0 0 0 ${at(to, low)}L${at(to, high)}A${high} ${high} 0 0 1 ${at(from, high)}Z`
}
