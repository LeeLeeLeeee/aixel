/**
 * W83 E1: the 경계 모양 of a 16-piece tileset, the one place it is computed (python `tile_edge.py` is the same rules,
 * pixel for pixel; tests/unit/w83EdgeShape.test.ts compares them).
 *
 * A piece number's bits are its corners: 왼위 1 · 오위 2 · 오아 4 · 왼아 8, 1 = the upper material there. The 고정점
 * (anchor) is where the boundary crosses a piece side, in px measured from that side's upper-material corner, one value
 * for all 16 pieces. A piece's outer 1px ring is set from its side's two corners and the anchor only, so two pieces that
 * can touch (same two corners on the shared side) always have the same ring. 구불거림 · 둥글기 · 삐져나옴 · 무늬 번호 only
 * bend the inside. 테두리 follows the inside shape and uses the same two corners and anchor on the outer ring.
 *
 * Without values a piece is the straight bilinear shape every tileset had before (`legacyWeight` ≥ 0.5).
 */

import { nearestPaletteColor } from './layered/color'
import type { TilesetSettings } from './tileKinds'

export interface TileEdgeValues {
  /** 고정점, px from the upper-material corner, `edgeAnchorRange` (20–80% of the piece width). */
  anchor: number
  /** 구불거림, 둥글기, 삐져나옴: whole percent 0–100. */
  wobble: number
  round: number
  jag: number
  /** 테두리 굵기 0 · 1 · 2 px and 진하기 0–100%. */
  line: 0 | 1 | 2
  dark: number
  /** 무늬 번호 1–999: the noise seed (경계 굴곡만 바뀜). */
  seed: number
  /** Directional paint for a side-view piece bordering air. Absent keeps the original paint. */
  side?: TileEdgeSideValues
}

export interface TileEdgeSideValues {
  /** 0 turns the cap off. A null colour uses a lighter shade of the upper material. */
  cap: number
  capColor: string | null
  /** 0 turns off both the underside shadow and the hanging roots. */
  drape: number
  brightness: number
  /** The last enabled values, kept when the effect is off. */
  capBeforeOff?: number
  drapeBeforeOff?: number
}

export const EDGE_SIDE_DEFAULTS = { cap: 4, capColor: '#86bf81', drape: 35, brightness: 65 } as const satisfies TileEdgeSideValues
export const EDGE_SIDE_DEPTH = 8

export type TileEdgeKey = Exclude<keyof TileEdgeValues, 'side'>

/** The 앱 제시 모양 values for a piece width: anchor in the middle. */
export function proposedEdge(tileSize: number): TileEdgeValues {
  return { anchor: Math.round(tileSize / 2), wobble: 55, round: 80, jag: 35, line: 1, dark: 45, seed: 3 }
}

export function edgeHasSidePaint(tileset: Pick<TilesetSettings, 'view' | 'lower'>): boolean {
  return tileset.view === 'side' && tileset.lower.source === 'empty'
}

/** Defaults for a live preview or new request. Asked and accepted runs keep their recorded paint. */
export function withEdgeSideDefaults(values: TileEdgeValues, side: boolean, palette: readonly string[]): TileEdgeValues {
  if (!side || values.side) return values
  const capColor = nearestPaletteColor(EDGE_SIDE_DEFAULTS.capColor, palette)
  return { ...values, side: { ...EDGE_SIDE_DEFAULTS, capColor } }
}

export function edgeAnchorRange(tileSize: number): [number, number] {
  return [Math.max(1, Math.round(tileSize * 0.2)), Math.min(tileSize - 1, Math.round(tileSize * 0.8))]
}

export const EDGE_SEED_MAX = 999

/** How many values differ from the 앱 제시 모양 (고친 값 N). */
export function edgeChangedCount(values: TileEdgeValues, tileSize: number): number {
  const proposed = proposedEdge(tileSize)
  return (Object.keys(proposed) as TileEdgeKey[]).filter((key) => values[key] !== proposed[key]).length
}

