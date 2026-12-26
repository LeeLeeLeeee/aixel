/** 이름표 안에서 눌러 적는 숫자 하나. */
export interface TagNumber { name?: string; unit?: string; value: number; min: number; max: number; step?: number; save: (value: number) => void }
export interface Box { x: number; y: number; width: number; height: number }

const GAP = 12
const over = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))
const range = (value: number, min: number, max: number): number => Math.max(min, Math.min(Math.max(min, max), value))
/** 이름표에서 손잡이에 가장 가까운 점. */
export const nearest = (box: Box, at: { x: number; y: number }): { x: number; y: number } =>
  ({ x: range(at.x, box.x, box.x + box.width), y: range(at.y, box.y, box.y + box.height) })

/** 이름표의 자리: 그림, 손잡이, 먼저 놓은 이름표를 피해 손잡이에서 가장 가까운 곳. 빈 곳이 없으면 가장 덜 겹치는 곳. */
export function placeTags(tags: readonly { at: { x: number; y: number }; width: number; height: number }[], pictures: readonly Box[],
  handles: readonly Box[], board: { width: number; height: number }): Box[] {
  const placed: Box[] = []
  for (const { at, width, height } of tags) {
    const xs = [at.x - width / 2, at.x + GAP, at.x - GAP - width]
    const ys = [at.y - height / 2, at.y + GAP, at.y - GAP - height]
    for (const picture of pictures) {
      xs.push(picture.x + picture.width + GAP, picture.x - GAP - width)
      ys.push(picture.y + picture.height + GAP, picture.y - GAP - height)
    }
    const rows = ys.flatMap((y) => Array.from({ length: 17 }, (_, i) => y + (i - 8) * (height + 4)))
    const taken = [...pictures, ...handles, ...placed]
    let best: Box | null = null
    let least = Infinity
    for (const left of xs) for (const top of rows) {
      const box = { x: range(left, 4, board.width - width - 4), y: range(top, 4, board.height - height - 4), width, height }
      const near = nearest(box, at)
      const cost = Math.hypot(near.x - at.x, near.y - at.y) + taken.reduce((sum, other) => sum + over(box, other), 0) * 100
      if (cost < least) { least = cost; best = box }
    }
    placed.push(best!)
  }
  return placed
}
