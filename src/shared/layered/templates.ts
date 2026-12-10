/**
 * M37 5절: the prop templates. A template fills layer names, kinds, order, blend, the numbers of value layers and the
 * Codex request text; still, frames and scroll layers start empty. Positions are laid out as shares of the canvas, so
 * one template fits every tile size.
 */

import type { EffectBody, EffectLayer } from '../effects/types'
import type { PropLightColor, PropLightRange } from '../kinds'
import { isHex, nearestPaletteColor } from './color'
import type { EffectLayeredTemplate, EffectLayerPlay, LayeredDoc, LayeredTemplate, LoopLayer, LoopLayerBody } from './types'
import { LAYERED_LIMITS } from './validate'

/** The prop settings a template starts from (화면이 칸을 채우고 사람이 고침). `empty` keeps the settings as they are. */
export const TEMPLATE_PROP_SETTINGS: Readonly<Record<Exclude<LayeredTemplate, 'empty'>, {
  cols: number; rows: number; heightAllowance: number; light: { color: PropLightColor; range: PropLightRange } | null
}>> = {
  waterfall: { cols: 2, rows: 3, heightAllowance: 2, light: null },
  torch: { cols: 1, rows: 1, heightAllowance: 1, light: { color: 'warm', range: 'medium' } },
  campfire: { cols: 2, rows: 2, heightAllowance: 1, light: { color: 'warm', range: 'medium' } },
  fountain: { cols: 2, rows: 2, heightAllowance: 2, light: null },
  flag: { cols: 1, rows: 1, heightAllowance: 2, light: null }
}

export const TEMPLATE_LABELS: Readonly<Record<LayeredTemplate, string>> = {
  waterfall: '폭포', torch: '횃불', campfire: '모닥불', fountain: '분수', flag: '깃발', empty: '빈 레이어 문서'
}

type Canvas = { width: number; height: number }

const value = (id: string, body: EffectBody, extra: Partial<EffectLayer> = {}): EffectLayer => ({
  ...body, id, trigger: 'inherit', delayMs: 0, follow: 'world', order: 0, offsetX: 0, offsetY: 0, scale: 1, ...extra
} as EffectLayer)

function layer(id: string, name: string, body: LoopLayerBody, at: { x: number; y: number }, extra: Partial<LoopLayer> = {}): LoopLayer {
  return { id, name, blend: 'normal', x: at.x, y: at.y, phaseMs: 0, speed: 1, prompt: '', body, ...extra }
}

/** A box as shares of the canvas, at least 1 px. */
function box(canvas: Canvas, x: number, y: number, w: number, h: number) {
  return {
    at: { x: Math.round(canvas.width * x), y: Math.round(canvas.height * y) },
    width: Math.max(1, Math.round(canvas.width * w)),
    height: Math.max(1, Math.round(canvas.height * h))
  }
}

function baseLayer(canvas: Canvas, id: string, name: string, prompt: string): LoopLayer {
  return layer(id, name, { kind: 'still', image: null, width: canvas.width, height: canvas.height }, { x: 0, y: 0 }, { base: true, prompt })
}

function frames(canvas: Canvas, id: string, name: string, share: [number, number, number, number], prompt: string): LoopLayer {
  const b = box(canvas, ...share)
  return layer(id, name, { kind: 'frames', width: b.width, height: b.height, cuts: [] }, b.at, { prompt })
}

const point = (canvas: Canvas, x: number, y: number) => ({ x: Math.round(canvas.width * x), y: Math.round(canvas.height * y) })