export function edgeValuesProblem(value: unknown, tileSize: number): string | null {
  if (!value || typeof value !== 'object') return '경계 모양 값을 읽을 수 없습니다.'
  const v = value as Partial<TileEdgeValues>
  const whole = (n: unknown, min: number, max: number) => typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max
  const [low, high] = edgeAnchorRange(tileSize)
  if (!whole(v.anchor, low, high)) return `고정점은 ${low}~${high} px입니다.`
  for (const key of ['wobble', 'round', 'jag', 'dark'] as const) if (!whole(v[key], 0, 100)) return '경계 모양 값은 0~100%입니다.'
  if (!whole(v.line, 0, 2)) return '테두리 굵기는 0~2 px입니다.'
  const side = v.side
  if (side !== undefined && (!side || !whole(side.cap, 0, EDGE_SIDE_DEPTH) || !whole(side.drape, 0, 100) ||
    (side.capBeforeOff !== undefined && !whole(side.capBeforeOff, 1, EDGE_SIDE_DEPTH)) ||
    (side.drapeBeforeOff !== undefined && !whole(side.drapeBeforeOff, 1, 100)) ||
    !whole(side.brightness, 0, 100) || (side.capColor !== null && (typeof side.capColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(side.capColor))))) {
    return '위 · 아래 · 옆의 값을 확인해 주세요.'
  }
  if (!whole(v.seed, 1, EDGE_SEED_MAX)) return `무늬 번호는 1~${EDGE_SEED_MAX}입니다.`
  return null
}

/** Allowed band (허용 띠) on each side of the boundary: 3 px at 32, in proportion, 2 px at 16 px and under. */
export function edgeBandWidth(tileSize: number): number {
  return tileSize <= 16 ? 2 : Math.max(2, Math.floor(tileSize * 3 / 32 + 0.5))
}

/** Locked circle around an anchor for the piece brush: min(4 px, piece / 8). */
export function edgeLockRadius(tileSize: number): number {
  return Math.min(4, tileSize / 8)
}

// ── numbers both languages draw the same ──

/** mulberry32: the same 32-bit generator as python `tile_edge.rng`. */
export function edgeRng(seed: number): () => number {
  let a = seed | 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface EdgeGrid {
  width: number
  height: number
  /** Diamond pieces (쿼터뷰): u, v follow the diamond face, and there is no shared outer ring to lock. */
  quarter: boolean
}

function faceCoords(grid: EdgeGrid): { U: Float64Array; V: Float64Array } {
  const { width: w, height: h } = grid
  const U = new Float64Array(w * h), V = new Float64Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x
    const fx = (x + 0.5) / w, fy = (y + 0.5) / h
    U[i] = grid.quarter ? fx + fy - 0.5 : fx
    V[i] = grid.quarter ? fy - fx + 0.5 : fy
  }
  return { U, V }
}

const corners = (mask: number): [number, number, number, number] => [mask & 1 ? 1 : 0, mask & 2 ? 1 : 0, mask & 4 ? 1 : 0, mask & 8 ? 1 : 0]

/** The straight shape every tileset had before: bilinear corner weights, upper at ≥ 0.5 (python `tile_shape`). */
export function legacyShape(mask: number, grid: EdgeGrid): Uint8Array {
  const { U, V } = faceCoords(grid)
  const out = new Uint8Array(U.length)
  for (let i = 0; i < U.length; i++) {
    const u = U[i], v = V[i]
    let weight = 0
    if (mask & 1) weight += (1 - u) * (1 - v)
    if (mask & 2) weight += u * (1 - v)
    if (mask & 4) weight += u * v
    if (mask & 8) weight += (1 - u) * v
    out[i] = weight >= 0.5 ? 1 : 0
  }
  return out
}

/** One side's outer row (corner c0 → c1): upper from the upper corner to the anchor (pixel centres i + 0.5). */
function sideRule(c0: number, c1: number, anchor: number, length: number): Uint8Array {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) {
    const at = i + 0.5
    out[i] = c0 === c1 ? c0 : c0 ? (at < anchor ? 1 : 0) : (at > length - anchor ? 1 : 0)
  }
  return out
}

