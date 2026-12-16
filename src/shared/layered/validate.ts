/**
 * M37 1-5, 1-6: reading a stored layered document and the rules that refuse one. `parseLayered` checks the shape and
 * ranges; `layeredProblems` the prop rules (문틀, 맞은 캐릭터 색, 붙은 곳 따라가기, 바탕 하나) and, for M38 effect
 * documents, the effect rules (m38-effect-layers.md 1-2).
 */

import { parseEffect } from '../effects/validate'
import type { EffectLayer } from '../effects/types'
import {
  EFFECT_LAYER_ID_PATTERN,
  type EffectLasts, type EffectLayerPlay, type FramesBody, type LayerBlend, type LayerBlob, type LayerCut, type LayeredDoc, type LoopLayer,
  type LoopLayerBody, type ScrollBody, type ScrollDirection, type StillBody, type ValuesBody
} from './types'

export const LAYER_ID = /^[a-z0-9-]{1,32}$/
/** M38: layer ids of an effect document (m38-effect-layers.md 1-2). */
export const EFFECT_LAYER_ID = new RegExp(EFFECT_LAYER_ID_PATTERN)
const HASH = /^[0-9a-f]{64}$/

export const LAYERED_LIMITS = {
  canvas: 512, layers: 12, box: 512, cuts: 64, durationMin: 20, durationMax: 60000, pattern: { min: 2, max: 256 },
  pxPerSec: { min: 1, max: 256 }, everyMs: { min: 20, max: 10000 }, variants: { min: 1, max: 16 }, valueLayers: 8,
  position: { min: -1024, max: 2048 }, speed: { min: 0.5, max: 2 }, name: 40, prompt: 2000,
  scale: { min: 0.5, max: 2 }, lastsMs: { min: 100, max: 60000 }, delayMs: { min: 0, max: 10000 }
} as const

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

class Reader {
  constructor(readonly problems: string[]) {}

  record(value: unknown, path: string): Record<string, unknown> {
    if (isRecord(value)) return value
    this.problems.push(`${path}: 객체가 아닙니다`)
    return {}
  }

  int(value: unknown, path: string, min: number, max: number): number {
    if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) return value
    this.problems.push(`${path}: ${min}–${max} 정수여야 합니다`)
    return min
  }

  num(value: unknown, path: string, min: number, max: number): number {
    if (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max) return value
    this.problems.push(`${path}: ${min}–${max} 숫자여야 합니다`)
    return min
  }

  text(value: unknown, path: string, min: number, max: number): string {
    if (typeof value === 'string' && [...value].length >= min && [...value].length <= max) return value
    this.problems.push(`${path}: ${min}–${max}자 글이어야 합니다`)
    return ''
  }

  pick<T extends string>(value: unknown, path: string, options: readonly T[]): T {
    if (options.some((option) => option === value)) return value as T
    this.problems.push(`${path}: ${options.join(', ')} 가운데 하나여야 합니다`)
    return options[0]
  }

  blob(value: unknown, path: string): LayerBlob {
    const raw = this.record(value, path)
    if (typeof raw.hash !== 'string' || !HASH.test(raw.hash) || raw.ext !== 'png') this.problems.push(`${path}: 그림 blob이 아닙니다`)
    return { hash: String(raw.hash), ext: 'png' }
  }

  maybeBlob(value: unknown, path: string): LayerBlob | null {
    return value === null ? null : this.blob(value, path)
  }

  list(value: unknown, path: string, max: number): unknown[] {
    if (Array.isArray(value) && value.length <= max) return value
    this.problems.push(`${path}: ${max}개 이하의 목록이어야 합니다`)
    return []
  }
}

