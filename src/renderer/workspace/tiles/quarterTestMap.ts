import { edgePiecePixels, type EdgePaint } from '../../../shared/tileEdgeShape'
import { paintQuarterSides, type QuarterSides } from '../../../shared/quarterSides'
import { quarterMapPoint, testMapPiece, type TestMapCells } from '../../../shared/tileTestMap'

type MapTop = { width: number; height: number; data: Uint8ClampedArray }

const sample = [
  '111111111111',
  '111111111111',
  '111100111111',
  '111100111111',
  '111111111111',
  '111111111111',
  '111111111011',
  '111111110011'
]

export const quarterTestMap: TestMapCells = {
  cols: sample[0].length, rows: sample.length, cells: sample.join('')
}

/** Where the right front face starts, nearest the middle of the map's right front side (map pixels). */
export function quarterEdgeSpot(map: TestMapCells, tileSize: number, lowerEmpty: boolean): { x: number; y: number } | null {
  const solid = (x: number, y: number): boolean => x < map.cols && (!lowerEmpty || map.cells[y * map.cols + x] === '1')
  const middle = quarterMapPoint(map.cols, map.rows / 2, map.rows, tileSize)
  let best: { x: number; y: number } | null = null
  let least = Infinity
  for (let y = 0; y < map.rows; y++) for (let x = 0; x < map.cols; x++) {
    if (!solid(x, y) || solid(x + 1, y)) continue
    const at = quarterMapPoint(x + 1, y + 0.5, map.rows, tileSize)
    const far = Math.hypot(at.x - middle.x, at.y - middle.y)
    if (far < least) { least = far; best = at }
  }
  return best
}

/** Shift each 16-piece diamond to the corner of four game cells, as in the room renderer. */
export function quarterPiecePosition(x: number, y: number, rows: number, tileSize: number): [number, number] {
  return [(x - y + rows - 1) * tileSize / 2, (x + y - 1) * tileSize / 4]
}

/** Resample a 2:1 diamond whose origin is half a pixel below its integer draw position. */
export function shiftQuarterPiece({ width, height, data }: MapTop): Uint8ClampedArray {
  const shifted = new Uint8ClampedArray(data.length)
  for (let y = 0; y < height; y++) {
    // At pixel centers, the diamond fills [inset, width - inset). The extra edge texel
    // samples the nearest texel on the original face, including its material transparency.
    const inset = Math.abs(2 * y - height)
    const originalInset = Math.abs(2 * y + 1 - height)
    for (let x = inset; x < width - inset; x++) {
      const sx = Math.max(originalInset, Math.min(width - 1 - originalInset, x))
      const from = (y * width + sx) * 4
      shifted.set(data.subarray(from, from + 4), (y * width + x) * 4)
    }
  }
  return shifted
}

export function quarterMapPainter(tileSize: number, pieces: CanvasImageSource[]) {
  const shifted: HTMLCanvasElement[] = []
  return (ctx: CanvasRenderingContext2D, map: TestMapCells, swaps?: ReadonlyMap<string, number>): void => {
    for (let y = 0; y <= map.rows; y++) for (let x = 0; x <= map.cols; x++) {
      const number = swaps?.get(`${x},${y}`) ?? testMapPiece(map, x, y)
      const [left, top] = quarterPiecePosition(x, y, map.rows, tileSize)
      if (Number.isInteger(top)) {
        ctx.drawImage(pieces[number], left, top)
        continue
      }
      if (!shifted[number]) {
        const canvas = document.createElement('canvas')
        canvas.width = tileSize
        canvas.height = tileSize / 2
        const piece = canvas.getContext('2d')!
        piece.drawImage(pieces[number], 0, 0)
        const image = piece.getImageData(0, 0, canvas.width, canvas.height)
        image.data.set(shiftQuarterPiece(image))
        piece.putImageData(image, 0, 0)
        shifted[number] = canvas
      }
      ctx.drawImage(shifted[number], left, Math.floor(top))
    }
  }
}

export function clipQuarterMapTop(top: MapTop, map: TestMapCells, tileSize: number): void {
  // Clip the half-cell pieces at the bounds of the game grid using pixel centers.
  for (let y = 0; y < top.height; y++) {
    const vertical = (y + 0.5) * 2 / tileSize
    for (let x = 0; x < top.width; x++) {
      const horizontal = (x + 0.5) / tileSize - map.rows / 2
      const u = horizontal + vertical, v = vertical - horizontal
      if (u >= 0 && u < map.cols && v >= 0 && v < map.rows) continue
      const offset = (y * top.width + x) * 4
      top.data.fill(0, offset, offset + 4)
    }
  }
}

export function quarterMapWithSides(top: MapTop, map: TestMapCells, tileSize: number, floorThickness: number,
  lowerEmpty: boolean, style: QuarterSides, onSidePixel?: (pixel: number, fromX: number, fromY: number) => void): ReturnType<typeof paintQuarterSides> {
  const ground = { style }
  const air = { draw: false }
  const cells = Array.from({ length: map.rows }, (_, y) => Array.from({ length: map.cols }, (_, x) =>
    lowerEmpty && map.cells[y * map.cols + x] === '0' ? air : ground))
  return paintQuarterSides(top, { view: 'quarter', tileSize, floorThickness, cells, onSidePixel })
}

/** W84: one diamond piece (tileSize × half) wholly of the material, spread over the face like a pure piece. */
export function underDiamond(size: number, paint: EdgePaint): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = Math.ceil(size / 2)
  const grid = { width: size, height: canvas.height, quarter: true }
  const ctx = canvas.getContext('2d')!
  const image = ctx.createImageData(canvas.width, canvas.height)
  image.data.set(edgePiecePixels(new Uint8Array(canvas.width * canvas.height).fill(1), grid, paint, paint, 0, 0))
  ctx.putImageData(image, 0, 0)
  return canvas
}
