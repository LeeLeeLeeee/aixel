/**
 * M37 2절: what a layer shows at a time. Shared by the layer editor preview (A3), the finishing picture (A2) and the
 * bake (A5), so the three never disagree. Pictures are plain RGBA; nothing here touches a canvas or a file.
 */

import { effectLife, paintEffect } from '../effects/draw'
import type { EffectFile, EffectLayer, EffectPalettes } from '../effects/types'
import { hexRgb } from './color'
import type { EffectLasts, FramesBody, LayerBlob, LayeredDoc, LoopLayer, LoopLayerBody, ScrollBody, ValuesBody } from './types'

export interface Rgba {
  width: number
  height: number
  /** width × height × 4 bytes, not premultiplied. */
  data: Uint8ClampedArray
}

/** A picture placed on the canvas: its top-left in canvas pixels (may be negative). */
export interface Placed {
  x: number
  y: number
  image: Rgba
}

export interface SampleSources {
  /** The decoded blob, or null when it is not loaded. */
  picture(blob: LayerBlob): Rgba | null
  /** The stage's own pixel picture, for a base layer without an image. */
  base: Rgba | null
  palettes?: EffectPalettes
}

export const blankRgba = (width: number, height: number): Rgba => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })

const EPSILON = 1e-6

/** Positive remainder that treats values a hair below `m` as 0, so t = L lands on the first cut. */
function wrap(value: number, m: number): number {
  if (m <= 0) return 0
  const r = ((value % m) + m) % m
  return r > m - EPSILON ? 0 : r
}

const mod = (k: number, m: number): number => ((k % m) + m) % m

function scrollLength(body: ScrollBody): number {
  return body.direction === 'up' || body.direction === 'down' ? body.patternHeight : body.patternWidth
}

export function scaleValueLayer(value: EffectLayer, scale: number): EffectLayer {
  // Workbench rasterizes at the origin and then places the finished sprite on the pixel grid.
  return scale === 1 ? value : {
    ...value, scale: value.scale * scale, offsetX: Math.round(value.offsetX * scale), offsetY: Math.round(value.offsetY * scale)
  }
}

function valuesEffect(body: ValuesBody): EffectFile {
  return { version: 2, id: 'values', name: '값', description: '', layers: body.layers, seed: body.seed }
}

/** One loop at speed 1 (B), in ms. 0 for still layers and for empty frames layers. */
export function baseLoopMs(body: LoopLayerBody): number {
  if (body.kind === 'frames') return body.cuts.reduce((sum, cut) => sum + cut.durationMs, 0)
  if (body.kind === 'scroll') return (scrollLength(body) / body.pxPerSec) * 1000
  if (body.kind === 'values') return body.everyMs * body.variants
  return 0
}

/** One loop as played (L = B ÷ speed), in ms. */
export function loopMs(layer: LoopLayer): number {
  return baseLoopMs(layer.body) / layer.speed
}

/** The layer's own time τ at play time t (2-1). */
export function localTime(layer: LoopLayer, t: number): number {
  return wrap(t * layer.speed + layer.phaseMs, baseLoopMs(layer.body))
}

/** The cut showing at τ. */
export function frameIndexAt(body: FramesBody, tau: number): number {
  let end = 0
  for (const [i, cut] of body.cuts.entries()) {
    end += cut.durationMs
    if (tau < end) return i
  }
  return 0
}

/** How far the pattern has slid at τ, 0 to pattern length − 1 px. */
export function scrollShift(body: ScrollBody, tau: number): number {
  return mod(Math.floor((tau * body.pxPerSec) / 1000 + EPSILON), scrollLength(body))
}

/** The firings alive at τ, oldest first: age since the firing and its seed. Works for any τ, not only 0 ≤ τ < B. */
export function valueFirings(body: ValuesBody, tau: number): { age: number; seed: number }[] {
  const life = effectLife(valuesEffect(body))
  if (life <= 0) return []
  const out: { age: number; seed: number }[] = []
  const first = Math.floor((tau - life) / body.everyMs) + 1
  const last = Math.floor(tau / body.everyMs + EPSILON)
  for (let k = first; k <= last; k++) {
    const age = tau - k * body.everyMs
    if (age >= -EPSILON && age < life) out.push({ age: Math.max(0, age), seed: body.seed + mod(k, body.variants) })
  }
  return out
}

