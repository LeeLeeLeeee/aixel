/**
 * M6b-tools: the 01 reference pictures of 타일셋 and 벽 세트 (m6b-kinds.md 2-2절), ported from game-workbench
 * `shared/maker/tileset.ts` `tilesetReference` (drawn by `stickFigurePng`) and `main/maker/wallReference.ts`. Same
 * pixels and magnification as game-workbench writes `tileset-ref.png`, `wall-ref.png` and `wall-ref-room.png`.
 */

import rules from '../../../resources/rules/tilesetRules.json'
import { TOP_WALL_ORIGINALS, topWallFace, topWallHasFront, wallPieceHeight, tilesetCanvas, tilesetIslandCanvas, tilesetTileSize, wallSlots, type FrontWallSettings, type TilesetSettings, type WallSettings } from '../../shared/tileKinds'
import { blankImage, encodePng, type Rgba } from '../png'
import type { TileEdgeRun } from '../../shared/tileEdgeAsk'
import { edgeAllowedBand, edgePiecePixels, edgeShape, edgeSidePixels } from '../../shared/tileEdgeShape'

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

export function magnify(image: Rgba, scale: number): Rgba {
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

/** A tile pixel's place on the tile's own face (python `tile_shape` u, v). */
function tileUv(tileset: TilesetSettings, x: number, y: number): { u: number; v: number } {
  const { width: w, height: h } = tilesetTileSize(tileset)
  return tileset.view === 'quarter'
    ? { u: (x + 0.5) / w + (y + 0.5) / h - 0.5, v: (y + 0.5) / h - (x + 0.5) / w + 0.5 }
    : { u: (x + 0.5) / w, v: (y + 0.5) / h }
}

/** Whether a tile pixel is the upper material by the reference shape (python `tile_shape` `expected`). */
function upperAt(tileset: TilesetSettings, mask: number | null, x: number, y: number): boolean {
  const { u, v } = tileUv(tileset, x, y)
  const m = mask ?? 0
  if (tileset.layout === 16) {
    return ((m & 1 ? (1 - u) * (1 - v) : 0) + (m & 2 ? u * (1 - v) : 0) + (m & 4 ? u * v : 0) + (m & 8 ? (1 - u) * v : 0)) >= 0.5
  }
  const dx = u < 0.25 ? -1 : u > 0.75 ? 1 : 0
  const dy = v < 0.25 ? -1 : v > 0.75 ? 1 : 0
  return mask !== null && ((dx === 0 && dy === 0) || rules.neighbors.some((bit) => bit.dx === dx && bit.dy === dy && (m & bit.bit) !== 0))
}

const diamondPixel = (x: number, y: number, w: number, h: number): boolean =>
  Math.abs(2 * x + 1 - w) * h + Math.abs(2 * y + 1 - h) * w <= w * h

type TilePlacement = { x: number; y: number; mask: number | null }
export const seamDirections = [[1, 0], [0, 1], [1, 1], [-1, 1]] as const
const diamondEdges = new Map<string, Set<number>>()

/** Contacts of the rasterized diamond, at all four rounding phases of the grid. */
export function contactsAt(tileset: TilesetSettings, dx: number, dy: number): [number, number][] {
  const { width: w, height: h } = tilesetTileSize(tileset)
  if (tileset.view !== 'quarter') {
    if (dx && dy) return []
    return dx ? Array.from({ length: h }, (_, y) => [y * w + w - 1, y * w])
      : Array.from({ length: w }, (_, x) => [(h - 1) * w + x, x])
  }
  const pairs = new Map<number, [number, number]>()
  const touches = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]
  if (dx && dy) touches.push([1, 1], [-1, 1], [1, -1], [-1, -1])
  for (let gy = 1; gy <= 2; gy++) for (let gx = 1; gx <= 2; gx++) {
    const [ax, ay] = tilePosition(tileset, gx, gy)
    const [bx, by] = tilePosition(tileset, gx + dx, gy + dy)
    const phase: [number, number, number][] = []
    const nearestA = new Uint8Array(w * h).fill(3)
    const nearestB = new Uint8Array(w * h).fill(3)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!diamondPixel(x, y, w, h)) continue
      for (const [sx, sy] of touches) {
        const qx = ax + x - bx + sx
        const qy = ay + y - by + sy
        if (qx < 0 || qx >= w || qy < 0 || qy >= h || !diamondPixel(qx, qy, w, h)) continue
        const a = y * w + x
        const b = qy * w + qx
        const distance = sx * sx + sy * sy
        phase.push([a, b, distance])
        nearestA[a] = Math.min(nearestA[a], distance)
        nearestB[b] = Math.min(nearestB[b], distance)
      }
    }
    // A pixel shared by both diamonds is already joined at this phase.
    for (const [a, b, distance] of phase) {
      if (distance === nearestA[a] && distance === nearestB[b]) pairs.set(a * w * h + b, [a, b])
    }
  }
  return [...pairs.values()]
}

