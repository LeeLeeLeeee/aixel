/**
 * M37 A3: what the layer editor shows and the edits it makes, without React or a canvas, so the unit tests can check
 * them. Every edit returns a new `LayeredDoc` and a reason line; the stage saves it with one `['layered']` value edit.
 */

import { newEffectLayer, TEMPLATES } from '../../shared/effects/params'
import { baseLoopMs, bakeCuts, frameIndexAt, isEmptyLayer, localTime, loopMs } from '../../shared/layered/sample'
import { snapLayeredColors } from '../../shared/layered/templates'
import { LAYERED_LIMITS } from '../../shared/layered/validate'
import type { LayeredDoc, LoopLayer, LoopLayerKind, ScrollBody } from '../../shared/layered/types'
import type { Rgba } from '../../shared/layered/sample'

export const KIND_LABELS: Readonly<Record<LoopLayerKind, string>> = { still: '정지', scroll: '흐르는 그림', frames: '컷 그림', values: '값' }

const STORED_FRAME_LABEL = '프레임'

export function layerDisplayName(name: string, kind: LoopLayerKind): string {
  if (kind !== 'frames') return name
  if (name === STORED_FRAME_LABEL) return KIND_LABELS.frames
  if (name === `새 ${STORED_FRAME_LABEL}`) return `새 ${KIND_LABELS.frames}`
  return name
}

export interface Edit {
  doc: LayeredDoc
  reason: string
}

const ms = (value: number): string => `${Math.round(value)}ms`

/** The kind chip: 「값 · 더하기」, 「컷 그림」. */
export function kindChip(layer: LoopLayer): string {
  return `${KIND_LABELS[layer.body.kind]}${layer.blend === 'add' ? ' · 더하기' : ''}`
}

/** One line of state under the layer name, in words (테두리 대신 글자). */
export function layerState(layer: LoopLayer, compact = false): string {
  const { body } = layer
  if (layer.base) return compact ? '바탕 · 손질' : '바탕 · 손질 그림'
  if (isEmptyLayer(layer)) return compact ? '그림 없음' : body.kind === 'frames' ? '비어 있음 · 그림 요청이나 파일로 채움' : '비어 있음'
  if (body.kind === 'still') return '정지 그림'
  if (compact) return `${ms(loopMs(layer))} · ${body.kind === 'frames' ? `${body.cuts.length}컷` : '반복'}`
  if (body.kind === 'frames') return `${body.cuts.length}컷 · ${ms(loopMs(layer))}`
  if (body.kind === 'scroll') return `${ms(loopMs(layer))} · 저절로 이어짐${body.mask ? '' : ' · 모양 없음'}`
  return `${ms(loopMs(layer))} · 저절로 이어짐`
}

/** 「반복 없음」, 「650ms · 컷 1/6」, 「800ms · 600ms」: loop length and where the layer is at play time t. */
export function layerNow(layer: LoopLayer, t: number): string {
  const { body } = layer
  if (body.kind === 'still' || isEmptyLayer(layer)) return '반복 없음'
  const tau = localTime(layer, t)
  if (body.kind === 'frames') return `${ms(loopMs(layer))} · 컷 ${frameIndexAt(body, tau) + 1}/${body.cuts.length}`
  return `${ms(loopMs(layer))} · ${ms(tau / layer.speed)}`
}

// ── 반복 막대 ───────────────────────────────────────────────

export interface BarSegment {
  /** Play time where the segment starts and ends (ms, may start before 0 for the start offset). */
  from: number
  to: number
  /** `first`: the first cut of a loop (노랑). `cut`: another cut. `band`: a value or scroll loop. `still`: no loop. `gap`: the start offset. */
  kind: 'first' | 'cut' | 'band' | 'still' | 'gap'
}

/**
 * One bar row up to `span` ms: frames split by cut, value and scroll layers as one band per loop, still layers as one
 * still band. The start offset shows as a gap before the first loop starts.
 */
