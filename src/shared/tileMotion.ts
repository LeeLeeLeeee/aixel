import type { TileMotion, TileMotionDirection, TileView } from './tileKinds'
import type { Rgba } from './layered/sample'

type RgbaInput = Omit<Rgba, 'data'> & { data: Uint8Array | Uint8ClampedArray }

const QUARTER_SHIFT: Record<TileMotionDirection, readonly [number, number]> = {
  down: [1, 1], up: [-1, -1], left: [-1, 1], right: [1, -1],
  'down-right': [1, 0], 'down-left': [0, 1], 'up-right': [0, -1], 'up-left': [-1, 0]
}
const SQUARE_SHIFT = { down: [0, 1], up: [0, -1], left: [-1, 0], right: [1, 0] } as const
const mod = (value: number, size: number): number => ((value % size) + size) % size

/** 2-1: the pattern lies on the tile grid, including both half-cell translations in quarter view. */
export function tileMotionUv(x: number, y: number, view: TileView): [number, number] {
  return view === 'quarter'
    ? [Math.floor((2 * x + 4 * y + 3) / 4), Math.floor((4 * y - 2 * x + 1) / 4)]
    : [x, y]
}

/** 2-2: one cut of the repeating pattern, in a tile's local coordinates. */
export function tileMotionPattern(pattern: RgbaInput, view: TileView, direction: TileMotionDirection, cuts: TileMotion['cuts'], k: number): Rgba {
  const size = pattern.width
  if (size !== pattern.height) throw new Error('움직임 무늬는 정사각형이어야 합니다.')
  const quarter = view === 'quarter'
  const shift = quarter ? QUARTER_SHIFT[direction] : SQUARE_SHIFT[direction as keyof typeof SQUARE_SHIFT]
  if (!shift) throw new Error('대각선 흐름은 쿼터뷰에서만 쓸 수 있습니다.')
  const [du, dv] = shift
  const distance = Math.floor(mod(k, cuts) * size / cuts)
  const width = quarter ? size * 2 : size
  const data = new Uint8ClampedArray(width * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < width; x++) {
      const [u, v] = tileMotionUv(x, y, view)
      const from = (mod(v - distance * dv, size) * size + mod(u - distance * du, size)) * 4
      if (pattern.data[from + 3] < 128) continue
      const to = (y * width + x) * 4
      data.set(pattern.data.subarray(from, from + 3), to)
      data[to + 3] = 255
    }
  }
  return { width, height: size, data }
}

/** 2-3: stamp opaque pattern pixels through the mask. Partial pattern alpha is clamped at 128. */
export function tileMotionCut(
  tile: RgbaInput,
  mask: RgbaInput,
  motion: Pick<TileMotion, 'direction' | 'cuts'> & { view: TileView; pattern: RgbaInput | null },
  k: number
): Rgba {
  const data = new Uint8ClampedArray(tile.data)
  if (motion.pattern) {
    const pattern = tileMotionPattern(motion.pattern, motion.view, motion.direction, motion.cuts, k)
    if (pattern.width !== tile.width || pattern.height !== tile.height || mask.width !== tile.width || mask.height !== tile.height) {
      throw new Error('타일과 무늬 또는 마스크의 크기가 맞지 않습니다.')
    }
    for (let i = 0; i < data.length; i += 4) {
      if (mask.data[i + 3] !== 255 || pattern.data[i + 3] === 0) continue
      data.set(pattern.data.subarray(i, i + 4), i)
    }
  }
  return { width: tile.width, height: tile.height, data }
}

/** 2-4: round each cut boundary so the durations sum to the exact requested loop. */
export function tileMotionDurations(cuts: TileMotion['cuts'], loopMs: number): number[] {
  return Array.from({ length: cuts }, (_, i) =>
    Math.round((i + 1) * loopMs / cuts) - Math.round(i * loopMs / cuts))
}
