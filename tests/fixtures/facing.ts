/** W223: a picture made looking right, drawn as a character of each view shows itself first. */
export type Camera = 'top-down' | 'quarter' | 'side'
type Cell = readonly [number, number]

/** Down from above, along the floor's line to the lower right in a quarter view, to the right from the side. */
export function facing(camera: Camera, size: number, angle = Math.atan(0.5)): { to: (cell: Cell) => [number, number]; from: (cell: Cell) => [number, number] } {
  if (camera === 'top-down') return { to: ([x, y]) => [size - 1 - y, x], from: ([x, y]) => [y, size - 1 - x] }
  if (camera === 'side') return { to: ([x, y]) => [x, y], from: ([x, y]) => [x, y] }
  const [cos, sin, c] = [Math.cos(angle), Math.sin(angle), (size - 1) / 2]
  return {
    to: ([x, y]) => [Math.round((x - c) * cos - (y - c) * sin + c), Math.round((x - c) * sin + (y - c) * cos + c)],
    from: ([x, y]) => [(x - c) * cos + (y - c) * sin + c, (y - c) * cos - (x - c) * sin + c]
  }
}