export function barSegments(layer: LoopLayer, span: number): BarSegment[] {
  const { body } = layer
  if (body.kind === 'still' || isEmptyLayer(layer)) return [{ from: 0, to: span, kind: 'still' }]
  const L = loopMs(layer)
  if (L <= 0) return [{ from: 0, to: span, kind: 'still' }]
  const offset = layer.phaseMs / layer.speed
  const out: BarSegment[] = []
  const firstLoop = L - (offset % L)
  if (offset % L > 0) out.push({ from: 0, to: Math.min(span, firstLoop), kind: 'gap' })
  for (let start = offset % L > 0 ? firstLoop : 0; start < span; start += L) {
    if (body.kind === 'frames') {
      let at = start
      for (const [i, cut] of body.cuts.entries()) {
        const to = at + cut.durationMs / layer.speed
        if (at >= span) break
        out.push({ from: at, to: Math.min(span, to), kind: i === 0 ? 'first' : 'cut' })
        at = to
      }
    } else out.push({ from: start, to: Math.min(span, start + L), kind: 'band' })
  }
  return out
}

/** The bar's time span: the longest loop, at least 1200 ms, rounded up to 600 ms ticks, at most 6000 ms. */
export function barSpan(doc: LayeredDoc): number {
  const longest = Math.max(0, ...doc.layers.map((layer) => loopMs(layer)).filter(Number.isFinite))
  return Math.min(6000, Math.max(1200, Math.ceil((longest * 2) / 600) * 600))
}

// ── 고치기 ──────────────────────────────────────────────────

function replace(doc: LayeredDoc, id: string, change: (layer: LoopLayer) => LoopLayer): LayeredDoc {
  return { ...doc, layers: doc.layers.map((layer) => (layer.id === id ? change(layer) : layer)) }
}

const named = (doc: LayeredDoc, id: string): string => doc.layers.find((layer) => layer.id === id)?.name ?? id

export function toggleHidden(doc: LayeredDoc, id: string): Edit {
  const hidden = !doc.layers.find((layer) => layer.id === id)?.hidden
  return {
    doc: replace(doc, id, ({ hidden: _, ...layer }) => (hidden ? { ...layer, hidden: true } : layer)),
    reason: `${named(doc, id)} ${hidden ? '숨김' : '보임'}`
  }
}

/** Moves a layer to `to` (index in `layers`, front first). */
export function moveLayer(doc: LayeredDoc, id: string, to: number): Edit {
  const from = doc.layers.findIndex((layer) => layer.id === id)
  const layers = [...doc.layers]
  const [moved] = layers.splice(from, 1)
  layers.splice(Math.max(0, Math.min(layers.length, to)), 0, moved)
  return { doc: { ...doc, layers }, reason: `${moved.name} 순서 ${from + 1} → ${layers.indexOf(moved) + 1}` }
}

function freeId(doc: LayeredDoc, stem: string): string {
  const clean = stem.replace(/[^a-z0-9-]/g, '').slice(0, 28) || 'layer'
  if (!doc.layers.some((layer) => layer.id === clean)) return clean
  for (let i = 2; ; i++) if (!doc.layers.some((layer) => layer.id === `${clean}-${i}`)) return `${clean}-${i}`
}

export function duplicateLayer(doc: LayeredDoc, id: string): Edit {
  const index = doc.layers.findIndex((layer) => layer.id === id)
  const { base: _, ...source } = structuredClone(doc.layers[index])
  const copy: LoopLayer = { ...source, id: freeId(doc, source.id), name: `${source.name} 사본`.slice(0, 40) }
  const layers = [...doc.layers]
  layers.splice(index, 0, copy)
  return { doc: { ...doc, layers }, reason: `${source.name} 복제` }
}

export function renameLayer(doc: LayeredDoc, id: string, name: string): Edit {
  return { doc: replace(doc, id, (layer) => ({ ...layer, name })), reason: `${named(doc, id)} 이름 → ${name}` }
}

