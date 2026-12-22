import { clamp } from './stage'

export type Point = readonly [x: number, y: number]
type Matrix = readonly [number, number, number, number]

const FLAT: Matrix = [1, 0, 0, 1], DIAMOND: Matrix = [0.5, -0.5, 0.25, 0.25]
/** 바닥 칸을 화면에 놓는 법. 옆모습(0)과 탑다운(2)은 네모, 쿼터뷰(1)는 마름모로 `propCanvas`와 같은 비율입니다. */
export function groundMatrix(turn: number): Matrix {
  const q = clamp(1 - Math.abs(turn - 1), 0, 1)
  return FLAT.map((flat, i) => flat + (DIAMOND[i] - flat) * q) as unknown as Matrix
}
/** 가로 칸 x, 세로 칸 y, 위로 z칸인 자리. */
export type Project = (x: number, y: number, z?: number) => Point
export const project = (m: Matrix, [ox, oy]: Point, unit: number): Project => (x, y, z = 0) => [ox + (m[0] * x + m[1] * y) * unit, oy + (m[2] * x + m[3] * y - z) * unit]
/** 화면에서 끈 거리를 바닥의 가로와 세로 칸으로 바꿉니다. */
export function unproject(m: Matrix, unit: number, dx: number, dy: number): Point {
  const d = m[0] * m[3] - m[1] * m[2]
  return [(m[3] * dx - m[1] * dy) / d / unit, (m[0] * dy - m[2] * dx) / d / unit]
}
export function boundsOf(points: readonly Point[]): { left: number; right: number; top: number; bottom: number } {
  const xs = points.map(([x]) => x), ys = points.map(([, y]) => y)
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }
}
/** 그림이 가운데 오는 원점. */
export function centered(m: Matrix, unit: number, corners: readonly (readonly [number, number, number])[], cx: number, cy: number): Point {
  const at = project(m, [0, 0], unit), { left, right, top, bottom } = boundsOf(corners.map((corner) => at(...corner)))
  return [cx - (left + right) / 2, cy - (top + bottom) / 2]
}
export const cellAt = (at: Project, x: number, y: number, w = 1, h = 1, z = 0): Point[] => [at(x, y, z), at(x + w, y, z), at(x + w, y + h, z), at(x, y + h, z)]
export const outline = (points: readonly Point[]): string => `M${points.map((point) => point.join(' ')).join('L')}Z`
