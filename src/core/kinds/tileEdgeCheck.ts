/**
 * W83 E2: the 16조각 검사 of a result, after 02's fit put it back outside the 허용 띠 (python `--edge-check`). Per piece:
 * what was put back (알림, off the face too), and what is left (막힘): 빈 픽셀 where the shape is drawn, 팔레트 밖 색,
 * and seam pixels that break against a neighbour it can touch (128쌍). Every place of a piece on the island
 * counts, since 02 checks the whole island.
 */
import { tilesetTileSize, type TilesetSettings } from '../../shared/tileKinds'
import { blankImage, type Rgba } from '../png'
import { tileFacePixel, tilesetIslandPieces, tilesetNeighbourOffset } from './tileReferences'

export interface EdgeCheckInput {
  tileset: TilesetSettings
  /** The app's island by the 경계 모양 and its band. */
  shape: Rgba
  band: Uint8Array
  /** The result as 02 fitted it, and the pixels it put back (null: none). */
  placed: Rgba
  restored: Uint8Array | null
  /** Enclosed gaps over empty space, including outside the band, as 02 detects them. */
  holes?: Uint8Array | null
  specks?: Uint8Array | null
  /** Colours that may be used: the shape's own, the palette and the two materials'. */
  allowed: ReadonlySet<string>
  /** How many test-map cells use each piece; null without a map. */
  uses: number[] | null
}

export interface EdgePieceCount {
  piece: number
  uses: number | null
  empty: number
  closed: number
  offPalette: number
  seams: number
  restored: number
  changed: number
  band: number
  picture: Rgba
  /** The same piece of the island the request sent (장식 색 줄임과 접점 맞춤 뒤): what the result is compared with. */
  sent: Rgba
  errors: { x: number; y: number }[]
  putBack: { x: number; y: number }[]
  specks: { x: number; y: number }[]
}

export interface EdgeCheckCounts {
  pieces: EdgePieceCount[]
  pairs: number
  seamPixels: number
  /** Island pixels to restore or reopen from the shape, by piece number. */
  fill: Map<number, number[]>
}

const hex = (data: Uint8Array, i: number): string => `#${[0, 1, 2].map((c) => data[i * 4 + c].toString(16).padStart(2, '0')).join('')}`
const corners = (mask: number): number[] => [mask & 1, mask & 2, mask & 4, mask & 8].map((v) => (v ? 1 : 0))

export function edgeCheckCounts(input: EdgeCheckInput): EdgeCheckCounts {
  const { tileset, shape, band, placed, restored, holes, allowed, uses } = input
  const bandHoles = tileset.lower.source === 'empty' ? holes : null
  const { width: w, height: h } = tilesetTileSize(tileset)
  const width = shape.width
  const places = tilesetIslandPieces(tileset)
  const differs = (i: number): boolean => [0, 1, 2, 3].some((c) => placed.data[i * 4 + c] !== shape.data[i * 4 + c])
  const pieces: EdgePieceCount[] = []
  const fill = new Map<number, number[]>()
  const firsts = new Map<number, { x: number; y: number }>()
  for (let piece = 0; piece < 16; piece++) {
    const at = places.filter(({ mask }) => mask === piece)
    const first = at[0]
    const errors = new Set<number>(), putBack = new Set<number>(), specks = new Set<number>()
    const count = { empty: 0, closed: 0, offPalette: 0, restored: 0, changed: 0, band: 0 }
    const toFill: number[] = []
    for (const { x: tx, y: ty } of at) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (ty + y) * width + tx + x
      const local = y * w + x
      // 02 puts back what was drawn off the face too (쿼터뷰 마름모 밖): that is 알림 as well.
      if (restored?.[i]) { count.restored++; putBack.add(local) }
      if (!tileFacePixel(tileset, x, y)) continue
      if (input.specks?.[i]) specks.add(local)
      if (band[i]) { count.band++; if (differs(i)) count.changed++ }
      // The fitted mask can include a gap outside the band. Locked material must also stay opaque.
      const empty = Boolean(bandHoles?.[i]) ||
        ((!bandHoles || !band[i]) && placed.data[i * 4 + 3] < 255 && shape.data[i * 4 + 3] === 255)
      const off = placed.data[i * 4 + 3] === 255 && !allowed.has(hex(placed.data, i))
      if (empty) count.empty++
      if (bandHoles?.[i] && shape.data[i * 4 + 3] === 0) count.closed++
      if (off) count.offPalette++
      if (empty || off) { errors.add(local); toFill.push(i) }
    }
    if (first) firsts.set(piece, first)
    const picture = blankImage(w, h)
    const sent = blankImage(w, h)
    // A quarter piece is its diamond (as 05 cuts it), not the neighbours' corners in its rectangle.
    if (first) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!tileFacePixel(tileset, x, y)) continue
      const i = (first.y + y) * width + first.x + x
      picture.data.set(placed.data.subarray(i * 4, i * 4 + 4), (y * w + x) * 4)
      sent.data.set(shape.data.subarray(i * 4, i * 4 + 4), (y * w + x) * 4)
    }
    fill.set(piece, toFill)
    const points = (pixels: Set<number>) => [...pixels].map((i) => ({ x: i % w, y: Math.floor(i / w) }))
    pieces.push({ piece, uses: uses ? uses[piece] ?? 0 : null, ...count, seams: 0, picture, sent,
      errors: points(errors), putBack: points(putBack), specks: points(specks) })
  }
  // 맞닿는 128쌍: p and the piece q right of it (dx 1) or below it (dy 1) where their shared corners agree. Each pair of
  // touching face pixels, p's against q's, is compared by value: the two keep the shape's alpha relation, a mark the
  // result added on one side goes on across in the same colour, and nothing changes on one side only. Two left as
  // the app drew them still have to match (05 compares the final values): an unchanged pair that differed already is
  // 어긋남 too (W83 E2fix2). Two clear pixels match whatever their colour.
  let pairs = 0, seamPixels = 0
  const same = (a: number, b: number, data: Uint8Array): boolean =>
    (data[a * 4 + 3] === 0 && data[b * 4 + 3] === 0) || [0, 1, 2, 3].every((c) => data[a * 4 + c] === data[b * 4 + c])
  const opaque = (i: number, data: Uint8Array): boolean => data[i * 4 + 3] === 255
  for (const [dx, dy] of [[1, 0], [0, 1]] as const) {
    const touching = touchingPixels(tileset, w, h, tilesetNeighbourOffset(tileset, dx, dy))
    for (let p = 0; p < 16; p++) for (let q = 0; q < 16; q++) {
      const [, ptr, pbr, pbl] = corners(p), [qtl, qtr, , qbl] = corners(q)
      if (dx ? ptr !== qtl || pbr !== qbl : pbl !== qtl || pbr !== qtr) continue
      const fp = firsts.get(p), fq = firsts.get(q)
      if (!fp || !fq) continue
      pairs++
      for (const [la, lb] of touching) {
        const a = (fp.y + Math.floor(la / w)) * width + fp.x + la % w
        const b = (fq.y + Math.floor(lb / w)) * width + fq.x + lb % w
        const changedA = differs(a), changedB = differs(b)
        const alphaBreaks = (opaque(a, placed.data) === opaque(b, placed.data)) !== (opaque(a, shape.data) === opaque(b, shape.data))
        const markBreaks = changedA !== changedB || !same(a, b, placed.data)
        if (!alphaBreaks && !markBreaks) continue
        seamPixels++
        for (const [piece, i, local] of [[p, a, la], [q, b, lb]] as const) {
          const count = pieces[piece]
          count.seams++
          if (!count.errors.some(({ x, y }) => y * w + x === local)) count.errors.push({ x: local % w, y: Math.floor(local / w) })
          fill.get(piece)!.push(i)
        }
      }
    }
  }
  return { pieces, pairs, seamPixels, fill }
}