/** Why a layer cannot be removed, or null. The base and the last layer stay. */
export function removeWhy(doc: LayeredDoc, id: string): string | null {
  if (doc.layers.find((layer) => layer.id === id)?.base) return '바탕 레이어 고정'
  if (doc.layers.length <= 1) return '마지막 레이어 유지'
  return null
}

export function removeLayer(doc: LayeredDoc, id: string): Edit {
  return { doc: { ...doc, layers: doc.layers.filter((layer) => layer.id !== id) }, reason: `${named(doc, id)} 지우기` }
}

/**
 * A new empty layer of a kind, put on top. A value layer's colours start as the nearest colours of `palette` (the game
 * palette), so a new layer never blocks sending (m37-layers.md 6절).
 */
export function addLayer(doc: LayeredDoc, kind: LoopLayerKind, palette: readonly string[] = []): Edit {
  const { width, height } = doc.canvas
  const id = freeId(doc, { still: 'still', frames: 'frames', scroll: 'scroll', values: 'values' }[kind])
  const storedLabel = kind === 'frames' ? STORED_FRAME_LABEL : KIND_LABELS[kind]
  const common = { id, name: `새 ${storedLabel}`, blend: 'normal' as const, x: 0, y: 0, phaseMs: 0, speed: 1, prompt: '' }
  const layer: LoopLayer = kind === 'still' ? { ...common, body: { kind, image: null, width, height } }
    : kind === 'frames' ? { ...common, body: { kind, width, height, cuts: [] } }
      : kind === 'scroll' ? { ...common, body: { kind, width, height, pattern: null, patternWidth: Math.min(16, Math.max(2, width)), patternHeight: 32, mask: null, direction: 'down', pxPerSec: 24 } }
        : { ...common, x: Math.round(width / 2), y: Math.round(height / 2), body: { kind, everyMs: 200, variants: 4, seed: 1, layers: [newEffectLayer('v1', TEMPLATES.dust)] } }
  const [added] = snapLayeredColors({ ...doc, layers: [layer] }, palette).layers
  return { doc: { ...doc, layers: [added, ...doc.layers] }, reason: `${storedLabel} 레이어 더하기` }
}

/** Changes shared fields (blend, x, y, phase, speed) of one layer. */
export function setLayerFields(doc: LayeredDoc, id: string, fields: Partial<Pick<LoopLayer, 'blend' | 'x' | 'y' | 'phaseMs' | 'speed' | 'scale' | 'prompt'>>, reason: string): Edit {
  return { doc: replace(doc, id, (layer) => ({ ...layer, ...fields })), reason: `${named(doc, id)} ${reason}` }
}

/** Replaces one layer's body (kind stays). */
export function setLayerBody(doc: LayeredDoc, id: string, body: LoopLayer['body'], reason: string): Edit {
  return { doc: replace(doc, id, (layer) => ({ ...layer, body })), reason: `${named(doc, id)} ${reason}` }
}

// ── 위치 옮기기 (M49) ──────────────────────────────────────

/** Shift + 화살표: 8칸. 화살표만: 1칸. */
export const NUDGE_BIG = 8

/** One arrow key press as a move in cells, or null for any other key. */
export function arrowStep(key: string, shift: boolean): { dx: number; dy: number } | null {
  const n = shift ? NUDGE_BIG : 1
  if (key === 'ArrowLeft') return { dx: -n, dy: 0 }
  if (key === 'ArrowRight') return { dx: n, dy: 0 }
  if (key === 'ArrowUp') return { dx: 0, dy: -n }
  if (key === 'ArrowDown') return { dx: 0, dy: n }
  return null
}

/** Why the picked layer cannot be moved on the stage (바탕, 숨김), or null. */
export function unmovableWhy(layer: LoopLayer, solo: string | null): string | null {
  if (layer.base) return '바탕 고정'
  if (solo ? solo !== layer.id : layer.hidden) return '미리 보기에서 숨김'
  return null
}