const neighbourCache = new Map<string, [number, number][]>()

/** The two masks a shared face lattice can produce, including the 47-mask diagonal gating. */
export function neighbourMasks(layout: Layout, dx: number, dy: number): [number, number][] {
  const key = [layout, dx, dy].join()
  const cached = neighbourCache.get(key)
  if (cached) return cached
  const bits = layout === 16 ? rules.corners : rules.neighbors
  const coords = new Map<string, number>()
  const coord = (x: number, y: number): number => {
    const key = x + ',' + y
    if (!coords.has(key)) coords.set(key, 1 << coords.size)
    return coords.get(key)!
  }
  const originA = coord(0, 0)
  const originB = coord(dx, dy)
  const a = bits.map((b) => [coord(b.dx, b.dy), b.bit])
  const b = bits.map((b) => [coord(b.dx + dx, b.dy + dy), b.bit])
  const mask = (filled: number, origin: number, cells: number[][]): number => {
    if (layout === 47 && !(filled & origin)) return 256
    const raw = cells.reduce((result, [where, bit]) => filled & where ? result | bit : result, 0)
    return layout === 47 ? normalizeBlob(raw) : raw
  }
  const pairs = new Map<number, [number, number]>()
  for (let value = 0; value < 1 << coords.size; value++) {
    const first = mask(value, originA, a)
    const second = mask(value, originB, b)
    pairs.set(first * 257 + second, [first, second])
  }
  const result = [...pairs.values()]
  neighbourCache.set(key, result)
  return result
}

/** Resolve the source samples on shared diamond pixels before writing the island. */
function alignTileSamples(tileset: TilesetSettings, tiles: Map<number, Rgba>, placements: TilePlacement[]): void {
  const { width: w, height: h } = tilesetTileSize(tileset)
  const area = w * h
  const parents = new Map<number, number>()
  const find = (id: number): number => {
    let root = id
    while (parents.has(root) && parents.get(root) !== root) root = parents.get(root)!
    for (let node = id; node !== root;) {
      const next = parents.get(node)!
      parents.set(node, root)
      node = next
    }
    parents.set(root, root)
    return root
  }
  const link = (a: number, b: number): void => { parents.set(find(a), find(b)) }
  for (const [dx, dy] of seamDirections) {
    const contacts = contactsAt(tileset, dx, dy)
    if (!contacts.length) continue
    for (const [a, b] of neighbourMasks(tileset.layout, dx, dy)) {
      for (const [left, right] of contacts) link(a * area + left, b * area + right)
    }
  }
  // The same screen pixel can be claimed by two tiles when a half-cell lands between pixels.
  const { width, height } = tilesetCanvas(tileset)
  const owners = new Int32Array(tileset.view === 'quarter' ? width * height : 0)
  for (const { x, y, mask } of tileset.view === 'quarter' ? placements : []) for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
    if (!diamondPixel(px, py, w, h)) continue
    const key = (y + py) * width + x + px
    const id = (mask ?? 256) * area + py * w + px
    const other = owners[key]
    if (other) link(id, other - 1)
    else owners[key] = id + 1
  }
  const groups = new Map<number, number[]>()
  for (const node of parents.keys()) {
    const root = find(node)
    const group = groups.get(root)
    if (group) group.push(node)
    else groups.set(root, [node])
  }
  const sample = (node: number): Uint8Array => {
    const data = tiles.get(Math.floor(node / area))!.data
    const offset = (node % area) * 4
    return data.subarray(offset, offset + 4)
  }
  const plain = new Set(tileset.layout === 16 ? [0, 15] : [256, 255])
  for (const group of groups.values()) {
    const counts = new Map<string, { count: number; plain: number; color: Uint8Array }>()
    for (const node of group) {
      const color = Uint8Array.from(sample(node))
      const key = color.join(',')
      const vote = counts.get(key) ?? { count: 0, plain: 0, color }
      vote.count++
      if (plain.has(Math.floor(node / area))) vote.plain++
      counts.set(key, vote)
    }
    const winner = [...counts.values()].sort((a, b) => b.plain - a.plain || b.count - a.count)[0]
    for (const node of group) tiles.get(Math.floor(node / area))!.data.set(winner.color, (node % area) * 4)
  }
}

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
          const { u, v } = tileUv(tileset, x, y)
          const grid = quarter ? Math.min(u, v, 1 - u, 1 - v) <= 0.5 / h : x === 0 || y === 0
          set(image, px + x, py + y, grid ? GRID : upperAt(tileset, mask, x, y) ? UPPER : LOWER)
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