function waterfall(canvas: Canvas): LoopLayer[] {
  const stream = box(canvas, 0.35, 0.18, 0.3, 0.62)
  const patternWidth = Math.max(2, Math.min(16, stream.width))
  return [
    layer('sparkle', '반짝이는 줄', {
      kind: 'values', everyMs: 300, variants: 3, seed: 11,
      layers: [value('glint', { style: 'sparks', params: { colorSource: 'fixed', colors: ['#ffffff', '#bfe8ff'], lifeMs: 600, count: 3, speed: 10, gravity: 20, spreadDeg: 360, size: 1, shape: 'star' } })]
    }, point(canvas, 0.5, 0.45)),
    layer('mist', '물안개', {
      kind: 'values', everyMs: 200, variants: 4, seed: 7,
      layers: [value('puff', { style: 'dust', params: { color: '#dff3ff', lifeMs: 700, count: 4, spread: Math.min(64, Math.max(6, Math.round(canvas.width * 0.3))), rise: 6, size: 2 } })]
    }, point(canvas, 0.5, 0.85), { blend: 'add' }),
    frames(canvas, 'spray', '물보라', [0.15, 0.6, 0.7, 0.3], '폭포가 떨어지는 웅덩이에서 튀는 물보라 6컷. 투명 바탕, 물보라만, 마지막 컷이 첫 컷으로 이어지게.'),
    frames(canvas, 'foam', '아래 거품', [0.2, 0.75, 0.6, 0.2], '웅덩이 수면의 흰 거품 4컷. 투명 바탕, 거품만, 마지막 컷이 첫 컷으로 이어지게.'),
    layer('stream', '물줄기', {
      kind: 'scroll', width: stream.width, height: stream.height, pattern: null, patternWidth, patternHeight: 32,
      mask: null, direction: 'down', pxPerSec: 24
    }, stream.at, { prompt: '위아래가 이어지는 이음새 없는 물줄기 무늬 타일. 꽉 차게, 투명 없이. 모양(마스크)은 바탕을 참고해 바위 틈을 흰색, 나머지를 검정으로.' }),
    baseLayer(canvas, 'rock', '바위', '물이 흘러내리는 바위 턱과 아래 웅덩이. 물줄기는 그리지 않음.')
  ]
}

function torch(canvas: Canvas): LoopLayer[] {
  return [
    layer('embers', '불똥', {
      kind: 'values', everyMs: 250, variants: 4, seed: 5,
      layers: [value('ember', { style: 'sparks', params: { colorSource: 'fixed', colors: ['#ffd27a', '#ff8a3d'], lifeMs: 700, count: 2, speed: 30, gravity: 0, spreadDeg: 40, size: 1, shape: 'square' } })]
    }, point(canvas, 0.5, 0.2), { blend: 'add' }),
    layer('glow', '불빛 번짐', {
      kind: 'values', everyMs: 400, variants: 1, seed: 3,
      layers: [value('orb', { style: 'orb', params: { color: '#f4b56c', core: '#ffe2a8', lifeMs: 400, radius: Math.min(12, Math.max(2, Math.round(canvas.width * 0.12))), pulse: 30, pulseMs: 400 } })]
    }, point(canvas, 0.5, 0.25), { blend: 'add' }),
    frames(canvas, 'flame', '불꽃', [0.25, 0.05, 0.5, 0.4], '횃불 끝의 불꽃 4컷. 투명 바탕, 불꽃만, 마지막 컷이 첫 컷으로 이어지게.'),
    baseLayer(canvas, 'stand', '받침', '벽이나 바닥에 서는 횃불 받침과 손잡이. 불꽃은 그리지 않음.')
  ]
}

function campfire(canvas: Canvas): LoopLayer[] {
  return [
    layer('embers', '불똥', {
      kind: 'values', everyMs: 250, variants: 4, seed: 9,
      layers: [value('ember', { style: 'sparks', params: { colorSource: 'fixed', colors: ['#ffd27a', '#ff8a3d'], lifeMs: 800, count: 3, speed: 34, gravity: 0, spreadDeg: 60, size: 1, shape: 'square' } })]
    }, point(canvas, 0.5, 0.45), { blend: 'add' }),
    layer('smoke', '연기', {
      kind: 'values', everyMs: 300, variants: 4, seed: 13,
      layers: [value('puff', { style: 'dust', params: { color: '#8a8a8a', lifeMs: 900, count: 2, spread: 4, rise: Math.min(32, Math.max(6, Math.round(canvas.height * 0.3))), size: 2 } })]
    }, point(canvas, 0.5, 0.4)),
    frames(canvas, 'flame', '불꽃', [0.25, 0.2, 0.5, 0.5], '장작 위의 모닥불 불꽃 6컷. 투명 바탕, 불꽃만, 마지막 컷이 첫 컷으로 이어지게.'),
    baseLayer(canvas, 'logs', '장작', '바닥에 쌓인 장작과 둘레 돌. 불꽃은 그리지 않음.')
  ]
}