/** Source-over of one straight-alpha pixel into `out` at byte index i. */
function over(out: Uint8ClampedArray, i: number, r: number, g: number, b: number, a: number): void {
  const sa = a / 255
  if (sa <= 0) return
  const da = out[i + 3] / 255
  const ra = sa + da * (1 - sa)
  out[i] = Math.round((r * sa + out[i] * da * (1 - sa)) / ra)
  out[i + 1] = Math.round((g * sa + out[i + 1] * da * (1 - sa)) / ra)
  out[i + 2] = Math.round((b * sa + out[i + 2] * da * (1 - sa)) / ra)
  out[i + 3] = Math.round(ra * 255)
}

/** Additive blend: premultiplied colours added and clipped at 255. */
function add(out: Uint8ClampedArray, i: number, r: number, g: number, b: number, a: number): void {
  const sa = a / 255
  if (sa <= 0) return
  const da = out[i + 3] / 255
  const ra = Math.min(1, sa + da)
  const channel = (s: number, d: number) => Math.round(Math.min(255, s * sa + d * da) / ra)
  out[i] = channel(r, out[i])
  out[i + 1] = channel(g, out[i + 1])
  out[i + 2] = channel(b, out[i + 2])
  out[i + 3] = Math.round(ra * 255)
}

function drawFirings(body: ValuesBody, firings: { age: number; seed: number }[], palettes: EffectPalettes, scale = 1): Placed | null {
  const effect = valuesEffect(scale === 1 ? body : { ...body, layers: body.layers.map((value) => scaleValueLayer(value, scale)) })
  const dots: { x: number; y: number; r: number; g: number; b: number; a: number }[] = []
  for (const firing of firings) {
    paintEffect(effect, firing.age, { x: 0, y: 0 }, { seed: firing.seed, palettes, offsetAfterPaint: scale !== 1 }, (x, y, width, height, color, alpha) => {
      const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255)
      if (a === 0 || !/^#[0-9a-f]{6}$/i.test(color)) return
      const [r, g, b] = hexRgb(color.toLowerCase())
      for (let dy = 0; dy < height; dy++) for (let dx = 0; dx < width; dx++) dots.push({ x: x + dx, y: y + dy, r, g, b, a })
    })
  }
  if (!dots.length) return null
  const left = Math.min(...dots.map((d) => d.x))
  const top = Math.min(...dots.map((d) => d.y))
  const image = blankRgba(Math.max(...dots.map((d) => d.x)) - left + 1, Math.max(...dots.map((d) => d.y)) - top + 1)
  for (const d of dots) over(image.data, ((d.y - top) * image.width + (d.x - left)) * 4, d.r, d.g, d.b, d.a)
  return { x: left, y: top, image }
}

function drawScroll(body: ScrollBody, tau: number, sources: SampleSources): Rgba | null {
  const pattern = body.pattern && sources.picture(body.pattern)
  if (!pattern) return null
  const mask = body.mask && sources.picture(body.mask)
  const shift = scrollShift(body, tau)
  const pw = Math.min(body.patternWidth, pattern.width)
  const ph = Math.min(body.patternHeight, pattern.height)
  const out = blankRgba(body.width, body.height)
  for (let y = 0; y < body.height; y++) {
    for (let x = 0; x < body.width; x++) {
      if (body.mask && (!mask || x >= mask.width || y >= mask.height || mask.data[(y * mask.width + x) * 4 + 3] === 0)) continue
      const px = mod(body.direction === 'right' ? x - shift : body.direction === 'left' ? x + shift : x, pw)
      const py = mod(body.direction === 'down' ? y - shift : body.direction === 'up' ? y + shift : y, ph)
      const from = (py * pattern.width + px) * 4
      out.data.set(pattern.data.subarray(from, from + 4), (y * body.width + x) * 4)
    }
  }
  return out
}

