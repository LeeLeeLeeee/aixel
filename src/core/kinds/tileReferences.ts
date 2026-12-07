/**
 * M6b-tools: the 01 reference pictures of 타일셋 and 벽 세트 (m6b-kinds.md 2-2절), ported from game-workbench
 * `shared/maker/tileset.ts` `tilesetReference` (drawn by `stickFigurePng`) and `main/maker/wallReference.ts`. Same
 * pixels and magnification as game-workbench writes `tileset-ref.png`, `wall-ref.png` and `wall-ref-room.png`.
 */

import rules from '../../../resources/rules/tilesetRules.json'
import { tilesetCanvas, tilesetIslandCanvas, tilesetTileSize, wallSlots, type TilesetSettings, type WallSettings } from '../../shared/tileKinds'
import { blankImage, encodePng, type Rgba } from '../png'

type Rgb = [number, number, number]
/** game-workbench REF_COLORS: `weapon` blue = upper material, `flesh_near` grey = lower, `bone_near` = guide grid. */
const UPPER: Rgb = [0x2a, 0x6f, 0xdb]
const LOWER: Rgb = [0xc8, 0xc8, 0xc8]
const GRID: Rgb = [0x20, 0x20, 0x20]
const WHITE: Rgb = [255, 255, 255]

type Layout = TilesetSettings['layout']

function set(image: Rgba, x: number, y: number, [r, g, b]: Rgb): void {
  image.data.set([r, g, b, 255], (y * image.width + x) * 4)
}

function magnify(image: Rgba, scale: number): Rgba {
  if (scale === 1) return image
  const out = blankImage(image.width * scale, image.height * scale)
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      const from = (Math.floor(y / scale) * image.width + Math.floor(x / scale)) * 4
      out.data.set(image.data.subarray(from, from + 4), (y * out.width + x) * 4)
    }
  }
  return out
}

function normalizeBlob(mask: number): number {
  let result = mask & 255
  for (const diagonal of rules.diagonals) {
    if (diagonal.sides.some((side) => !(result & side))) result &= ~diagonal.bit
  }
  return result
}

/** game-workbench `maskAt` on the shared island (`tilesetRules.json` `island`). */
export function maskAt(layout: Layout, x: number, y: number): number | null {
  const filled = (xx: number, yy: number): boolean => rules.island[yy]?.[xx] === '1'
  if (layout === 47 && !filled(x, y)) return null
  const bits = layout === 16 ? rules.corners : rules.neighbors
  const mask = bits.reduce((value, bit) => value | (filled(x + bit.dx, y + bit.dy) ? bit.bit : 0), 0)
  return layout === 47 ? normalizeBlob(mask) : mask
}

const islandSide = (layout: Layout): number => rules.island.length - (layout === 16 ? 1 : 0)

function tilePosition(tileset: TilesetSettings, x: number, y: number): [number, number] {
  const rows = islandSide(tileset.layout)
  const { width: w, height: h } = tilesetTileSize(tileset)
  return tileset.view === 'quarter' ? [Math.round((x - y + rows - 1) * w / 2), Math.round((x + y) * h / 2)] : [x * w, y * h]
}

function patchPosition(tileset: TilesetSettings, x: number, y: number): [number, number] {
  const { width } = tilesetIslandCanvas(tileset)
  const { width: w, height: h } = tilesetTileSize(tileset)
  const size = rules.variants.patchSize
  return tileset.view === 'quarter'
    ? [width + w + Math.round((x - y + size - 1) * w / 2), Math.round((x + y) * h / 2)]
    : [width + w + x * w, y * h]
}

const diamondPixel = (x: number, y: number, w: number, h: number): boolean => Math.abs((x + 0.5) * 2 / w - 1) + Math.abs((y + 0.5) * 2 / h - 1) <= 1

/** game-workbench `tilesetScale`. */
export function tilesetScale(tileset: TilesetSettings): number {
  const { width, height } = tilesetCanvas(tileset)
  return Math.max(1, Math.min(16, Math.floor(Math.sqrt(1_572_864 / (width * height)))))
}

/**
 * The neutral island guide on white: blue upper material, grey lower, dark guide grid; 47 tiles add the upper patch
 * to the right (the 05 variants come from it). Magnified by `tilesetScale` unless `scale` is given.
 */
