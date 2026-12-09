import type { CellEdit, Point } from './tools/grid'

export function editedDither(
  before: readonly Point[] | undefined, cells: readonly CellEdit[], dither: boolean | undefined, dx = 0, dy = 0
): Point[] | undefined {
  if (!before?.length && !dither) return undefined
  const key = (x: number, y: number) => `${x},${y}`
  const marks = new Map<string, Point>()
  for (const p of before ?? []) marks.set(key(p.x + dx, p.y + dy), { x: p.x + dx, y: p.y + dy })
  for (const { x, y, after } of cells) {
    if (dither && after !== null) marks.set(key(x, y), { x, y })
    else marks.delete(key(x, y))
  }
  return marks.size ? [...marks.values()] : undefined
}

export function placeDither(
  marks: readonly Point[] | undefined, x: number, y: number, width: number, height: number
): number[] | undefined {
  return marks?.flatMap((p) => {
    const px = p.x + x, py = p.y + y
    return px >= 0 && px < width && py >= 0 && py < height ? [py * width + px] : []
  })
}