/** The layer at its own time τ, placed on the canvas; null when it draws nothing (empty, or nothing alive). */
export function drawLayerLocal(layer: LoopLayer, tau: number, sources: SampleSources): Placed | null {
  const { body } = layer
  if (body.kind === 'values') {
    const drawn = drawFirings(body, valueFirings(body, tau), sources.palettes ?? {}, layer.play ? layer.scale : undefined)
    return drawn && { x: layer.x + drawn.x, y: layer.y + drawn.y, image: drawn.image }
  }
  let image: Rgba | null = null
  if (body.kind === 'still') image = body.image ? sources.picture(body.image) : layer.base ? sources.base : null
  else if (body.kind === 'frames') image = body.cuts.length ? sources.picture(body.cuts[frameIndexAt(body, tau)].image) : null
  else image = drawScroll(body, tau, sources)
  return image && { x: layer.x, y: layer.y, image }
}

/** The layer at play time t. */
export function drawLayerAt(layer: LoopLayer, t: number, sources: SampleSources): Placed | null {
  return drawLayerLocal(layer, localTime(layer, t), sources)
}

/** Which part of the canvas plane a composed picture covers. */
export type ComposeArea = 'canvas' | 'all'

export interface ComposeOptions {
  /** Draw only this layer (혼자 보기). */
  solo?: string | null
  /** Include hidden layers too (the bake and the sent first cut do; the preview does not). */
  withHidden?: boolean
  /** Extra filter, e.g. the finishing picture's layers (3-4). */
  only?: (layer: LoopLayer) => boolean
  /** `canvas`: the canvas only. `all`: the canvas grown to every drawn layer. Default `canvas`. */
  area?: ComposeArea
}

/** Draws placed pictures back to front onto one picture. Returns its top-left on the canvas plane. */
export function composePlaced(doc: LayeredDoc, drawn: { layer: LoopLayer; placed: Placed }[], area: ComposeArea): Placed {
  let left = 0, top = 0, right = doc.canvas.width, bottom = doc.canvas.height
  if (area === 'all') {
    for (const { placed } of drawn) {
      left = Math.min(left, placed.x)
      top = Math.min(top, placed.y)
      right = Math.max(right, placed.x + placed.image.width)
      bottom = Math.max(bottom, placed.y + placed.image.height)
    }
  }
  const out = blankRgba(right - left, bottom - top)
  for (const { layer, placed } of drawn) {
    const blend = layer.blend === 'add' ? add : over
    const { image } = placed
    for (let y = 0; y < image.height; y++) {
      const oy = placed.y + y - top
      if (oy < 0 || oy >= out.height) continue
      for (let x = 0; x < image.width; x++) {
        const ox = placed.x + x - left
        if (ox < 0 || ox >= out.width) continue
        const i = (y * image.width + x) * 4
        blend(out.data, (oy * out.width + ox) * 4, image.data[i], image.data[i + 1], image.data[i + 2], image.data[i + 3])
      }
    }
  }
  return { x: left, y: top, image: out }
}

/** Every shown layer at play time t, back (end of `layers`) to front. */
export function composeAt(doc: LayeredDoc, t: number, sources: SampleSources, options: ComposeOptions = {}): Placed {
  const drawn: { layer: LoopLayer; placed: Placed }[] = []
  for (const layer of [...doc.layers].reverse()) {
    if (options.solo ? layer.id !== options.solo : layer.hidden && !options.withHidden) continue
    if (options.only && !options.only(layer)) continue
    const placed = drawLayerAt(layer, t, sources)
    if (placed) drawn.push({ layer, placed })
  }
  return composePlaced(doc, drawn, options.area ?? 'canvas')
}