/** The shape's weight (0–1) before the noise: corners bilinear in coordinates that put the anchor at 0.5, sharpened by 둥글기. */
function baseWeight(mask: number, U: Float64Array, V: Float64Array, values: TileEdgeValues, width: number): Float64Array {
  const [tl, tr, br, bl] = corners(mask)
  const a = values.anchor / width
  const g = (t: number, c0: number, c1: number): number => {
    const x = c0 === c1 ? 0.5 : c0 ? a : 1 - a
    return t < x ? 0.5 * t / x : 0.5 + 0.5 * (t - x) / (1 - x)
  }
  const k = (1 - values.round / 100) * 14 + 1e-3
  const sh = (t: number): number => 0.5 + 0.5 * Math.tanh((t - 0.5) * k) / Math.tanh(0.5 * k)
  const out = new Float64Array(U.length)
  for (let i = 0; i < U.length; i++) {
    const Ui = U[i], Vi = V[i]
    const u = (1 - Vi) * g(Ui, tl, tr) + Vi * g(Ui, bl, br)
    const v = (1 - Ui) * g(Vi, tl, bl) + Ui * g(Vi, tr, br)
    const us = sh(u), vs = sh(v)
    out[i] = tl * (1 - us) * (1 - vs) + tr * us * (1 - vs) + br * us * vs + bl * (1 - us) * vs
  }
  return out
}

/** Where the bends may go: 0 on the piece sides (and its outer ring), 1 in the middle. */
function envelope(grid: EdgeGrid, U: Float64Array, V: Float64Array): Float64Array {
  const { width: w, height: h } = grid
  const out = new Float64Array(U.length)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x
    const u = U[i], v = V[i]
    const inner = grid.quarter ? u > 0 && u < 1 && v > 0 && v < 1 : x > 0 && y > 0 && x < w - 1 && y < h - 1
    out[i] = inner ? Math.min(1, Math.max(0, 16 * u * (1 - u) * v * (1 - v) * 1.6)) : 0
  }
  return out
}

/** 구불거림 (three slow waves) and 삐져나옴 (2 × 2 px blocks, half of them pulled one pixel), from 무늬 번호 and the piece. */
function noise(mask: number, grid: EdgeGrid, U: Float64Array, V: Float64Array, seed: number): { wave: Float64Array; jag: Float64Array } {
  const { width: w, height: h } = grid
  const next = edgeRng(seed * 100 + mask)
  const uniform = (low: number, high: number): number => low + (high - low) * next()
  const waves = Array.from({ length: 3 }, () => {
    const fx = uniform(0.5, 1.8) * (next() < 0.5 ? -1 : 1)
    const fy = uniform(0.5, 1.8) * (next() < 0.5 ? -1 : 1)
    return { fx, fy, amp: uniform(0.6, 1), phase: uniform(0, 6.3) }
  })
  const wave = new Float64Array(U.length)
  for (let i = 0; i < U.length; i++) {
    let n = 0
    for (const { fx, fy, amp, phase } of waves) n += amp * Math.sin(2 * Math.PI * (fx * U[i] + fy * V[i]) + phase)
    wave[i] = n / 2
  }
  const bw = Math.ceil(w / 2), bh = Math.ceil(h / 2)
  const blocks = new Float64Array(bw * bh)
  for (let i = 0; i < blocks.length; i++) blocks[i] = uniform(-1, 1)
  const block = (x: number, y: number): number => blocks[(y >> 1) * bw + (x >> 1)]
  const jag = new Float64Array(U.length)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) jag[y * w + x] = next() < 0.5 ? block(x, y) : block((x - 1 + w) % w, y)
  return { wave, jag }
}

/**
 * Pixels the piece brush cannot change: the outer ring and a circle around each anchor (flat pieces), the whole piece
 * for 0 and 15 (no boundary). Diamond pieces lock nothing but 0 and 15 (안쪽 모양만).
 */
export function edgeLocked(mask: number, grid: EdgeGrid, anchor: number): Uint8Array {
  const { width: w, height: h } = grid
  const out = new Uint8Array(w * h)
  if (mask === 0 || mask === 15) return out.fill(1)
  if (grid.quarter) return out
  const [tl, tr, br, bl] = corners(mask)
  const r = edgeLockRadius(w)
  const points: [number, number][] = []
  for (const [c0, c1, axis, fixed] of [[tl, tr, 'x', 0], [bl, br, 'x', h - 1], [tl, bl, 'y', 0], [tr, br, 'y', w - 1]] as const) {
    if (c0 === c1) continue
    const length = axis === 'x' ? w : h
    const at = c0 ? anchor - 0.5 : length - anchor - 0.5
    points.push(axis === 'x' ? [at, fixed] : [fixed, at])
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const ring = x === 0 || y === 0 || x === w - 1 || y === h - 1
    out[y * w + x] = ring || points.some(([px, py]) => (x - px) ** 2 + (y - py) ** 2 <= r * r) ? 1 : 0
  }
  return out
}