function readBody(r: Reader, value: unknown, path: string): LoopLayerBody {
  const raw = r.record(value, path)
  const kind = r.pick(raw.kind, `${path}.kind`, ['still', 'frames', 'scroll', 'values'] as const)
  const L = LAYERED_LIMITS
  const box = () => ({ width: r.int(raw.width, `${path}.width`, 1, L.box), height: r.int(raw.height, `${path}.height`, 1, L.box) })
  if (kind === 'still') return { kind, image: r.maybeBlob(raw.image, `${path}.image`), ...box() } satisfies StillBody
  if (kind === 'frames') {
    const cuts = r.list(raw.cuts, `${path}.cuts`, L.cuts).map((cut, i): LayerCut => {
      const c = r.record(cut, `${path}.cuts[${i}]`)
      return { image: r.blob(c.image, `${path}.cuts[${i}].image`), durationMs: r.int(c.durationMs, `${path}.cuts[${i}].durationMs`, L.durationMin, L.durationMax) }
    })
    return { kind, ...box(), cuts } satisfies FramesBody
  }
  if (kind === 'scroll') {
    return {
      kind, ...box(),
      pattern: r.maybeBlob(raw.pattern, `${path}.pattern`),
      patternWidth: r.int(raw.patternWidth, `${path}.patternWidth`, L.pattern.min, L.pattern.max),
      patternHeight: r.int(raw.patternHeight, `${path}.patternHeight`, L.pattern.min, L.pattern.max),
      mask: r.maybeBlob(raw.mask, `${path}.mask`),
      direction: r.pick<ScrollDirection>(raw.direction, `${path}.direction`, ['down', 'up', 'left', 'right']),
      pxPerSec: r.num(raw.pxPerSec, `${path}.pxPerSec`, L.pxPerSec.min, L.pxPerSec.max)
    } satisfies ScrollBody
  }
  const layers = r.list(raw.layers, `${path}.layers`, L.valueLayers)
  if (!layers.length) r.problems.push(`${path}.layers: 값 층이 하나 이상 필요합니다`)
  const effect = parseEffect({ version: 2, id: 'values', name: '값', description: '', layers })
  if (!effect.ok) r.problems.push(...effect.problems.map((problem) => `${path}.${problem}`))
  return {
    kind,
    layers: effect.ok ? effect.value.layers : (layers as EffectLayer[]),
    everyMs: r.int(raw.everyMs, `${path}.everyMs`, L.everyMs.min, L.everyMs.max),
    variants: r.int(raw.variants, `${path}.variants`, L.variants.min, L.variants.max),
    seed: r.int(raw.seed, `${path}.seed`, 0, 0x7fffffff)
  } satisfies ValuesBody
}

function readLayer(r: Reader, value: unknown, index: number): LoopLayer {
  const path = `layers[${index}]`
  const raw = r.record(value, path)
  const L = LAYERED_LIMITS
  const id = typeof raw.id === 'string' && LAYER_ID.test(raw.id) ? raw.id : (r.problems.push(`${path}.id: 영문 소문자, 숫자, -로 1–32자여야 합니다`), 'invalid')
  const layer: LoopLayer = {
    id,
    name: r.text(raw.name, `${path}.name`, 1, L.name),
    blend: r.pick<LayerBlend>(raw.blend, `${path}.blend`, ['normal', 'add']),
    x: r.int(raw.x, `${path}.x`, L.position.min, L.position.max),
    y: r.int(raw.y, `${path}.y`, L.position.min, L.position.max),
    phaseMs: r.num(raw.phaseMs, `${path}.phaseMs`, 0, 600000),
    speed: r.num(raw.speed, `${path}.speed`, L.speed.min, L.speed.max),
    prompt: raw.prompt === undefined ? '' : r.text(raw.prompt, `${path}.prompt`, 0, L.prompt),
    body: readBody(r, raw.body, `${path}.body`)
  }
  if (raw.base !== undefined) raw.base === true ? (layer.base = true) : r.problems.push(`${path}.base: true이거나 없어야 합니다`)
  if (raw.hidden !== undefined) raw.hidden === true ? (layer.hidden = true) : r.problems.push(`${path}.hidden: true이거나 없어야 합니다`)
  if (raw.scale !== undefined) layer.scale = r.num(raw.scale, `${path}.scale`, L.scale.min, L.scale.max)
  if (raw.play !== undefined) layer.play = readPlay(r, raw.play, `${path}.play`)
  return layer
}

function readLasts(r: Reader, value: unknown, path: string): EffectLasts {
  if (value === 'once' || value === 'cast') return value
  if (isRecord(value)) return { ms: r.int(value.ms, `${path}.ms`, LAYERED_LIMITS.lastsMs.min, LAYERED_LIMITS.lastsMs.max) }
  r.problems.push(`${path}: once, cast 또는 { ms }여야 합니다`)
  return 'once'
}

function readPlay(r: Reader, value: unknown, path: string): EffectLayerPlay {
  const raw = r.record(value, path)
  if (typeof raw.behind !== 'boolean') r.problems.push(`${path}.behind: true나 false여야 합니다`)
  return {
    lasts: readLasts(r, raw.lasts, `${path}.lasts`),
    delayMs: r.int(raw.delayMs, `${path}.delayMs`, LAYERED_LIMITS.delayMs.min, LAYERED_LIMITS.delayMs.max),
    follow: r.pick(raw.follow, `${path}.follow`, ['world', 'anchor'] as const),
    behind: raw.behind === true
  }
}