function islandPlacements(tileset: TilesetSettings): TilePlacement[] {
  const placements: TilePlacement[] = []
  const side = islandSide(tileset.layout)
  for (let gy = 0; gy < side; gy++) for (let gx = 0; gx < side; gx++) {
    const [x, y] = tilePosition(tileset, gx, gy)
    placements.push({ x, y, mask: maskAt(tileset.layout, gx, gy) })
  }
  if (tileset.layout === 47) for (let gy = 0; gy < rules.variants.patchSize; gy++) for (let gx = 0; gx < rules.variants.patchSize; gx++) {
    const [x, y] = patchPosition(tileset, gx, gy)
    placements.push({ x, y, mask: 255 })
  }
  return placements
}

/** W83 E2: where each piece sits on the island (piece number = `mask`), in drawing order. */
export function tilesetIslandPieces(tileset: TilesetSettings): { x: number; y: number; mask: number | null }[] {
  return islandPlacements(tileset)
}

/** W83 E2: where the cell right of (dx 1) or below (dy 1) the first one sits, from the first one's corner. */
export function tilesetNeighbourOffset(tileset: TilesetSettings, dx: number, dy: number): [number, number] {
  const [x0, y0] = tilePosition(tileset, 0, 0), [x1, y1] = tilePosition(tileset, dx, dy)
  return [x1 - x0, y1 - y0]
}

/** W83 E2: whether a pixel of a piece is on its face (쿼터뷰: inside the diamond). */
export function tileFacePixel(tileset: TilesetSettings, x: number, y: number): boolean {
  const { width: w, height: h } = tilesetTileSize(tileset)
  return tileset.view !== 'quarter' || diamondPixel(x, y, w, h)
}

export function tileWorkspacePlacements(settings: TilesetSettings, tiles: string[], lower?: string) {
  const masks = rules.layouts[settings.layout === 16 ? '16' : '47']
  return islandPlacements(settings).flatMap(({ x, y, mask }) => {
    const cut = mask === null ? lower ?? tiles[masks.indexOf(0)] : tiles[masks.indexOf(mask)]
    return cut ? [{ x, y, cut }] : []
  })
}

export function tileClasses(tileset: TilesetSettings, mask: number | null): Uint8Array {
  const { width: w, height: h } = tilesetTileSize(tileset)
  return Uint8Array.from({ length: w * h }, (_, i) => {
    const x = i % w
    const y = Math.floor(i / w)
    return tileset.view === 'quarter' && !diamondPixel(x, y, w, h) ? 0 : upperAt(tileset, mask, x, y) ? 1 : 2
  })
}