/** 3-4: layers that go into the finishing picture (collision and floor checks): still layers and normal frames. */
export function inFinishPicture(layer: LoopLayer): boolean {
  return layer.blend === 'normal' && (layer.body.kind === 'still' || layer.body.kind === 'frames')
}

/** The finishing picture handed to 05-prop: canvas size, time 0, hidden layers by the same rule. */
export function finishPicture(doc: LayeredDoc, sources: SampleSources): Rgba {
  return composeAt(doc, 0, sources, { withHidden: true, only: inFinishPicture }).image
}

/** Empty layers draw nothing and are not sent (4-1). Values layers count as empty only after drawing, in the bake. */
export function isEmptyLayer(layer: LoopLayer): boolean {
  const { body } = layer
  if (body.kind === 'still') return !body.image && !layer.base
  if (body.kind === 'frames') return !body.cuts.length
  if (body.kind === 'scroll') return !body.pattern
  return false
}

/**
 * 2-3: the cuts a layer is baked into. `taus` are the layer times to draw (with `drawLayerLocal`), `durations` the
 * time each cut shows in the game, already scaled by speed and turned by the start offset.
 */
export function bakeCuts(layer: LoopLayer): { taus: number[]; durations: number[] } {
  const { body } = layer
  if (body.kind === 'still') return { taus: [0], durations: [1000] }
  if (body.kind === 'frames') {
    if (!body.cuts.length) return { taus: [], durations: [] }
    const B = baseLoopMs(body)
    const start = frameIndexAt(body, wrap(layer.phaseMs, B))
    const starts: number[] = []
    let at = 0
    for (const cut of body.cuts) {
      starts.push(at)
      at += cut.durationMs
    }
    const order = body.cuts.map((_, i) => (start + i) % body.cuts.length)
    return {
      taus: order.map((i) => starts[i]),
      durations: order.map((i) => Math.max(20, Math.round(body.cuts[i].durationMs / layer.speed)))
    }
  }
  const B = baseLoopMs(body)
  const L = B / layer.speed
  const cap = body.kind === 'scroll' ? Math.min(scrollLength(body), 64) : 64
  const n = Math.max(1, Math.min(cap, Math.floor(L / 20)))
  const taus = Array.from({ length: n }, (_, i) => wrap((i * B) / n + layer.phaseMs, B))
  const durations = Array.from({ length: n }, (_, i) => Math.round(((i + 1) * L) / n) - Math.round((i * L) / n))
  return { taus, durations }
}

// ── M38 이펙트: 수명과 시각 t의 그림 (m38-effect-layers.md 2절, 3-3) ──────────

/** Shared by every lifetime: a value a hair above a whole number of loops counts as that number. */
const LOOPS_EPSILON = 1e-9

/**
 * M38 2절, the one lifetime rule: `once` = one loop, `cast` = max(1, ceil(castLeft ÷ L)) × L (the loop running when the
 * cast ends plays to its end), `{ ms }` = ceil(ms ÷ L) × L. `castLeft` is the time from the layer's start to the cast
 * end, 0 or more. 0 when the loop is 0 (an empty layer).
 */
export function lastsLife(lasts: EffectLasts, loop: number, castLeft: number): number {
  if (loop <= 0) return 0
  if (lasts === 'once') return loop
  if (lasts === 'cast') return Math.max(1, Math.ceil(Math.max(0, castLeft) / loop - LOOPS_EPSILON)) * loop
  return Math.max(1, Math.ceil(lasts.ms / loop - LOOPS_EPSILON)) * loop
}

/** Whether an effect layer goes to the game as a value layer (a `once` value layer, m38 4-1). */
export function sentAsValues(layer: LoopLayer): boolean {
  return layer.body.kind === 'values' && layer.play?.lasts === 'once'
}

/**
 * One loop of an effect layer as the game plays it: still layers show 1000 ms (baked `[1000]`), a `once` value layer
 * lives its M33 lifetime (one firing), the rest the sum of the whole-ms cut times the layer is sent with (`bakeCuts`),
 * not `loopMs`: the game adds those sent times, so a sped-up layer's loop is what rounding left (m38 2절).
 */