/** Reads a stored layered document (`PixelDocument.layered`). Throws with every problem, one per line. */
export function parseLayered(value: unknown): LayeredDoc {
  const r = new Reader([])
  const raw = r.record(value, '레이어 문서')
  if (raw.version !== 1) r.problems.push('version: 1이어야 합니다')
  const canvasRaw = r.record(raw.canvas, 'canvas')
  const canvas = { width: r.int(canvasRaw.width, 'canvas.width', 1, LAYERED_LIMITS.canvas), height: r.int(canvasRaw.height, 'canvas.height', 1, LAYERED_LIMITS.canvas) }
  const layers = r.list(raw.layers, 'layers', LAYERED_LIMITS.layers).map((layer, i) => readLayer(r, layer, i))
  let anchor: LayeredDoc['anchor']
  if (raw.anchor !== undefined) {
    const a = r.record(raw.anchor, 'anchor')
    const { min, max } = LAYERED_LIMITS.position
    anchor = { x: r.int(a.x, 'anchor.x', min, max), y: r.int(a.y, 'anchor.y', min, max) }
  }
  // M38: an effect document (it has an anchor) may have no layer yet; it cannot be sent then (m38 1-2).
  if (!layers.length && !anchor) r.problems.push('layers: 레이어가 하나 이상 필요합니다')
  if (r.problems.length) throw new Error(`레이어 문서를 읽을 수 없습니다.\n${r.problems.join('\n')}`)
  const doc: LayeredDoc = { version: 1, canvas, layers, ...(anchor ? { anchor } : {}) }
  const problems = structureProblems(doc)
  if (problems.length) throw new Error(`레이어 문서를 읽을 수 없습니다.\n${problems.join('\n')}`)
  return doc
}

function structureProblems(doc: LayeredDoc): string[] {
  const problems: string[] = []
  const ids = doc.layers.map((layer) => layer.id)
  if (new Set(ids).size !== ids.length) problems.push('레이어 ID가 겹칩니다.')
  const bases = doc.layers.filter((layer) => layer.base)
  if (bases.length > 1) problems.push('바탕 레이어는 하나만 둘 수 있습니다.')
  if (bases.some((layer) => layer.body.kind !== 'still')) problems.push('바탕 레이어는 정지 레이어여야 합니다.')
  return problems
}

/**
 * 1-6: what stops a layered prop, one plain line each. Checked when a document is read for the stage, when a value
 * edit comes in, and at 새 에셋 (`exitFrame`). Empty and hidden layers are not problems.
 */
export function layeredProblems(doc: LayeredDoc, opts: { exitFrame?: boolean; kind?: 'prop' | 'effect' } = {}): string[] {
  if (opts.kind === 'effect') return effectProblems(doc)
  const problems: string[] = []
  if (opts.exitFrame) problems.push('문틀 소품은 레이어로 만들 수 없습니다.')
  if (doc.anchor || doc.layers.some((layer) => layer.play)) problems.push('소품에는 기준점과 게임 재생 칸이 없습니다.')
  problems.push(...structureProblems(doc))
  for (const layer of doc.layers) {
    if (layer.body.kind !== 'values') continue
    if (layer.body.layers.some((value) => value.style === 'sparks' && value.params.colorSource === 'target')) {
      problems.push(`소품의 값 레이어는 맞은 캐릭터 색을 쓸 수 없습니다: ${layer.name}`)
    }
    if (layer.body.layers.some((value) => value.follow === 'anchor')) {
      problems.push(`소품의 값 레이어는 붙은 곳 따라가기를 쓸 수 없습니다: ${layer.name}`)
    }
  }
  return problems
}

/** M38 1-2: what stops a layered effect. Empty and hidden layers are not problems; a document with no layer is not either. */
function effectProblems(doc: LayeredDoc): string[] {
  const problems: string[] = []
  const { position } = LAYERED_LIMITS
  if (!doc.anchor) problems.push('이펙트 기준점이 없습니다.')
  else {
    for (const axis of ['x', 'y'] as const) {
      const n = doc.anchor[axis]
      if (!Number.isInteger(n) || n < position.min || n > position.max) problems.push(`기준점 ${axis}는 ${position.min}–${position.max}이어야 합니다.`)
    }
  }
  const ids = doc.layers.map((layer) => layer.id)
  if (new Set(ids).size !== ids.length) problems.push('레이어 ID가 겹칩니다.')
  let behindSeen = false
  let orderReported = false
  for (const layer of doc.layers) {
    if (!EFFECT_LAYER_ID.test(layer.id)) problems.push(`레이어 이름표(id)는 영문 소문자로 시작해야 합니다: ${layer.id}`)
    if (layer.base) problems.push('이펙트에는 바탕 레이어가 없습니다.')
    const { play, body } = layer
    if (!play) {
      problems.push(`게임에서 트는 법이 없는 레이어가 있습니다: ${layer.name}`)
      continue
    }
    if (play.behind) behindSeen = true
    else if (behindSeen && !orderReported) {
      problems.push('캐릭터 뒤 레이어는 목록에서 캐릭터 줄 아래에 있어야 합니다.')
      orderReported = true
    }
    if (body.kind !== 'values') continue
    if (play.lasts === 'once') {
      if (layer.speed !== 1 || layer.phaseMs !== 0) problems.push(`값 층으로 보내는 레이어는 1배, 시작 어긋남 0으로 틉니다: ${layer.name}`)
    } else if (body.layers.some((value) => value.style === 'sparks' && value.params.colorSource === 'target')) {
      problems.push(`다시 뿜는 값 레이어는 맞은 캐릭터 색을 쓸 수 없습니다: ${layer.name}`)
    }
  }
  return problems
}