/** Cells changed during touch-up that disagree with the occurrence used to cut the final sheet. */
export function tilesetRepeatDiff(tileset: TilesetSettings, before: Rgba, after: Rgba): { x: number; y: number }[] {
  const { width, height } = tilesetCanvas(tileset)
  if (before.width !== width || before.height !== height || after.width !== width || after.height !== height) return []
  const { width: w, height: h } = tilesetTileSize(tileset)
  const first = new Map<number, TilePlacement>()
  const cells = new Set<number>()
  const full = rules.layouts[tileset.layout === 16 ? '16' : '47'].at(-1)
  const same = (a: Rgba, ai: number, b: Rgba, bi: number): boolean =>
    a.data.subarray(ai * 4, ai * 4 + 4).every((value, channel) => value === b.data[bi * 4 + channel])
  for (const tile of islandPlacements(tileset)) {
    if (tile.mask === null || tile.mask === 0 || tile.mask === full) continue
    const canonical = first.get(tile.mask)
    if (!canonical) {
      first.set(tile.mask, tile)
      continue
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (tileset.view === 'quarter' && !diamondPixel(x, y, w, h)) continue
      const a = (canonical.y + y) * width + canonical.x + x
      const b = (tile.y + y) * width + tile.x + x
      if (same(after, a, after, b) || (same(before, a, after, a) && same(before, b, after, b))) continue
      cells.add(a)
      cells.add(b)
    }
  }
  return [...cells].map((i) => ({ x: i % width, y: Math.floor(i / width) }))
}

/** Geometry alone determines the editable transition, even where materials share colours. */
export function tilesetBoundaryBand(tileset: TilesetSettings, cutIndex?: number): Uint8Array {
  const { width: w, height: h } = tilesetTileSize(tileset)
  const { width, height } = cutIndex === undefined ? tilesetCanvas(tileset) : { width: w, height: h }
  const masks = rules.layouts[tileset.layout === 16 ? '16' : '47']
  const placements = cutIndex === undefined ? islandPlacements(tileset)
    : [{ x: 0, y: 0, mask: masks[cutIndex] ?? null }]
  const sides = new Uint8Array(width * height)
  const open = new Uint8Array(width * height)
  const classes = new Map<number | null, Uint8Array>()
  for (const { x: tx, y: ty, mask } of placements) {
    const part = classes.get(mask) ?? tileClasses(tileset, mask)
    classes.set(mask, part)
    const mixed = part.includes(1) && part.includes(2)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const side = part[y * w + x]
      if (!side) continue
      const at = (ty + y) * width + tx + x
      sides[at] = side
      // A protected owner wins over an editable owner at an overlapping raster pixel.
      if (!mixed || tileEdge(tileset, x, y)) open[at] = 2
      else if (!open[at]) open[at] = 1
    }
  }
  const reach = tilesetBandWidth(tileset)
  const band = new Uint8Array(width * height)
  const adjacent = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  const onCanvas = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < width && y < height
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const here = sides[y * width + x]
    if (!here || !adjacent.some(([dx, dy]) => {
      if (!onCanvas(x + dx, y + dy)) return false
      const there = sides[(y + dy) * width + x + dx]
      return there !== 0 && there !== here
    })) continue
    for (let dy = 1 - reach; dy < reach; dy++) for (let dx = 1 - reach; dx < reach; dx++) {
      if (!onCanvas(x + dx, y + dy)) continue
      const at = (y + dy) * width + x + dx
      if (open[at] === 1) band[at] = 1
    }
  }
  return band
}

/** Sample the materials in tile-face coordinates and resolve contacts before the island is shown. */
export function tilesetComposed(tileset: TilesetSettings, upper: Rgba, lower: Rgba, edge?: TileEdgeRun | null, taken: readonly string[] = []): {
  image: Rgba; original: Rgba; band: Uint8Array; corrections: number[]
} {
  if (edge && tileset.layout === 16) return edgeComposed(tileset, upper, lower, edge, taken)
  const { width, height } = tilesetCanvas(tileset)
  const { width: w, height: h } = tilesetTileSize(tileset)
  const quarter = tileset.view === 'quarter'
  const image = blankImage(width, height)
  const original = blankImage(width, height)
  const placements = islandPlacements(tileset)
  const tiles = new Map<number, Rgba>()
  const keys = [...rules.layouts[tileset.layout === 16 ? '16' : '47'], ...(tileset.layout === 47 ? [256] : [])]
  const classes = new Map<number, Uint8Array>()
  for (const key of keys) {
    const tile = blankImage(w, h)
    const part = tileClasses(tileset, key === 256 ? null : key)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const side = part[y * w + x]
      if (!side) continue
      const material = side === 1 ? upper : lower
      const { u, v } = tileUv(tileset, x, y)
      const mx = quarter ? Math.round(u * (material.width - 1)) : x % material.width
      const my = quarter ? Math.round(v * (material.height - 1)) : y % material.height
      const from = (my * material.width + mx) * 4
      tile.data.set(material.data.subarray(from, from + 4), (y * w + x) * 4)
    }
    tiles.set(key, tile)
    classes.set(key, part)
  }
  const paint = (target: Rgba): void => {
    for (const { x: tx, y: ty, mask } of placements) {
      const key = mask ?? 256
      const data = tiles.get(key)!.data
      const part = classes.get(key)!
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const local = y * w + x
        if (part[local]) target.data.set(data.subarray(local * 4, local * 4 + 4), ((ty + y) * width + tx + x) * 4)
      }
    }
  }
  paint(original)
  alignTileSamples(tileset, tiles, placements)
  paint(image)
  const corrections: number[] = []
  for (let i = 0; i < width * height; i++) {
    if (image.data.subarray(i * 4, i * 4 + 4).some((c, channel) => c !== original.data[i * 4 + channel])) corrections.push(i)
  }
  return { image, original, band: tilesetBoundaryBand(tileset), corrections }
}