/** The anchors of a flat piece in pixel-centre coordinates (고정점 보기 dots). */
export function edgeAnchorPoints(mask: number, tileSize: number, anchor: number): { x: number; y: number }[] {
  const [tl, tr, br, bl] = corners(mask)
  const T = tileSize
  const out: { x: number; y: number }[] = []
  for (const [c0, c1, axis, fixed] of [[tl, tr, 'x', 0], [bl, br, 'x', T], [tl, bl, 'y', 0], [tr, br, 'y', T]] as const) {
    if (c0 === c1) continue
    const at = c0 ? anchor : T - anchor
    out.push(axis === 'x' ? { x: at, y: fixed } : { x: fixed, y: at })
  }
  return out
}

/**
 * Where piece `mask`'s upper material belongs, 1 = upper, row-major `grid.width` × `grid.height`. `values` null: the
 * straight shape (`legacyShape`). `brush`: the piece's 붓 고침, one character a pixel ('.' computed, '1' upper, '0'
 * lower); locked pixels keep the computed value.
 */
export function edgeShape(mask: number, grid: EdgeGrid, values: TileEdgeValues | null, brush?: string | null): Uint8Array {
  if (!values) return legacyShape(mask, grid)
  const { width: w, height: h } = grid
  const out = new Uint8Array(w * h)
  if (mask === 0 || mask === 15) return out.fill(mask === 15 ? 1 : 0)
  const { U, V } = faceCoords(grid)
  const weight = baseWeight(mask, U, V, values, w)
  const env = envelope(grid, U, V)
  const { wave, jag } = noise(mask, grid, U, V, values.seed)
  const wobble = values.wobble / 100, jagged = values.jag / 100
  for (let i = 0; i < out.length; i++) {
    const near = Math.exp(-(((weight[i] - 0.5) / 0.15) ** 2))
    out[i] = weight[i] + wobble * 0.3 * env[i] * wave[i] + jagged * 0.2 * env[i] * (jag[i] * near) > 0.5 ? 1 : 0
  }
  if (brush && brush.length === out.length) {
    const locked = edgeLocked(mask, grid, values.anchor)
    for (let i = 0; i < out.length; i++) {
      const c = brush.charCodeAt(i)
      if (!locked[i] && (c === 48 || c === 49)) out[i] = c - 48
    }
  }
  if (grid.quarter) return out
  // The outer ring last: nothing above may move it.
  const [tl, tr, br, bl] = corners(mask)
  const top = sideRule(tl, tr, values.anchor, w), bottom = sideRule(bl, br, values.anchor, w)
  const left = sideRule(tl, bl, values.anchor, h), right = sideRule(tr, br, values.anchor, h)
  for (let x = 0; x < w; x++) { out[x] = top[x]; out[(h - 1) * w + x] = bottom[x] }
  for (let y = 0; y < h; y++) { out[y * w] = left[y]; out[y * w + w - 1] = right[y] }
  return out
}

/** Raw band of a shape: `k` px each side of the boundary (4-neighbour growth, past the piece the same value). */
export function edgeBand(shape: Uint8Array, width: number, height: number, k: number): Uint8Array {
  const grow = (from: Uint8Array, value: number): Uint8Array => {
    let now = Uint8Array.from(from, (v) => (v === value ? 1 : 0))
    for (let step = 0; step < k; step++) {
      const next = now.slice()
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        if (now[y * width + x]) continue
        if ((x > 0 && now[y * width + x - 1]) || (x < width - 1 && now[y * width + x + 1]) ||
          (y > 0 && now[(y - 1) * width + x]) || (y < height - 1 && now[(y + 1) * width + x])) next[y * width + x] = 1
      }
      now = next
    }
    return now
  }
  const up = grow(shape, 1), down = grow(shape, 0)
  return Uint8Array.from(shape, (v, i) => (v ? down[i] : up[i]))
}

