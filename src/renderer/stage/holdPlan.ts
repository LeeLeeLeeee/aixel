/**
 * M15c. The checks a 「한 장 움직이기」 cut must pass to be built (python/motion.py move): the moved rows sit above the
 * floor row, and the moved figure stays inside the picture and above the floor. Pure, so the plan screen and its tests
 * read the same rules.
 */
export interface AlphaPicture {
  width: number
  height: number
  /** One alpha value per cell, row by row. */
  alpha: ArrayLike<number>
}

export interface Band {
  left: number
  right: number
  up: number
  down: number
}

/** The floor row (the figure's last row) and the default last moved row, or null for an empty picture. */
export function figureFloor(p: AlphaPicture): { floor: number; defaultLast: number } | null {
  let top = -1, bottom = -1
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      if (!p.alpha[y * p.width + x]) continue
      if (top < 0) top = y
      bottom = y + 1
    }
  }
  if (top < 0) return null
  const floor = bottom - 1
  return { floor, defaultLast: Math.min(Math.floor((top + floor) / 2), floor - 1) }
}

/** The painted cells of rows from–to, or null when they hold none. */
export function bandOf(p: AlphaPicture, from: number, to: number): Band | null {
  let left = Infinity, right = -Infinity, up = Infinity, down = -Infinity
  for (let y = Math.max(0, from); y <= to && y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      if (!p.alpha[y * p.width + x]) continue
      left = Math.min(left, x); right = Math.max(right, x); up = Math.min(up, y); down = Math.max(down, y)
    }
  }
  return left === Infinity ? null : { left, right, up, down }
}

/** How far rows from–to moved by x, y break the build's rules, in cells; 0 when the cut can be built. */
export function excess(p: AlphaPicture, floor: number, from: number, to: number, x: number, y: number): number {
  const rows = Math.max(0, -from) + Math.max(0, to - (floor - 1))
  const b = bandOf(p, from, to)
  if (!b) return rows
  return rows + Math.max(0, -(b.left + x)) + Math.max(0, b.right + x - (p.width - 1)) +
    Math.max(0, -(b.up + y)) + Math.max(0, b.down + y - (floor - 1))
}

/** The words for a break `excess` counts, or '' when there is none. */
export function misfitText(p: AlphaPicture, floor: number, from: number, to: number, x: number, y: number): string {
  if (to > floor - 1) return '옮길 행은 바닥 줄보다 위에 있어야 합니다'
  const b = bandOf(p, from, to)
  if (!b) return ''
  if (b.left + x < 0 || b.right + x > p.width - 1 || b.up + y < 0) return '이 행까지 옮기면 그림 칸 밖으로 나가 여기서 멈춥니다'
  if (b.down + y > floor - 1) return '이 행까지 옮기면 바닥 줄을 덮어 여기서 멈춥니다'
  return ''
}

/**
 * From `from` toward `want` one row at a time while the break does not grow: a cut that fits stops before it would break
 * a rule, and a cut already out of range (a new base picture with a higher floor) can be dragged back into range.
 */
export function walkRows(from: number, want: number, score: (row: number) => number): number {
  let n = from
  while (n !== want) {
    const next = n + Math.sign(want - n)
    if (score(next) > score(n)) break
    n = next
  }
  return n
}