/**
 * W83 E2: the island of a 16-piece tileset painted by its 경계 모양: each piece from `edgeShape` with its 테두리
 * (`edgePiecePixels`), and the band = the 허용 띠 (`edge.band` px each side of the boundary) without the pixels a
 * neighbour touches (the outer ring), so 02 puts everything else back as the app drew it.
 */
/** The most colours the 위·아래·옆 장식 add to an island, so 02's palette (64 at most) has room for them. */
export const SIDE_COLOURS = 12
/** 02's palette limit (`writeTileFitInputs`). */
export const TILE_FIT_COLOURS = 64

/**
 * W83 E2fix: the 장식 blend the material into many shades (over a hundred), more than 02's palette holds. The island
 * keeps every colour the plain pieces have and takes the 장식 as `SIDE_COLOURS` shades: the most used one first, then
 * each time the one farthest from those taken; every 장식 pixel takes the nearest. The same over all 16 pieces.
 */
function sideColours(pieces: { plain: Uint8ClampedArray; pixels: Uint8ClampedArray }[], others: readonly string[]): Uint8ClampedArray[] {
  const key = (data: Uint8ClampedArray, i: number): number => (data[i * 4] << 16) | (data[i * 4 + 1] << 8) | data[i * 4 + 2]
  const plain = new Set<number>(), uses = new Map<number, number>()
  for (const { plain: base, pixels } of pieces) for (let i = 0; i < pixels.length / 4; i++) {
    if (base[i * 4 + 3] === 255) plain.add(key(base, i))
    if (pixels[i * 4 + 3] === 255) { const k = key(pixels, i); uses.set(k, (uses.get(k) ?? 0) + 1) }
  }
  const added = [...uses].filter(([k]) => !plain.has(k)).sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([k]) => k)
  // W83 E2fix2: the 장식 take only the room the profile, the materials and the plain island leave in 02's palette;
  // with none they take the plain island's nearest colours.
  const used = new Set([...plain, ...others.map((c) => parseInt(c.slice(1, 7), 16))])
  const room = Math.max(0, Math.min(SIDE_COLOURS, TILE_FIT_COLOURS - used.size))
  if (added.length <= room) return pieces.map(({ pixels }) => pixels)
  const rgb = (k: number): [number, number, number] => [k >> 16, (k >> 8) & 255, k & 255]
  const far = (a: number, b: number): number => { const [p, q] = [rgb(a), rgb(b)]; return (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2 }
  const taken = room ? [added[0]] : [...plain]
  while (room && taken.length < room) {
    let best = added[0], bestFar = -1
    for (const k of added) {
      const near = Math.min(...taken.map((t) => far(k, t)))
      if (near > bestFar) { best = k; bestFar = near }
    }
    taken.push(best)
  }
  const nearest = new Map(added.map((k) => [k, taken.reduce((a, b) => (far(k, b) < far(k, a) ? b : a))]))
  return pieces.map(({ pixels }) => {
    const out = pixels.slice()
    for (let i = 0; i < out.length / 4; i++) {
      const to = out[i * 4 + 3] === 255 ? nearest.get(key(out, i)) : undefined
      if (to !== undefined) out.set(rgb(to), i * 4)
    }
    return out
  })
}

