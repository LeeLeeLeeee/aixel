/**
 * M38 이펙트 레이어 편집 (m38-effect-layers.md 1-3, 1-4, 2절): what the layer editor shows and changes for a layered
 * effect, without React, so the unit tests can check it. Every edit returns a new document and a reason line.
 */

import { effectLayerLife, isEmptyLayer, sentAsValues } from '../../shared/layered/sample'
import type { EffectLasts, EffectLayerPlay, LayeredDoc, LoopLayer, LoopLayerKind } from '../../shared/layered/types'
import { addLayer, barSegments, type BarSegment, type Edit } from './layerModel'

const named = (doc: LayeredDoc, id: string): string => doc.layers.find((layer) => layer.id === id)?.name ?? id

export const DEFAULT_PLAY: EffectLayerPlay = { lasts: 'cast', delayMs: 0, follow: 'world', behind: false }

/** 「한 번」, 「시전 동안」, 「3초」, 「3.5초」. */
export function lastsLabel(lasts: EffectLasts): string {
  if (lasts === 'once') return '한 번'
  if (lasts === 'cast') return '시전 동안'
  return `${Math.round(lasts.ms / 100) / 10}초`
}

/** 「1.20초」 for the stage chip and the bar. */
export const seconds = (ms: number): string => `${(ms / 1000).toFixed(2)}초`

/** One line under an effect layer's name: 「뒤 · 3초 · 실제 3360ms」, 「앞 · 한 번 · 420ms」, empty layers 「그림 없음 · 안 보냄」. */
export function effectLayerState(layer: LoopLayer, castMs: number, compact = false): string {
  const play = layer.play ?? DEFAULT_PLAY
  const side = play.behind ? '뒤' : '앞'
  if (isEmptyLayer(layer)) return compact ? `${side} · 그림 없음` : `${side} · 그림 없음 · 안 보냄`
  const life = Math.round(effectLayerLife(layer, castMs))
  if (compact) return `${side} · ${life}ms`
  const delay = play.delayMs ? ` · ${play.delayMs}ms 뒤 시작` : ''
  return `${side} · ${lastsLabel(play.lasts)} · ${typeof play.lasts === 'object' ? `실제 ${life}ms` : `${life}ms`}${delay}`
}

/** 「실제 3360ms 보임」 under 정한 시간, or the plain life for the others. */
export function actualLine(layer: LoopLayer, castMs: number): string {
  if (!layer.play) return ''
  if (isEmptyLayer(layer)) return '그림 없음 · 안 보냄'
  const life = Math.round(effectLayerLife(layer, castMs))
  if (layer.play.lasts === 'once') return `한 바퀴 ${life}ms 보이고 사라짐`
  if (layer.play.lasts === 'cast') return `시전 끝 · 바퀴 마치고 사라짐 · ${life}ms`
  return `실제 ${life}ms 보임 · 돌던 바퀴를 마치고 사라짐`
}

function replace(doc: LayeredDoc, id: string, change: (layer: LoopLayer) => LoopLayer): LayeredDoc {
  return { ...doc, layers: doc.layers.map((layer) => (layer.id === id ? change(layer) : layer)) }
}

/** Front layers first, behind layers after, each keeping its order (1-3). */
function frontThenBehind(layers: LoopLayer[]): LoopLayer[] {
  return [...layers.filter((layer) => !layer.play?.behind), ...layers.filter((layer) => layer.play?.behind)]
}

/** 「게임에서」 values of one layer. Turning a value layer to `once` sets speed 1 and start offset 0 with it (1-4). */
export function setPlay(doc: LayeredDoc, id: string, patch: Partial<EffectLayerPlay>, reason: string): Edit {
  const next = replace(doc, id, (layer) => {
    const play = { ...(layer.play ?? DEFAULT_PLAY), ...patch }
    const once = layer.body.kind === 'values' && play.lasts === 'once'
    return { ...layer, play, ...(once ? { speed: 1, phaseMs: 0 } : {}) }
  })
  return { doc: { ...next, layers: frontThenBehind(next.layers) }, reason: `${named(doc, id)} ${reason}` }
}

/** [앞]/[뒤]: the layer goes just above (front) or just below (behind) the character row (1-3). */
export function setBehind(doc: LayeredDoc, id: string, behind: boolean): Edit {
  const layer = doc.layers.find((item) => item.id === id)
  if (!layer) return { doc, reason: '' }
  const others = doc.layers.filter((item) => item.id !== id)
  const front = others.filter((item) => !item.play?.behind)
  const back = others.filter((item) => item.play?.behind)
  const moved = { ...layer, play: { ...(layer.play ?? DEFAULT_PLAY), behind } }
  // Either way it sits next to the character row: last of the front layers, or first of the behind ones.
  return { doc: { ...doc, layers: [...front, moved, ...back] }, reason: `${layer.name} 캐릭터 ${behind ? '뒤' : '앞'}` }
}