function fountain(canvas: Canvas): LoopLayer[] {
  return [
    layer('drops', '물방울', {
      kind: 'values', everyMs: 120, variants: 4, seed: 17,
      layers: [value('drop', { style: 'sparks', params: { colorSource: 'fixed', colors: ['#bfe8ff', '#f3fbff'], lifeMs: 450, count: 3, speed: 22, gravity: 55, spreadDeg: 90, size: 1, shape: 'square' } })]
    }, point(canvas, 0.5, 0.47), { prompt: '물줄기 꼭대기에서 작은 물방울이 양옆으로 튀고 물받이 쪽으로 떨어지게.' }),
    frames(canvas, 'spray', '물보라', [0.2, 0.07, 0.6, 0.69], '분수 꼭지에서 솟아 물받이로 떨어지는 물줄기와 물보라 6컷. 투명 바탕에 물만 그립니다. 꼭지 위치를 고정하고 마지막 컷이 첫 컷으로 이어지게.'),
    baseLayer(canvas, 'basin', '받침', '물이 고인 낮은 돌 물받이와 가운데 분수 꼭지. 솟는 물과 물보라는 별도 레이어에 그립니다.')
  ]
}

function flag(canvas: Canvas): LoopLayer[] {
  return [
    frames(canvas, 'cloth', '깃발 펄럭임', [0.25, 0.07, 0.7, 0.4], '깃발 천이 오른쪽으로 펄럭이는 6컷. 깃대에 묶인 왼쪽 끝은 같은 자리에 두고 오른쪽 끝을 움직입니다. 투명 바탕에 천만 그리며 마지막 컷이 첫 컷으로 이어지게.'),
    baseLayer(canvas, 'pole', '깃대', '판의 왼쪽 1/4 지점에 세운 깃대와 바닥 받침. 천은 별도 레이어에서 깃대 위에 묶습니다.')
  ]
}

const layerTemplates: Record<LayeredTemplate, (canvas: Canvas) => LoopLayer[]> = {
  waterfall, torch, campfire, fountain, flag, empty: (canvas) => [baseLayer(canvas, 'base', '바탕', '')]
}

/** Every `#rrggbb` in the value layers moved to the nearest palette colour, so a template never starts blocked (6절). */
export function snapLayeredColors(doc: LayeredDoc, palette: readonly string[]): LayeredDoc {
  if (!palette.length) return doc
  const snap = (input: unknown): unknown => {
    if (isHex(input)) return nearestPaletteColor(input, palette)
    if (Array.isArray(input)) return input.map(snap)
    if (typeof input === 'object' && input !== null) return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, snap(v)]))
    return input
  }
  return {
    ...doc,
    layers: doc.layers.map((item) => item.body.kind === 'values' ? { ...item, body: { ...item.body, layers: snap(item.body.layers) as EffectLayer[] } } : item)
  }
}

/**
 * The document a template starts the layer editor with: a base layer and the template layers, front first. With a
 * palette, value colours are moved into it.
 */
export function layeredFromTemplate(template: LayeredTemplate, canvas: Canvas, palette?: readonly string[]): LayeredDoc {
  const doc: LayeredDoc = { version: 1, canvas: { ...canvas }, layers: layerTemplates[template](canvas) }
  return palette ? snapLayeredColors(doc, palette) : doc
}

/** The layers of a document with every picture taken out, for saving it as one's own template (3-1 `own`). */
export function emptiedLayers(layers: readonly LoopLayer[]): LoopLayer[] {
  return layers.map((item) => {
    const body = item.body
    if (body.kind === 'still') return { ...item, body: { ...body, image: null } }
    if (body.kind === 'frames') return { ...item, body: { ...body, cuts: [] } }
    if (body.kind === 'scroll') return { ...item, body: { ...body, pattern: null, mask: null } }
    return structuredClone(item)
  })
}

/**
 * Own templates retain their source canvas in the base layer's box. Fit layer positions and boxes to the new canvas.
 * Templates without a base keep their coordinates and get a new base layer at the back.
 */