const clampPosition = (n: number): number => Math.max(LAYERED_LIMITS.position.min, Math.min(LAYERED_LIMITS.position.max, Math.round(n)))

/** A layer's position plus a move, kept inside the position limits. */
export function movedTo(from: { x: number; y: number }, dx: number, dy: number): { x: number; y: number } {
  return { x: clampPosition(from.x + dx), y: clampPosition(from.y + dy) }
}

/** One drag or one held arrow key as one edit: 「물보라 위치 28,19 → 36,19」. No reason when nothing moved. */
export function placeLayer(doc: LayeredDoc, id: string, to: { x: number; y: number }): Edit {
  const layer = doc.layers.find((item) => item.id === id)
  if (!layer || (layer.x === to.x && layer.y === to.y)) return { doc, reason: '' }
  return setLayerFields(doc, id, { x: to.x, y: to.y }, `위치 ${layer.x},${layer.y} → ${to.x},${to.y}`)
}

// ── 흐르는 그림 ─────────────────────────────────────────────

/**
 * 2-1 / 시안 3판: how many cells differ between the two edges that meet when the pattern wraps in its flow direction
 * (top and bottom rows for up/down, left and right columns for left/right).
 */
export function scrollEdgeDiff(body: ScrollBody, pattern: Rgba): number {
  const w = Math.min(body.patternWidth, pattern.width)
  const h = Math.min(body.patternHeight, pattern.height)
  const at = (x: number, y: number) => pattern.data.subarray((y * pattern.width + x) * 4, (y * pattern.width + x) * 4 + 4)
  const differ = (a: Uint8ClampedArray, b: Uint8ClampedArray) => a.some((v, i) => v !== b[i])
  let count = 0
  if (body.direction === 'up' || body.direction === 'down') {
    for (let x = 0; x < w; x++) if (differ(at(x, 0), at(x, h - 1))) count++
  } else {
    for (let y = 0; y < h; y++) if (differ(at(0, y), at(w - 1, y))) count++
  }
  return count
}

/** 「한 바퀴 1333ms · 구울 때 32컷 × 42ms」 for the scroll panel. */
export function scrollLoopText(layer: LoopLayer): string {
  if (layer.body.kind !== 'scroll') return ''
  const { durations } = bakeCuts(layer)
  const each = durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0
  return `한 바퀴 ${ms(baseLoopMs(layer.body) / layer.speed)} · 구울 때 ${durations.length}컷 × ${each}ms`
}

// ── 무대 크기 ───────────────────────────────────────────────

/**
 * The preview box in canvas pixels: the floor around the footprint and room above for layers that leave the canvas.
 * Depends on the canvas and settings only, so playing, picking or solo never changes the box (화면이 밀리지 않음).
 */
export function stageBox(canvas: { width: number; height: number }): { width: number; height: number; left: number; top: number } {
  const marginX = Math.max(16, Math.round(canvas.width * 0.6))
  const marginY = Math.max(16, Math.round(canvas.height * 0.4))
  return { width: canvas.width + marginX * 2, height: canvas.height + marginY * 2, left: marginX, top: marginY }
}

/** A layer whose drawn box leaves the canvas: one plain line for the 알림 chip (never blocks), or null. */
export function farOutside(layer: LoopLayer, placed: { x: number; y: number; image: { width: number; height: number } } | null, canvas: { width: number; height: number }): string | null {
  if (!placed) return null
  const up = -placed.y, left = -placed.x
  const down = placed.y + placed.image.height - canvas.height, right = placed.x + placed.image.width - canvas.width
  const worst = Math.max(up, left, down, right)
  if (worst <= 0) return null
  const side = worst === up ? '위로' : worst === down ? '아래로' : worst === left ? '왼쪽으로' : '오른쪽으로'
  return `「${layer.name}」 · 캔버스 ${side} ${worst}픽셀 벗어남 · 첫 컷만 캔버스 크기로 자름`
}