function edgeComposed(tileset: TilesetSettings, upper: Rgba, lower: Rgba, edge: TileEdgeRun, taken: readonly string[]): {
  image: Rgba; original: Rgba; band: Uint8Array; corrections: number[]
} {
  const { width, height } = tilesetCanvas(tileset)
  const { width: w, height: h } = tilesetTileSize(tileset)
  const quarter = tileset.view === 'quarter'
  const grid = { width: w, height: h, quarter }
  const tiles = new Map<number, Rgba>()
  const parts = new Map<number, Uint8Array>()
  const bands = new Map<number, Uint8Array>()
  // E3: a side-view piece over 「빈 곳」 gets its 위·아래·옆 장식 (nothing without `side`), in a few colours (W83 E2fix).
  const decorated = sideColours(Array.from({ length: 16 }, (_, mask) => {
    const shape = edgeShape(mask, grid, edge.values, edge.brush[String(mask)])
    const plain = edgePiecePixels(shape, grid, upper, lower, edge.values.line, edge.values.dark, { mask, anchor: edge.values.anchor })
    return { plain, pixels: edgeSidePixels(plain, shape, grid, edge.values.side) }
  }), taken)
  for (let mask = 0; mask < 16; mask++) {
    const shape = edgeShape(mask, grid, edge.values, edge.brush[String(mask)])
    const pixels = decorated[mask]
    const part = Uint8Array.from(shape, (v, i) => quarter && !diamondPixel(i % w, Math.floor(i / w), w, h) ? 0 : v ? 1 : 2)
    const data = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h; i++) if (part[i]) data.set(pixels.subarray(i * 4, i * 4 + 4), i * 4)
    const reach = mask === 0 || mask === 15 ? new Uint8Array(w * h) : edgeAllowedBand(shape, w, h, edge.band)
    tiles.set(mask, { width: w, height: h, data })
    parts.set(mask, part)
    bands.set(mask, Uint8Array.from(reach, (v, i) => v && part[i] && !tileEdge(tileset, i % w, Math.floor(i / w)) ? 1 : 0))
  }
  const placements = islandPlacements(tileset)
  const image = blankImage(width, height)
  const original = blankImage(width, height)
  const open = new Uint8Array(width * height)
  const paint = (target: Rgba, marks: boolean): void => {
    for (const { x: tx, y: ty, mask } of placements) {
      const key = mask ?? 0
      const data = tiles.get(key)!.data
      const part = parts.get(key)!
      const band = bands.get(key)!
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const local = y * w + x
        if (!part[local]) continue
        const at = (ty + y) * width + tx + x
        target.data.set(data.subarray(local * 4, local * 4 + 4), at * 4)
        // A protected owner wins over an editable owner at an overlapping raster pixel.
        if (marks) open[at] = band[local] && open[at] !== 2 ? 1 : 2
      }
    }
  }
  paint(original, true)
  alignTileSamples(tileset, tiles, placements)
  paint(image, false)
  const corrections: number[] = []
  for (let i = 0; i < width * height; i++) {
    if (image.data.subarray(i * 4, i * 4 + 4).some((c, channel) => c !== original.data[i * 4 + channel])) corrections.push(i)
  }
  return { image, original, band: Uint8Array.from(open, (v) => (v === 1 ? 1 : 0)), corrections }
}

/** M54: how far the 「경계 다듬기」 band reaches on each side of the line, about a fifth of a tile (3px on 16px tiles). */
export function tilesetBandWidth(tileset: TilesetSettings): number {
  return Math.max(1, Math.round(tileset.tileSize * 3 / 16))
}

/**
 * A tile pixel that may contact a neighbour, including the quarter-view corners.
 */
export function tileEdge(tileset: TilesetSettings, x: number, y: number): boolean {
  const { width: w, height: h } = tilesetTileSize(tileset)
  if (tileset.view !== 'quarter') return x === 0 || y === 0 || x === w - 1 || y === h - 1
  const key = `${tileset.layout}:${w}`
  let edge = diamondEdges.get(key)
  if (!edge) {
    edge = new Set(seamDirections.flatMap(([dx, dy]) => contactsAt(tileset, dx, dy).flat()))
    diamondEdges.set(key, edge)
  }
  return edge.has(y * w + x)
}