export function layeredFromOwn(layers: readonly LoopLayer[], canvas: Canvas, palette?: readonly string[]): LayeredDoc {
  const source = layers.find((item) => item.base)?.body
  const { position, box: maxSize } = LAYERED_LIMITS
  const fitPosition = (n: number) => Math.min(position.max, Math.max(position.min, Math.round(n)))
  const fitSize = (n: number) => Math.min(maxSize, Math.max(1, Math.round(n)))
  const emptied = emptiedLayers(layers).map((item) => {
    if (source?.kind !== 'still') return item
    if (item.base) return { ...item, x: 0, y: 0, body: { kind: 'still' as const, image: null, ...canvas } }
    const scaleX = canvas.width / source.width
    const scaleY = canvas.height / source.height
    const { body } = item
    return {
      ...item, x: fitPosition(item.x * scaleX), y: fitPosition(item.y * scaleY),
      body: body.kind === 'values' ? body : { ...body, width: fitSize(body.width * scaleX), height: fitSize(body.height * scaleY) }
    }
  })
  if (!emptied.some((item) => item.base)) emptied.push(baseLayer(canvas, emptied.some((item) => item.id === 'base') ? 'base-1' : 'base', '바탕', ''))
  const doc: LayeredDoc = { version: 1, canvas: { ...canvas }, layers: emptied }
  return palette ? snapLayeredColors(doc, palette) : doc
}

// ── M38 이펙트 템플릿 (m38-effect-layers.md 7절) ──────────────────────

type Point = { x: number; y: number }

/** Canvas and anchor each effect template is laid out on. `empty` has none: it takes the chosen canvas, anchor in the middle. */
export const EFFECT_TEMPLATE_CANVAS: Readonly<Record<Exclude<EffectLayeredTemplate, 'empty'>, { canvas: Canvas; anchor: Point }>> = {
  'magic-circle': { canvas: { width: 80, height: 40 }, anchor: { x: 40, y: 20 } },
  explosion: { canvas: { width: 64, height: 64 }, anchor: { x: 32, y: 40 } }
}

export const EFFECT_TEMPLATE_LABELS: Readonly<Record<EffectLayeredTemplate, string>> = {
  'magic-circle': '마법진', explosion: '폭발', empty: '빈 레이어 문서'
}

/** The request text a template fills in 새 이펙트 while people have not edited it (7절). */
export const EFFECT_TEMPLATE_REQUESTS: Readonly<Record<EffectLayeredTemplate, string>> = {
  'magic-circle': '위에서 내려다본 납작한 불의 마법진', explosion: '작은 불꽃 폭발', empty: ''
}

/** The anchor a new effect document starts with on a canvas that is not a template's: the middle (1-1). */
export const middleAnchor = (canvas: Canvas): Point => ({ x: Math.floor(canvas.width / 2), y: Math.floor(canvas.height / 2) })

const play = (lasts: EffectLayerPlay['lasts'], behind: boolean, delayMs = 0): EffectLayerPlay => ({ lasts, delayMs, follow: 'world', behind })

function magicCircle(): LoopLayer[] {
  const ms3 = { ms: 3000 }
  return [
    layer('rise', '떠오르는 빛', {
      kind: 'values', everyMs: 300, variants: 4, seed: 21,
      layers: [value('mote', { style: 'dust', params: { color: '#ffd27a', lifeMs: 900, count: 2, spread: 28, rise: 16, size: 1 } })]
    }, { x: 40, y: 22 }, { blend: 'add', play: play(ms3, false) }),
    layer('band', '빛 띠', {
      kind: 'scroll', width: 80, height: 40, pattern: null, patternWidth: 16, patternHeight: 8, mask: null, direction: 'right', pxPerSec: 16
    }, { x: 0, y: 0 }, {
      blend: 'add', play: play(ms3, true),
      prompt: '좌우가 이어지는 이음새 없는 빛 무늬 타일 16×8. 꽉 차게, 투명 없이. 모양(마스크)은 납작한 원의 고리만 흰색, 나머지를 검정으로.'
    }),
    layer('rune', '원 문양', { kind: 'frames', width: 80, height: 40, cuts: [] }, { x: 0, y: 0 }, {
      play: play(ms3, true), prompt: '위에서 내려다본 납작한 원 문양, 바깥 고리에 룬 8개, 4컷(컷마다 120ms) 동안 조금씩 돈다. 투명 바탕, 문양만.'
    })
  ]
}