/** Restore misplaced pixels and open a path from each selected transparent gap to the outside. */
export function edgeFillPixels({ shape, placed, band, holes }: Pick<EdgeCheckInput, 'shape' | 'placed' | 'band' | 'holes'>,
  pixels: readonly number[]): number[] {
  const fill = new Set<number>()
  const gaps = new Set<number>()
  for (const i of pixels) {
    if (holes?.[i] && shape.data[i * 4 + 3] === 0) {
      gaps.add(i)
    } else {
      fill.add(i)
    }
  }
  if (!gaps.size) return [...fill]

  const { width, height } = shape
  const area = width * height
  const unseen = -2
  const outside = -1
  const towardOutside = new Int32Array(area).fill(unseen)
  let open: number[] = []
  let painted: number[] = []
  const visit = (i: number, from: number): void => {
    if (towardOutside[i] !== unseen || shape.data[i * 4 + 3] !== 0) return
    if (placed.data[i * 4 + 3] === 0 || fill.has(i)) open.push(i)
    else if (band[i]) painted.push(i)
    else return
    towardOutside[i] = from
  }
  // Match the fit's cardinal connectivity. Explore by number of added pixels to remove, with open space free.
  for (let x = 0; x < width; x++) {
    visit(x, outside)
    visit(area - width + x, outside)
  }
  for (let y = 1; y < height - 1; y++) {
    visit(y * width, outside)
    visit(y * width + width - 1, outside)
  }
  while (open.length || painted.length) {
    // Finish the free region before taking another paid step at this depth, so it gets one opening.
    while (open.length) {
      const i = open.pop()!
      const x = i % width
      if (x > 0) visit(i - 1, i)
      if (x + 1 < width) visit(i + 1, i)
      if (i >= width) visit(i - width, i)
      if (i + width < area) visit(i + width, i)
    }
    open = painted
    painted = []
  }
  // Gaps in the same transparent region share the path and can span pieces.
  for (const gap of gaps) {
    for (let i = gap; i !== outside && towardOutside[i] !== unseen; ) {
      if (placed.data[i * 4 + 3] === 255) fill.add(i)
      const next = towardOutside[i]
      towardOutside[i] = unseen
      i = next
    }
  }
  return [...fill]
}

/**
 * The face pixels of a piece and of the next one at `offset` that touch side by side or one above the other, as
 * (local in the first, local in the next) pairs: the right column against the left one for flat pieces, the diamond's
 * stepped edge for 쿼터뷰.
 */
function touchingPixels(tileset: TilesetSettings, w: number, h: number, [ox, oy]: [number, number]): [number, number][] {
  const out: [number, number][] = []
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!tileFacePixel(tileset, x, y)) continue
    for (const [sx, sy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      const nx = x + sx, ny = y + sy
      if (nx >= 0 && ny >= 0 && nx < w && ny < h && tileFacePixel(tileset, nx, ny)) continue
      const bx = nx - ox, by = ny - oy
      if (bx < 0 || by < 0 || bx >= w || by >= h || !tileFacePixel(tileset, bx, by)) continue
      out.push([y * w + x, by * w + bx])
    }
  }
  return out
}