export function effectLoopMs(layer: LoopLayer): number {
  const { body } = layer
  if (body.kind === 'still') return 1000
  if (body.kind === 'values' && sentAsValues(layer)) return effectLife(valuesEffect(body))
  return bakeCuts(layer).durations.reduce((sum, ms) => sum + ms, 0)
}

/** How long an effect layer shows after its own start (2절). `castMs` is the cast length from the event. */
export function effectLayerLife(layer: LoopLayer, castMs: number): number {
  const play = layer.play
  if (!play) return 0
  return lastsLife(play.lasts, effectLoopMs(layer), castMs - play.delayMs)
}

/** 이펙트 길이: the latest end over the layers, `delayMs + life` (2절). 0 when nothing shows. */
export function effectLength(doc: LayeredDoc, castMs: number): number {
  return Math.max(0, ...doc.layers.map((layer) => layer.play ? layer.play.delayMs + effectLayerLife(layer, castMs) : 0))
}

/** Same nearest-neighbour sampling and origin rounding as the game's sheet bake. */
function scalePicture(placed: Placed | null, scale: number): Placed | null {
  if (!placed || scale === 1) return placed
  const { image } = placed
  const out = blankRgba(Math.round(image.width * scale), Math.round(image.height * scale))
  for (let y = 0; y < out.height; y++) {
    const iy = Math.min(image.height - 1, Math.floor((y + 0.5) / scale))
    for (let x = 0; x < out.width; x++) {
      const ix = Math.min(image.width - 1, Math.floor((x + 0.5) / scale))
      const src = (iy * image.width + ix) * 4
      out.data.set(image.data.subarray(src, src + 4), (y * out.width + x) * 4)
    }
  }
  return { ...placed, image: out }
}

/** The effect layer at time u after its own start, or null when it is not showing (before, after, or empty). */
export function drawEffectLayer(layer: LoopLayer, u: number, castMs: number, sources: SampleSources): Placed | null {
  if (u < 0 || u >= effectLayerLife(layer, castMs)) return null
  const { body, scale = 1 } = layer
  if (body.kind === 'values') {
    // A `once` value layer fires once, ignoring speed and phase.
    const firings = sentAsValues(layer) ? [{ age: u, seed: body.seed }] : valueFirings(body, localTime(layer, u))
    const drawn = drawFirings(body, firings, sources.palettes ?? {}, scale)
    return drawn && { x: layer.x + drawn.x, y: layer.y + drawn.y, image: drawn.image }
  }
  // A `once` frames layer plays its cuts in drawn order from the first, without the start offset (4-1).
  const tau = body.kind === 'frames' && layer.play?.lasts === 'once' ? u * layer.speed : localTime(layer, u)
  return scalePicture(drawLayerLocal(layer, tau, sources), scale)
}

export interface EffectFrameOptions {
  /** `behind`: only `play.behind` layers; `front`: only the others; absent: all. */
  pass?: 'behind' | 'front'
  solo?: string | null
  withHidden?: boolean
}

/**
 * M38 3-3: the effect at time t after the event, composed back to front on the canvas plane grown to every drawn layer
 * (`area: 'all'`). `castMs` is the cast length (공격자 동작 한 번, 1000 ms without a character).
 */
export function effectFrameAt(doc: LayeredDoc, t: number, castMs: number, sources: SampleSources, options: EffectFrameOptions = {}): Placed {
  const drawn: { layer: LoopLayer; placed: Placed }[] = []
  for (const layer of [...doc.layers].reverse()) {
    if (!layer.play) continue
    if (options.solo ? layer.id !== options.solo : layer.hidden && !options.withHidden) continue
    if (options.pass === 'behind' && !layer.play.behind) continue
    if (options.pass === 'front' && layer.play.behind) continue
    const placed = drawEffectLayer(layer, t - layer.play.delayMs, castMs, sources)
    if (placed) drawn.push({ layer, placed })
  }
  return composePlaced(doc, drawn, 'all')
}