function explosion(): LoopLayer[] {
  const at = { x: 32, y: 40 }
  return [
    layer('lines', '충격선', {
      kind: 'values', everyMs: 1000, variants: 1, seed: 31,
      layers: [value('burst', { style: 'lines', params: { color: '#ffe2a8', lifeMs: 260, count: 8, inner: 6, length: 10, speed: 120, spreadDeg: 360 } })]
    }, at, { blend: 'add', play: play('once', false) }),
    layer('sparks', '불똥', {
      kind: 'values', everyMs: 1000, variants: 1, seed: 33,
      layers: [value('burst', { style: 'sparks', params: { colorSource: 'fixed', colors: ['#ffd27a', '#ff8a3d'], lifeMs: 500, count: 10, speed: 90, gravity: 160, spreadDeg: 360, size: 1, shape: 'square' } })]
    }, at, { blend: 'add', play: play('once', false) }),
    layer('blast', '폭발', { kind: 'frames', width: 48, height: 48, cuts: [] }, { x: 8, y: 8 }, {
      play: play('once', false), prompt: '둥글게 부풀었다 흩어지는 불꽃 폭발 6컷(컷마다 70ms). 투명 바탕, 폭발만. 마지막 컷은 거의 사라진 연기.'
    }),
    layer('smoke', '연기', {
      kind: 'values', everyMs: 1000, variants: 1, seed: 35,
      layers: [value('puff', { style: 'dust', params: { color: '#6e6a66', lifeMs: 800, count: 6, spread: 20, rise: 10, size: 2 } })]
    }, at, { play: play('once', true, 120) })
  ]
}

const effectTemplates: Record<Exclude<EffectLayeredTemplate, 'empty'>, () => LoopLayer[]> = { 'magic-circle': magicCircle, explosion }

/**
 * Places layers laid out around `from` (a template's or an own template's anchor) on `canvas`: on the layout's own canvas
 * nothing moves; on another canvas the anchor goes to the middle and every layer moves with it, keeping its distance to
 * the anchor (3-1).
 */
function placeAround(layers: LoopLayer[], from: { canvas: Canvas; anchor: Point }, canvas: Canvas): { layers: LoopLayer[]; anchor: Point } {
  if (from.canvas.width === canvas.width && from.canvas.height === canvas.height) return { layers, anchor: { ...from.anchor } }
  const anchor = middleAnchor(canvas)
  const { min, max } = LAYERED_LIMITS.position
  const fit = (n: number) => Math.min(max, Math.max(min, n))
  const dx = anchor.x - from.anchor.x
  const dy = anchor.y - from.anchor.y
  return { layers: layers.map((item) => ({ ...item, x: fit(item.x + dx), y: fit(item.y + dy) })), anchor }
}

/** M38: the document an effect template starts the layer editor with (no base layer, `play` on every layer). */
export function effectLayeredFromTemplate(template: EffectLayeredTemplate, canvas: Canvas, palette?: readonly string[]): LayeredDoc {
  if (template === 'empty') return { version: 1, canvas: { ...canvas }, layers: [], anchor: middleAnchor(canvas) }
  const placed = placeAround(effectTemplates[template](), EFFECT_TEMPLATE_CANVAS[template], canvas)
  const doc: LayeredDoc = { version: 1, canvas: { ...canvas }, layers: placed.layers, anchor: placed.anchor }
  return palette ? snapLayeredColors(doc, palette) : doc
}

/** M38: the document an own effect template starts with; its pictures are emptied and it is placed as a template is. */
export function effectLayeredFromOwn(
  own: { anchor: Point; canvas: Canvas; layers: readonly LoopLayer[] }, canvas: Canvas, palette?: readonly string[]
): LayeredDoc {
  const layers = emptiedLayers(own.layers).filter((item) => !item.base)
  const placed = placeAround(layers, own, canvas)
  const doc: LayeredDoc = { version: 1, canvas: { ...canvas }, layers: placed.layers, anchor: placed.anchor }
  return palette ? snapLayeredColors(doc, palette) : doc
}