export function tilesetReferencePng(tileset: TilesetSettings, scale = tilesetScale(tileset)): Buffer {
  const { width, height } = tilesetCanvas(tileset)
  const { width: w, height: h } = tilesetTileSize(tileset)
  const quarter = tileset.view === 'quarter'
  const image = blankImage(width, height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(image, x, y, WHITE)
  const side = islandSide(tileset.layout)
  for (let gy = 0; gy < side; gy++) {
    for (let gx = 0; gx < side; gx++) {
      const mask = maskAt(tileset.layout, gx, gy)
      const [px, py] = tilePosition(tileset, gx, gy)
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          if (quarter && !diamondPixel(x, y, w, h)) continue
          const u = quarter ? (x + 0.5) / w + (y + 0.5) / h - 0.5 : (x + 0.5) / w
          const v = quarter ? (y + 0.5) / h - (x + 0.5) / w + 0.5 : (y + 0.5) / h
          const dx = u < 0.25 ? -1 : u > 0.75 ? 1 : 0
          const dy = v < 0.25 ? -1 : v > 0.75 ? 1 : 0
          const m = mask ?? 0
          const upper = tileset.layout === 16
            ? ((m & 1 ? (1 - u) * (1 - v) : 0) + (m & 2 ? u * (1 - v) : 0) + (m & 4 ? u * v : 0) + (m & 8 ? (1 - u) * v : 0)) >= 0.5
            : mask !== null && ((dx === 0 && dy === 0) || rules.neighbors.some((bit) => bit.dx === dx && bit.dy === dy && (m & bit.bit) !== 0))
          const grid = quarter ? Math.min(u, v, 1 - u, 1 - v) <= 0.5 / h : x === 0 || y === 0
          set(image, px + x, py + y, grid ? GRID : upper ? UPPER : LOWER)
        }
      }
    }
  }
  if (tileset.layout === 47) {
    for (let gy = 0; gy < rules.variants.patchSize; gy++) {
      for (let gx = 0; gx < rules.variants.patchSize; gx++) {
        const [px, py] = patchPosition(tileset, gx, gy)
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            if (quarter && !diamondPixel(x, y, w, h)) continue
            set(image, px + x, py + y, UPPER)
          }
        }
      }
    }
  }
  return encodePng(magnify(image, scale))
}

/**
 * game-workbench `wallReferences`: `frame` is the slot frame on #FA00FA (the 02 canvas, one block per piece), `room` a
 * small room of the same blocks showing how pieces join. Magnified so the frame's longer side is about 1024px.
 */
export function wallReferencePngs(wall: WallSettings): { frame: Buffer; room: Buffer } {
  const { tileSize: size, height, layout } = wall
  const tileRows = size / 2
  const rise = height * size
  const { width, height: rows, boxes } = wallSlots(wall)
  const frame = blankImage(width, rows)
  for (let y = 0; y < rows; y++) for (let x = 0; x < width; x++) set(frame, x, y, [250, 0, 250])
  const room = blankImage(size * 8, rise + size * 4)
  const cells: [number, number][] = layout === 6
    ? [[0, 0], [0, 1], [0, 2], [0, 3], [1, 0], [2, 0], [3, 0], [4, 2], [4, 3], [5, 3]]
    : [[0, 0], [0, 1], [0, 2], [0, 3], [1, 0], [2, 0], [3, 0], [1, 3], [2, 3], [3, 3], [3, 1], [3, 2], [5, 3], [5, 4], [2, 5], [3, 5]]
  const paint = (image: Rgba, left: number, top: number) => {
    for (let x = 0; x < size; x++) {
      // Invert wall_geometry.faces: each cap row on the way to a tip loses two pixels per side.
      const first = Math.max(0, Math.floor((tileRows - 1) / 2) - Math.floor(Math.min(x, size - 1 - x) / 2))
      const last = tileRows - first - 1
      for (let y = first; y <= last + rise; y++) {
        const shade = y <= last ? 160 : x < size / 2 ? 128 : 96
        set(image, left + x, top + y, [shade, shade, shade])
      }
    }
  }
  for (const [x, y] of boxes) paint(frame, x, y)
  cells.sort(([x, y], [a, b]) => x + y - a - b)
  for (const [x, y] of cells) paint(room, size * 3 + (x - y) * size / 2, size / 2 + Math.round((x + y) * size / 4))
  const scale = Math.max(1, Math.floor(1024 / Math.max(width, rows)))
  return { frame: encodePng(magnify(frame, scale)), room: encodePng(magnify(room, scale)) }
}