/** ↑↓ one place in the list with the character row: crossing the row turns the layer front or behind (1-3). */
export function stepLayer(doc: LayeredDoc, id: string, by: -1 | 1): Edit {
  const index = doc.layers.findIndex((layer) => layer.id === id)
  const layer = doc.layers[index]
  if (!layer) return { doc, reason: '' }
  const behind = !!layer.play?.behind
  const neighbour = doc.layers[index + by]
  if (!neighbour || !!neighbour.play?.behind !== behind) {
    // At the edge of its side: next to the character row it crosses it; at the list's end it stays.
    if (by === 1 && !behind) return setBehind(doc, id, true)
    if (by === -1 && behind) return setBehind(doc, id, false)
    return { doc, reason: '' }
  }
  const layers = [...doc.layers]
  ;[layers[index], layers[index + by]] = [layers[index + by], layers[index]]
  return { doc: { ...doc, layers }, reason: `${layer.name} 순서 ${index + 1} → ${index + by + 1}` }
}

/** Drag a layer onto another: it takes that row's place and side, so dropping onto a behind layer puts it behind. */
export function dropLayer(doc: LayeredDoc, id: string, onto: string): Edit {
  const layer = doc.layers.find((item) => item.id === id)
  const target = doc.layers.find((item) => item.id === onto)
  if (!layer || !target || id === onto) return { doc, reason: '' }
  const behind = !!target.play?.behind
  const moved = { ...layer, play: { ...(layer.play ?? DEFAULT_PLAY), behind } }
  const rest = doc.layers.filter((item) => item.id !== id)
  rest.splice(rest.findIndex((item) => item.id === onto), 0, moved)
  return { doc: { ...doc, layers: frontThenBehind(rest) }, reason: `${layer.name} 순서 바꾸기${!!layer.play?.behind !== behind ? ` · 캐릭터 ${behind ? '뒤' : '앞'}` : ''}` }
}

function freeId(doc: LayeredDoc, stem: string): string {
  const clean = stem.slice(0, 32)
  if (!doc.layers.some((layer) => layer.id === clean)) return clean
  for (let i = 2; ; i++) {
    const tail = `-${i}`
    const id = `${clean.slice(0, 32 - tail.length)}${tail}`
    if (!doc.layers.some((layer) => layer.id === id)) return id
  }
}

/** + 레이어 for an effect: put just above the picked layer, on its side, playing until the cast ends (1-4). */
export function addEffectLayer(doc: LayeredDoc, kind: LoopLayerKind, palette: readonly string[], pickedId: string | null): Edit {
  const made = addLayer(doc, kind, palette)
  const [added] = made.doc.layers
  const picked = doc.layers.find((layer) => layer.id === pickedId)
  const anchor = doc.anchor ?? { x: 0, y: 0 }
  const layer: LoopLayer = {
    ...added, id: freeId(doc, { still: 'still', frames: 'frames', scroll: 'scroll', values: 'values' }[kind]),
    ...(kind === 'values' ? { x: anchor.x, y: anchor.y } : {}),
    play: { ...DEFAULT_PLAY, behind: !!picked?.play?.behind }
  }
  const layers = [...doc.layers]
  layers.splice(picked ? layers.indexOf(picked) : 0, 0, layer)
  return { doc: { ...doc, layers: frontThenBehind(layers) }, reason: made.reason }
}

/** 복제 for an effect: `<id>-copy`, just above the source (1-4). */
export function duplicateEffectLayer(doc: LayeredDoc, id: string): Edit {
  const index = doc.layers.findIndex((layer) => layer.id === id)
  const source = structuredClone(doc.layers[index])
  const copy: LoopLayer = { ...source, id: freeId(doc, `${source.id.slice(0, 27)}-copy`), name: `${source.name} 사본`.slice(0, 40) }
  const layers = [...doc.layers]
  layers.splice(index, 0, copy)
  return { doc: { ...doc, layers }, reason: `${source.name} 복제` }
}

/** 기준점(이펙트 전체) x, y. Layers stay where they are. */
export function setAnchor(doc: LayeredDoc, anchor: { x: number; y: number }): Edit {
  const before = doc.anchor ?? { x: 0, y: 0 }
  return { doc: { ...doc, anchor }, reason: `기준점 (${before.x}, ${before.y}) → (${anchor.x}, ${anchor.y})` }
}

/** 이펙트 길이 for the repeat bar: at least 1200 ms, rounded up to 600 ms ticks, at most 12000 ms. */
export function effectBarSpan(length: number): number {
  return Math.min(12000, Math.max(1200, Math.ceil(length / 600) * 600))
}

/**
 * One repeat bar row of an effect layer: empty until its delay, then its loops until its life ends, nothing after
 * (a `once` layer: one loop). Value layers sent as values show one band.
 */
export function effectBarSegments(layer: LoopLayer, span: number, castMs: number): BarSegment[] {
  const play = layer.play ?? DEFAULT_PLAY
  const life = effectLayerLife(layer, castMs)
  if (isEmptyLayer(layer) || life <= 0) return []
  const loops = sentAsValues(layer) || layer.body.kind === 'still'
    ? [{ from: 0, to: life, kind: 'band' as const }]
    : barSegments(play.lasts === 'once' ? { ...layer, phaseMs: 0 } : layer, life).filter((segment) => segment.kind !== 'gap')
  const out: BarSegment[] = play.delayMs > 0 ? [{ from: 0, to: Math.min(span, play.delayMs), kind: 'gap' }] : []
  for (const segment of loops) {
    const from = segment.from + play.delayMs
    if (from >= span) break
    out.push({ from, to: Math.min(span, segment.to + play.delayMs), kind: segment.kind === 'first' ? 'cut' : segment.kind })
  }
  return out
}