/** The final 허용 띠 excludes the piece's shared outer rows and columns. */
export function edgeAllowedBand(shape: Uint8Array, width: number, height: number, k: number): Uint8Array {
  const band = edgeBand(shape, width, height, k)
  band.fill(0, 0, width)
  band.fill(0, (height - 1) * width)
  for (let y = 1; y < height - 1; y++) {
    band[y * width] = 0
    band[y * width + width - 1] = 0
  }
  return band
}

// ── painting the pieces from two materials ──

/** One side's picture (a material's first tile) or, for a side described in words, its colour. */
export type EdgePaint = { width: number; height: number; data: Uint8ClampedArray | Uint8Array } | { color: [number, number, number] }

export const AIR_EDGE_PAINT: EdgePaint = { width: 1, height: 1, data: new Uint8Array(4) }

export const EDGE_DARK: readonly [number, number, number] = [0x64, 0x31, 0x49]

function paintAt(paint: EdgePaint, grid: EdgeGrid, x: number, y: number): [number, number, number, number] {
  if ('color' in paint) return [...paint.color, 255]
  const { width: mw, height: mh, data } = paint
  let mx = x % mw, my = y % mh
  if (grid.quarter) {
    // python `project_material`: the material spread over the diamond face.
    const u = (x + 0.5) / grid.width + (y + 0.5) / grid.height - 0.5, v = (y + 0.5) / grid.height - (x + 0.5) / grid.width + 0.5
    mx = Math.min(mw - 1, Math.max(0, Math.floor(u * (mw - 1) + 0.5)))
    my = Math.min(mh - 1, Math.max(0, Math.floor(v * (mh - 1) + 0.5)))
  }
  const i = (my * mw + mx) * 4
  return [data[i], data[i + 1], data[i + 2], data[i + 3]]
}

/** Upper pixels with a lower 4-neighbour (past the piece the same value). */
function rim(shape: Uint8Array, w: number, h: number): Uint8Array {
  return Uint8Array.from(shape, (v, i) => {
    if (!v) return 0
    const x = i % w, y = (i - x) / w
    const at = (nx: number, ny: number) => shape[Math.min(h - 1, Math.max(0, ny)) * w + Math.min(w - 1, Math.max(0, nx))]
    return at(x - 1, y) && at(x + 1, y) && at(x, y - 1) && at(x, y + 1) ? 0 : 1
  })
}

/**
 * The 테두리 on a flat piece's outer ring, from each side's two corners and the anchor only (like the ring itself): on a
 * side whose corners differ, the `line` upper pixels next to where the boundary crosses it. Two pieces that meet see the
 * same side, so they darken the same pixels. Corner pixels are never darkened (they belong to two sides).
 */
export function edgeRingRim(mask: number, size: number, anchor: number, line: number): Uint8Array {
  const T = size
  const out = new Uint8Array(T * T)
  if (!line || mask === 0 || mask === 15) return out
  const [tl, tr, br, bl] = corners(mask)
  const at = (side: 'top' | 'bottom' | 'left' | 'right', i: number): number =>
    side === 'top' ? i : side === 'bottom' ? (T - 1) * T + i : side === 'left' ? i * T : i * T + T - 1
  for (const [c0, c1, side] of [[tl, tr, 'top'], [bl, br, 'bottom'], [tl, bl, 'left'], [tr, br, 'right']] as const) {
    if (c0 === c1) continue
    for (let i = 1; i < T - 1; i++) {
      const centre = i + 0.5
      const near = c0 ? centre < anchor && centre > anchor - line : centre > T - anchor && centre < T - anchor + line
      if (near) out[at(side, i)] = 1
    }
  }
  return out
}

/**
 * A piece painted from its shape: the lower material, the upper where the shape says, and the 테두리 (`line` px of
 * the upper side's rim) mixed toward `EDGE_DARK` by 진하기. RGBA, row-major. Inside, the rim follows the shape; on a
 * flat piece's outer ring it follows `edgeRingRim` (needs `ring`: the piece number and anchor), so neighbours match.
 */