/** The band as a picture: white where 「경계 다듬기」 may redraw, black elsewhere (the 칠한 곳만 다시 mask). */
export function bandMaskImage(band: Uint8Array, width: number, height: number): Rgba {
  const mask = blankImage(width, height)
  for (let i = 0; i < width * height; i++) {
    const level = band[i] ? 255 : 0
    mask.data.set([level, level, level, 255], i * 4)
  }
  return mask
}


/**
 * game-workbench `wallReferences`: `frame` is the slot frame on #FA00FA (the 02 canvas, one block per piece), `room` a
 * small room of the same blocks showing how pieces join. Magnified so the frame's longer side is about 1024px.
 */
export function wallReferencePngs(wall: Extract<WallSettings, { view: 'quarter' }>): { frame: Buffer; room: Buffer } {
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

type TopWallSettings = FrontWallSettings

export function topWallReferencePng(wall: TopWallSettings): Buffer {
  const { width, height, boxes } = wallSlots(wall)
  const image = blankImage(width, height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(image, x, y, [250, 0, 250])
  for (const [i, [left, top]] of boxes.entries()) {
    const role = TOP_WALL_ORIGINALS[i]
    const size = wall.tileSize
    const height = wallPieceHeight(wall)
    for (let y = 0; y < height; y++) for (let x = 0; x < size; x++) {
      const face = topWallFace(wall, role, y)
      if (!face) continue
      const shade = face === 2 ? 96 : 160
      set(image, left + x, top + y, [shade, shade, shade])
    }
    // Straight pieces share a rectangular outline. The arrow points toward the room floor.
    if (role === 'top' || role === 'bottom' || role === 'left') {
      const cx = Math.floor(size / 2), cy = height - Math.ceil(size / 2)
      const step = Math.max(1, Math.floor(size / 8))
      const dx = role === 'left' ? 1 : 0, dy = role === 'top' ? 1 : role === 'bottom' ? -1 : 0
      for (let i = -step; i <= step; i++) {
        set(image, left + cx + i * dx, top + cy + i * dy, [212, 212, 212])
      }
      for (const sign of [-1, 1]) for (let i = 1; i <= step; i++) {
        set(image, left + cx + (step - i) * dx + sign * i * dy,
          top + cy + (step - i) * dy + sign * i * dx, [212, 212, 212])
      }
    }
  }
  return encodePng(magnify(image, Math.max(1, Math.floor(1024 / Math.max(width, height)))))
}

export function topWallDesignGuide(wall: TopWallSettings): string {
  const labels: Readonly<Record<string, string>> = {
    top: '위쪽', bottom: '아래쪽', left: '왼쪽', right: '오른쪽', outer: '바깥', inner: '안쪽'
  }
  const pieces = TOP_WALL_ORIGINALS.map((role, i) => {
    const parts = role.split('-')
    const name = parts.map((part) => labels[part]).join(' ') + (parts.length === 1 ? ' 직선' : ' 모서리')
    const faces = topWallHasFront(role) ? '밝은 윗면과 그 아래의 앞면' : '한 칸의 윗면'
    return `${i + 1}. ${name} · ${faces}`
  })
  return [
    '위에서 본 게임의 벽 세트 시안 한 장을 그립니다.',
    `참조 틀과 같은 비율로 두 줄에 벽 조각 ${pieces.length}장을 왼쪽부터 그립니다. 한 줄에 최대 ${Math.ceil(pieces.length / 2)}장입니다.`,
    `조각 자리는 가로 ${wall.tileSize}px × 세로 ${wallPieceHeight(wall)}px입니다. 조각을 자리 아래 끝에 맞춥니다.`,
    '회색 영역만 빈 곳 없이 벽으로 채웁니다. 직선의 밝은 화살표는 방 바닥 방향을 가리키는 안내이므로 그림에는 넣지 않습니다.',
    '모서리도 직선처럼 벽 칸 전체를 채웁니다. 회색 영역 밖은 단색 #FA00FA로 칠하고, 그림자나 글자는 그리지 않습니다.',
    '오른쪽 조각은 왼쪽 조각을 뒤집어 만듭니다. 틀에 있는 조각만 그리고, 이은 방은 그리지 않습니다.',
    ...pieces
  ].join('\n')
}
