/**
 * W83 E2: the 16조각 검사 of a result, after 02's fit put it back outside the 허용 띠 (python `--edge-check`). Per piece:
 * what was put back (알림), and what is left (막힘): 빈 픽셀, 팔레트 밖 색, and seam pixels that differ from a
 * neighbour it can touch (128쌍). Every place of a piece on the island counts, since 02 checks the whole island.
 */
import { tilesetTileSize, type TilesetSettings } from '../../shared/tileKinds'
import { blankImage, type Rgba } from '../png'
import { tileFacePixel, tilesetIslandPieces } from './tileReferences'

export interface EdgeCheckInput {
  tileset: TilesetSettings
  /** The app's island by the 경계 모양 and its band. */
  shape: Rgba
  band: Uint8Array
  /** The result as 02 fitted it, and the pixels it put back (null: none). */
  placed: Rgba
  restored: Uint8Array | null
  /** Colours that may be used: the shape's own, the palette and the two materials'. */
  allowed: ReadonlySet<string>
  /** How many test-map cells use each piece; null without a map. */
  uses: number[] | null
}

export interface EdgePieceCount {
  piece: number
  uses: number | null
  empty: number
  offPalette: number
  seams: number
  restored: number
  changed: number
  band: number
  picture: Rgba
  errors: { x: number; y: number }[]
  putBack: { x: number; y: number }[]
}

export interface EdgeCheckCounts {
  pieces: EdgePieceCount[]
  pairs: number
  seamPixels: number
  /** Island pixels to fill from the shape (빈 픽셀, 팔레트 밖 색, seam), by piece number. */
  fill: Map<number, number[]>
}

const hex = (data: Uint8Array, i: number): string => `#${[0, 1, 2].map((c) => data[i * 4 + c].toString(16).padStart(2, '0')).join('')}`
const corners = (mask: number): number[] => [mask & 1, mask & 2, mask & 4, mask & 8].map((v) => (v ? 1 : 0))

export function edgeCheckCounts(input: EdgeCheckInput): EdgeCheckCounts {
  const { tileset, shape, band, placed, restored, allowed, uses } = input
  const { width: w, height: h } = tilesetTileSize(tileset)
  const width = shape.width
  const places = tilesetIslandPieces(tileset)
  const quarter = tileset.view === 'quarter'
  const differs = (i: number): boolean => [0, 1, 2, 3].some((c) => placed.data[i * 4 + c] !== shape.data[i * 4 + c])
  const pieces: EdgePieceCount[] = []
  const fill = new Map<number, number[]>()
  const firsts = new Map<number, { x: number; y: number }>()
  for (let piece = 0; piece < 16; piece++) {
    const at = places.filter(({ mask }) => mask === piece)
    const first = at[0]
    const errors = new Set<number>(), putBack = new Set<number>()
    const count = { empty: 0, offPalette: 0, restored: 0, changed: 0, band: 0 }
    const toFill: number[] = []
    for (const { x: tx, y: ty } of at) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!tileFacePixel(tileset, x, y)) continue
      const i = (ty + y) * width + tx + x
      const local = y * w + x
      if (restored?.[i]) { count.restored++; putBack.add(local) }
      if (band[i]) { count.band++; if (differs(i)) count.changed++ }
      const empty = placed.data[i * 4 + 3] < 255
      const off = !empty && !allowed.has(hex(placed.data, i))
      if (empty) count.empty++
      if (off) count.offPalette++
      if (empty || off) { errors.add(local); toFill.push(i) }
    }
    if (first) firsts.set(piece, first)
    const picture = blankImage(w, h)
    if (first) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (first.y + y) * width + first.x + x
      picture.data.set(placed.data.subarray(i * 4, i * 4 + 4), (y * w + x) * 4)
    }
    fill.set(piece, toFill)
    pieces.push({ piece, uses: uses ? uses[piece] ?? 0 : null, ...count, seams: 0, picture,
      errors: [...errors].map((i) => ({ x: i % w, y: Math.floor(i / w) })), putBack: [...putBack].map((i) => ({ x: i % w, y: Math.floor(i / w) })) })
  }
  // 맞닿는 128쌍 (flat pieces): p's right column against q's left, p's bottom row against q's top, where the two can touch.
  // A pixel pair differs when one is drawn and the other empty, or when only one of them left the shape's picture.
  let pairs = 0, seamPixels = 0
  if (!quarter) {
    const pixel = (piece: number, x: number, y: number): number => {
      const first = firsts.get(piece)!
      return (first.y + y) * width + first.x + x
    }
    for (let p = 0; p < 16; p++) for (let q = 0; q < 16; q++) {
      const [, ptr, pbr, pbl] = corners(p), [qtl, qtr, , qbl] = corners(q)
      const rows: [number, number][][] = []
      if (ptr === qtl && pbr === qbl) rows.push(Array.from({ length: h }, (_, y) => [pixel(p, w - 1, y), pixel(q, 0, y)]))
      if (pbl === qtl && pbr === qtr) rows.push(Array.from({ length: w }, (_, x) => [pixel(p, x, h - 1), pixel(q, x, 0)]))
      for (const row of rows) {
        pairs++
        for (const [a, b] of row) {
          if ((placed.data[a * 4 + 3] === 255) === (placed.data[b * 4 + 3] === 255) && differs(a) === differs(b)) continue
          seamPixels++
          for (const [piece, i] of [[p, a], [q, b]] as const) {
            const first = firsts.get(piece)!
            const local = (Math.floor(i / width) - first.y) * w + (i % width) - first.x
            const count = pieces[piece]
            count.seams++
            if (!count.errors.some(({ x, y }) => y * w + x === local)) count.errors.push({ x: local % w, y: Math.floor(local / w) })
            fill.get(piece)!.push(i)
          }
        }
      }
    }
  }
  return { pieces, pairs, seamPixels, fill }
}