export function edgePiecePixels(shape: Uint8Array, grid: EdgeGrid, upper: EdgePaint, lower: EdgePaint, line: number, dark: number,
  ring?: { mask: number; anchor: number }): Uint8ClampedArray {
  const { width: w, height: h } = grid
  const out = new Uint8ClampedArray(w * h * 4)
  // Match python tileset_geometry.tile_mask at pixel centres.
  const onFace = (x: number, y: number): boolean =>
    !grid.quarter || Math.abs(2 * x + 1 - w) * h + Math.abs(2 * y + 1 - h) * w <= w * h
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (onFace(x, y)) out.set(paintAt(shape[y * w + x] ? upper : lower, grid, x, y), (y * w + x) * 4)
  }
  if (!line) return out
  let marks = rim(shape, w, h)
  if (line > 1) {
    const inner = rim(Uint8Array.from(shape, (v, i) => (v && !marks[i] ? 1 : 0)), w, h)
    marks = Uint8Array.from(marks, (v, i) => v | inner[i])
  }
  const k = dark / 100
  const ringRim = !grid.quarter && ring ? edgeRingRim(ring.mask, w, ring.anchor, line) : null
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x
    const onRing = !grid.quarter && (x === 0 || y === 0 || x === w - 1 || y === h - 1)
    if (!onFace(x, y) || (onRing ? !(ringRim?.[i] && shape[i]) : !marks[i])) continue
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.floor(out[i * 4 + c] * (1 - k) + EDGE_DARK[c] * k)
  }
  return out
}

/**
 * Paint the up, down and side faces over a side-view piece's existing RGBA. Blend by the gradient of
 * the final shape (including brush edits), measured at the nearest exposed solid pixel.
 */
export function edgeSidePixels(pixels: Uint8ClampedArray, shape: Uint8Array, grid: EdgeGrid,
  side: TileEdgeSideValues | undefined): Uint8ClampedArray {
  if (!side || grid.quarter) return pixels
  const { width: w, height: h } = grid
  const out = pixels.slice()
  const hex = side.capColor === null ? null : parseInt(side.capColor.slice(1), 16)
  const cap = hex === null ? null : [hex >> 16, (hex >> 8) & 255, hex & 255]
  const shadeDepth = Math.ceil(side.drape / 25)
  const rootDepth = Math.min(shadeDepth, edgeBandWidth(w))
  const far = EDGE_SIDE_DEPTH + 3
  const at = (x: number, y: number) => shape[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))]
  const distance = (x: number, y: number, dx: number, dy: number): number => {
    for (let d = 1; d <= EDGE_SIDE_DEPTH; d++) {
      x += dx
      y += dy
      if (x < 0 || x >= w || y < 0 || y >= h) break
      if (!shape[y * w + x]) return d
    }
    return far
  }
  for (let y = 1; y < h - 1; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x
    const inner = x > 0 && x < w - 1
    if (!shape[i]) {
      // Roots stay inside the ring and can only grow down from a covered pixel.
      const root = (x * 37 + 11) % 100
      if (!inner || root >= side.drape) continue
      for (let d = 1; d <= Math.min(y - 1, rootDepth); d++) {
        if (!shape[i - d * w]) continue
        if (d <= 1 + root % 3) out.set([...EDGE_DARK, 255], i * 4)
        break
      }
      continue
    }
    const up = distance(x, y, 0, -1), down = distance(x, y, 0, 1)
    const left = inner ? distance(x, y, -1, 0) : far
    const right = inner ? distance(x, y, 1, 0) : far
    const across = Math.min(left, right)
    const near = Math.min(up, down, across)
    if (near === far) continue
    const step = near - 1
    const bx = up === near || down === near ? x : x + (left === near ? -step : step)
    const by = up === near ? y - step : down === near ? y + step : y
    let u = 0, d = 0, a = 0
    if (inner) {
      // Finite differences across a 5px window smooth out stair steps. Corner samples have half weight.
      for (let offset = -2; offset <= 2; offset++) {
        const weight = Math.abs(offset) === 2 ? 1 : 2
        const vertical = at(bx + offset, by + 2) - at(bx + offset, by - 2)
        u += weight * Math.max(0, vertical)
        d += weight * Math.max(0, -vertical)
        a += weight * Math.abs(at(bx + 2, by + offset) - at(bx - 2, by + offset))
      }
    }
    // On shared columns use only that column. Isolated thin features can also have a zero gradient.
    if (u + d + a === 0) {
      u = Number(up === near)
      d = Number(down === near)
      a = Number(across === near)
    }
    const top = up <= side.cap ? 100 * u : 0
    const bottom = down <= shadeDepth ? side.drape * d : 0
    const flank = across <= 2 ? (100 - side.brightness) * a : 0
    const denominator = 100 * (u + d + a)
    for (let c = 0; c < 3; c++) {
      const base = pixels[i * 4 + c]
      const cover = cap?.[c] ?? base + Math.floor((255 - base) / 4)
      out[i * 4 + c] = Math.floor((base * (denominator - top - bottom - flank) + cover * top + EDGE_DARK[c] * bottom) / denominator)
    }
  }
  return out
}

// ── the saved file ──

export const EDGE_SHAPE_SCHEMA = 1

/** The file in the tileset's folder. */
export const EDGE_SHAPE_FILE = 'edgeshape.json'

/** `edgeshape.json` in the tileset's folder: the values and each piece's 붓 고침 (piece number → one character a pixel). */
export interface TileEdgeFile {
  schemaVersion: 1
  revision: number
  values: TileEdgeValues
  brush: Record<string, string>
}

export function edgeFileProblem(value: unknown, grid: Pick<EdgeGrid, 'width' | 'height'>): string | null {
  if (!value || typeof value !== 'object') return '경계 모양 파일을 읽을 수 없습니다.'
  const file = value as Partial<TileEdgeFile>
  if (file.schemaVersion !== EDGE_SHAPE_SCHEMA || !Number.isSafeInteger(file.revision) || (file.revision ?? -1) < 0) return '경계 모양 파일의 판이 맞지 않습니다.'
  const values = edgeValuesProblem(file.values, grid.width)
  if (values) return values
  if (!file.brush || typeof file.brush !== 'object' || Array.isArray(file.brush)) return '붓 고침을 읽을 수 없습니다.'
  for (const [piece, pixels] of Object.entries(file.brush)) {
    const n = Number(piece)
    if (!Number.isInteger(n) || n < 1 || n > 14 || String(n) !== piece) return '붓 고침의 조각을 읽을 수 없습니다.'
    if (typeof pixels !== 'string' || pixels.length !== grid.width * grid.height || /[^.01]/.test(pixels)) return '붓 고침이 조각 크기와 맞지 않습니다.'
  }
  return null
}

/** Brush pixels a piece holds (붓 N픽셀). */
export function brushCount(pixels: string | undefined): number {
  let n = 0
  if (pixels) for (let i = 0; i < pixels.length; i++) if (pixels.charCodeAt(i) !== 46) n++
  return n
}

/**
 * Every pair of pieces that can touch (p's right side = q's left side, p's bottom = q's top: 64 + 64), and the pixels of
 * the shared rows that differ: `shapes` by material, `pictures` (RGBA) by alpha and by decoration (a picture pixel that
 * differs from `bases`, the same piece painted with no 테두리).
 */
export function edgeSeams(shapes: Uint8Array[], size: number, pictures?: Uint8ClampedArray[], bases?: Uint8ClampedArray[]): { pairs: number; material: number; alpha: number; deco: number } {
  const T = size
  const out = { pairs: 0, material: 0, alpha: 0, deco: 0 }
  const deco = pictures && bases ? pictures.map((pic, m) => Uint8Array.from({ length: T * T }, (_, i) =>
    [0, 1, 2, 3].some((c) => pic[i * 4 + c] !== bases[m][i * 4 + c]) ? 1 : 0)) : null
  for (let p = 0; p < 16; p++) for (let q = 0; q < 16; q++) {
    const [, ptr, pbr, pbl] = corners(p), [qtl, qtr, , qbl] = corners(q)
    const pairs: [number, number][][] = []
    if (ptr === qtl && pbr === qbl) pairs.push(Array.from({ length: T }, (_, y) => [y * T + T - 1, y * T]))
    if (pbl === qtl && pbr === qtr) pairs.push(Array.from({ length: T }, (_, x) => [(T - 1) * T + x, x]))
    for (const pixels of pairs) {
      out.pairs++
      for (const [a, b] of pixels) {
        if (shapes[p][a] !== shapes[q][b]) out.material++
        if (pictures && pictures[p][a * 4 + 3] !== pictures[q][b * 4 + 3]) out.alpha++
        if (deco && deco[p][a] !== deco[q][b]) out.deco++
      }
    }
  }
  return out
}
