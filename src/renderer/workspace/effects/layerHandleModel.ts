import { baseLoopMs, blankRgba, effectLayerLife, type Rgba, type SampleSources } from '../../../shared/layered/sample'
import type { EffectLasts, EffectLayerPlay, LayeredDoc, LoopLayer, ScrollDirection } from '../../../shared/layered/types'
import { LAYERED_LIMITS as LIMITS } from '../../../shared/layered/validate'
import { setPlay } from '../../layers/effectLayerModel'
import type { TagNumber } from './placeTags'
import type { TimelineIntervalHandle, TimelineIntervalTime } from '../timeline/types'
import { clamp } from './valueHandleModel'

export const CAST_ROW = 'character-cast'
/** 값 레이어에는 그림 크기가 없어, 뿜는 자리 둘레의 이만한 칸을 끕니다. */
const POINT_BOX = 16

const whole = (value: number, { min, max }: { min: number; max: number }): number => clamp(Math.round(value), min, max)
export const patchLayer = (doc: LayeredDoc, id: string, change: (layer: LoopLayer) => LoopLayer): LayeredDoc =>
  ({ ...doc, layers: doc.layers.map((layer) => layer.id === id ? change(layer) : layer) })

// ── 그림 위 ─────────────────────────────────────────────────

/** 레이어가 차지하는 칸(이펙트 캔버스 px). */
export function layerBox({ body, x, y, scale = 1 }: LoopLayer): { x: number; y: number; width: number; height: number } {
  if (body.kind === 'values') return { x: x - POINT_BOX / 2, y: y - POINT_BOX / 2, width: POINT_BOX, height: POINT_BOX }
  return { x, y, width: body.width * scale, height: body.height * scale }
}

/** 가운데가 기준점의 세로선에 2px 안으로 오면 붙습니다. Alt를 누르면 붙지 않습니다. */
export function moveLayerTo(doc: LayeredDoc, id: string, x: number, y: number, free: boolean): LayeredDoc {
  return patchLayer(doc, id, (layer) => {
    const half = layer.body.kind === 'values' ? 0 : layerBox(layer).width / 2
    const middle = (doc.anchor?.x ?? 0) - half
    const at = !free && Math.abs(x - middle) < 2 ? middle : x
    return { ...layer, x: whole(at, LIMITS.position), y: whole(y, LIMITS.position) }
  })
}

export const onAnchorLine = (doc: LayeredDoc, layer: LoopLayer): boolean => {
  const box = layerBox(layer)
  return Math.abs(box.x + box.width / 2 - (doc.anchor?.x ?? 0)) <= 0.5
}

export const moveAnchorTo = (doc: LayeredDoc, x: number, y: number): LayeredDoc =>
  ({ ...doc, anchor: { x: whole(x, LIMITS.position), y: whole(y, LIMITS.position) } })

export const setScale = (layer: LoopLayer, scale: number, step: number): LoopLayer =>
  ({ ...layer, scale: Number(clamp(Math.round(scale / step) * step, LIMITS.scale.min, LIMITS.scale.max).toFixed(2)) })

const WAYS: Record<ScrollDirection, [number, number]> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }
export const WAY_LABEL: Record<ScrollDirection, string> = { up: '위', down: '아래', left: '왼쪽', right: '오른쪽' }
/** 화살표의 길이: 가운데에서 이만큼 띄우고, 초당 4픽셀이 한 칸. */
const FLOW_GAP = 8
const FLOW_CELL = 4

/** 흐름 화살표의 끝(캔버스 px, 레이어 가운데에서). */
export function flowTip(direction: ScrollDirection, pxPerSec: number): { x: number; y: number } {
  const [x, y] = WAYS[direction]
  const length = pxPerSec / FLOW_CELL + FLOW_GAP
  return { x: x * length, y: y * length }
}

export function setFlow(layer: LoopLayer, tip: { x: number; y: number }, step: number): LoopLayer {
  if (layer.body.kind !== 'scroll') return layer
  const across = Math.abs(tip.x) > Math.abs(tip.y)
  const direction: ScrollDirection = across ? tip.x > 0 ? 'right' : 'left' : tip.y > 0 ? 'down' : 'up'
  const speed = (Math.max(Math.abs(tip.x), Math.abs(tip.y)) - FLOW_GAP) * FLOW_CELL
  return { ...layer, body: { ...layer.body, direction, pxPerSec: whole(Math.round(speed / step) * step, LIMITS.pxPerSec) } }
}

/** 화살표 키: 흐르는 쪽이나 반대쪽이면 속도, 옆이면 방향. */
export function nudgeFlow(layer: LoopLayer, dx: number, dy: number, big: boolean): LoopLayer {
  if (layer.body.kind !== 'scroll') return layer
  const [x, y] = WAYS[layer.body.direction]
  const along = dx * x + dy * y
  if (along) return { ...layer, body: { ...layer.body, pxPerSec: whole(layer.body.pxPerSec + along * (big ? 8 : 1), LIMITS.pxPerSec) } }
  const direction = (Object.keys(WAYS) as ScrollDirection[]).find((key) => WAYS[key][0] === dx && WAYS[key][1] === dy)
  return direction ? { ...layer, body: { ...layer.body, direction } } : layer
}

export function setPattern(layer: LoopLayer, width: number, height: number): LoopLayer {
  if (layer.body.kind !== 'scroll') return layer
  return { ...layer, body: { ...layer.body, patternWidth: whole(width, LIMITS.pattern), patternHeight: whole(height, LIMITS.pattern) } }
}

export interface LayerSize { id: string; width: number; height: number }

const stretched = new WeakMap<Rgba, Rgba>()
/** 저장할 때와 같은 가까운 칸 늘이기. 끄는 동안의 미리 보기에만 씁니다. */
function stretch(from: Rgba, width: number, height: number): Rgba {
  const known = stretched.get(from)
  if (known?.width === width && known.height === height) return known
  const out = blankRgba(width, height)
  const near = (at: number, size: number, length: number): number => Math.round(clamp((at + 0.5) * length / size - 0.5, 0, length - 1))
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (near(y, height, from.height) * from.width + near(x, width, from.width)) * 4
    out.data.set(from.data.subarray(at, at + 4), (y * width + x) * 4)
  }
  stretched.set(from, out)
  return out
}

/** 너비와 높이를 끄는 동안의 문서와 그림. */
export function resizedPreview(doc: LayeredDoc, sources: SampleSources, { id, width, height }: LayerSize): { doc: LayeredDoc; sources: SampleSources } {
  const layer = doc.layers.find((item) => item.id === id)
  if (!layer || layer.body.kind === 'values') return { doc, sources }
  const { body } = layer
  const images = body.kind === 'still' ? [body.image] : body.kind === 'frames' ? body.cuts.map(({ image }) => image) : [body.mask]
  const own = new Set(images.flatMap((image) => image ? [image.hash] : []))
  return {
    doc: patchLayer(doc, id, (item) => ({ ...item, body: { ...body, width, height } })),
    sources: { ...sources, picture: (blob) => {
      const picture = sources.picture(blob)
      return picture && own.has(blob.hash) ? stretch(picture, width, height) : picture
    } }
  }
}

// ── 시간줄 ──────────────────────────────────────────────────

/** 위가 앞. 캐릭터 시전 줄 아래는 캐릭터 뒤. */
export function layerRowOrder(doc: LayeredDoc): string[] {
  const ids = (behind: boolean): string[] => doc.layers.filter(({ play }) => !!play?.behind === behind).map(({ id }) => id)
  return [...ids(false), CAST_ROW, ...ids(true)]
}

export function reorderEffectLayers(doc: LayeredDoc, rows: readonly string[]): LayeredDoc {
  const cast = rows.indexOf(CAST_ROW)
  return { ...doc, layers: rows.flatMap((id, i) => {
    const layer = doc.layers.find((item) => item.id === id)
    return layer ? [layer.play ? { ...layer, play: { ...layer.play, behind: i > cast } } : layer] : []
  }) }
}

export const shownLife = (layer: LoopLayer, castMs: number): number => Math.ceil(effectLayerLife(layer, castMs)) || LIMITS.lastsMs.min

/** 「한 번」으로 바꾸면 보이는 시간. 값 레이어는 한 번 뿜은 것의 수명입니다. */
function onceLife(layer: LoopLayer, castMs: number): number {
  const once = setPlay({ version: 1, canvas: { width: 1, height: 1 }, layers: [layer] }, layer.id, { lasts: 'once' }, '').doc.layers[0]
  return shownLife(once, castMs)
}

/** 막대 끝을 놓은 자리: 시전 끝이면 시전 동안, 한 바퀴 끝이면 한 번, 그 밖은 정한 시간. */
export function lastsAt(layer: LoopLayer, durationMs: number, castMs: number): EffectLasts {
  if (durationMs === castMs - (layer.play?.delayMs ?? 0)) return 'cast'
  return durationMs === onceLife(layer, castMs) ? 'once' : { ms: durationMs }
}

export function projectLayerTime(layer: LoopLayer & { play: EffectLayerPlay }, castMs: number, pxPerMs: number,
  handle: TimelineIntervalHandle, deltaMs: number): TimelineIntervalTime {
  const { play } = layer
  const startMs = play.delayMs
  const durationMs = shownLife(layer, castMs)
  const stops = [castMs - startMs, onceLife(layer, castMs)].filter((ms) => ms >= LIMITS.lastsMs.min)
  // 정한 시간이 시전 끝이나 한 바퀴 끝과 같은 길이여도, 끌어서 그 자리에 놓으면 반복이 바뀝니다.
  const fixed = typeof play.lasts === 'object'
  if (!deltaMs) return handle === 'end' && fixed && stops.includes(durationMs)
    ? { startMs, durationMs, requestedDurationMs: durationMs, changed: true } : { startMs, durationMs }
  if (handle === 'move') {
    const delayMs = clamp(startMs + deltaMs, LIMITS.delayMs.min, LIMITS.delayMs.max)
    return { startMs: delayMs, durationMs: shownLife({ ...layer, play: { ...play, delayMs } }, castMs) }
  }
  const wanted = clamp(durationMs + deltaMs, LIMITS.lastsMs.min, LIMITS.lastsMs.max)
  const stop = stops.find((ms) => Math.abs(ms - wanted) * pxPerMs < 6)
  // 붙은 동안에는 붙은 자리를 보이고, 놓으면 돌던 바퀴를 마칠 때까지 늘어납니다.
  if (stop !== undefined) return { startMs, durationMs: stop, requestedDurationMs: stop, changed: fixed }
  return { startMs, durationMs: shownLife({ ...layer, play: { ...play, lasts: { ms: wanted } } }, castMs), requestedDurationMs: wanted }
}

/** 시간줄에 「한 바퀴」 줄이 있는 레이어: 도는 것이 있을 때만. */
export function hasLoopLane(layer: LoopLayer): boolean {
  const { body } = layer
  if (body.kind === 'values') return layer.play?.lasts !== 'once'
  return body.kind === 'scroll' || body.kind === 'frames' && body.cuts.length > 0
}

/** 한 바퀴에서 끄는 것. `ms`는 레이어 시작부터의 시간. */
export interface LoopMark {
  key: string; label: string; ms: number; text: string; set: (ms: number, free: boolean) => LoopLayer; nudge: (by: number) => LoopLayer
  /** 눌러 적는 값. */
  number: Omit<TagNumber, 'save'> & { set: (value: number) => LoopLayer }
}

export function loopMarks(layer: LoopLayer): LoopMark[] {
  const { body, speed } = layer
  const base = baseLoopMs(body)
  const snap = (ms: number, free: boolean): number => free ? Math.round(ms) : Math.round(ms / 10) * 10
  const marks: LoopMark[] = []
  let from = 0
  if (body.kind === 'frames') body.cuts.forEach(({ durationMs }, index) => {
    const start = from
    from += durationMs
    const set = (ms: number): LoopLayer => ({ ...layer, body: { ...body, cuts: body.cuts.map((cut, i) => i === index
      ? { ...cut, durationMs: clamp(ms, LIMITS.durationMin, LIMITS.durationMax) } : cut) } })
    marks.push({ key: `cut-${index + 1}`, label: `컷 ${index + 1} 시간`, ms: from / speed, text: `${durationMs}ms`, number: { unit: 'ms', value: durationMs, min: LIMITS.durationMin, max: LIMITS.durationMax, set: (value) => set(Math.round(value)) },
      set: (ms, free) => set(snap(ms * speed - start, free)), nudge: (by) => set(durationMs + by * 10) })
  })
  if (body.kind === 'values') {
    const set = (everyMs: number): LoopLayer => ({ ...layer, body: { ...body, everyMs: clamp(everyMs, LIMITS.everyMs.min, LIMITS.everyMs.max) } })
    marks.push({ key: 'every', label: '뿜는 간격', ms: body.everyMs / speed, text: `${body.everyMs}ms`, number: { unit: 'ms', value: body.everyMs, ...LIMITS.everyMs, set: (value) => set(Math.round(value)) },
      set: (ms, free) => set(snap(ms * speed, free)), nudge: (by) => set(body.everyMs + by * 10) })
  }
  const setSpeed = (next: number): LoopLayer =>
    ({ ...layer, speed: Number(clamp(Math.round(next * 10) / 10, LIMITS.speed.min, LIMITS.speed.max).toFixed(1)) })
  marks.push({ key: 'speed', label: '재생 배속', ms: base / speed, text: `${speed}배`, number: { unit: '배', value: speed, ...LIMITS.speed, step: 0.1, set: (value) => ({ ...layer, speed: value }) },
    set: (ms) => setSpeed(base / Math.max(1, ms)), nudge: (by) => setSpeed(speed - by * 0.1) })
  if (layer.play?.lasts !== 'once') {
    const last = Math.max(0, Math.ceil(base) - 1)
    const set = (phaseMs: number): LoopLayer => ({ ...layer, phaseMs: clamp(phaseMs, 0, last) })
    // 컷이 시작하는 시각에 붙습니다.
    const stops = body.kind === 'frames' ? body.cuts.map((_, i) => body.cuts.slice(0, i).reduce((sum, cut) => sum + cut.durationMs, 0)) : []
    const phase = base > 0 ? layer.phaseMs % base : 0
    marks.push({ key: 'phase', label: '시작 어긋남', ms: phase / speed, text: `${Math.round(phase)}ms`,
      number: { unit: 'ms', value: Math.round(layer.phaseMs), min: 0, max: Math.max(Math.round(layer.phaseMs), last), set: (value) => ({ ...layer, phaseMs: Math.round(value) }) },
      set: (ms, free) => set((free ? undefined : stops.find((stop) => Math.abs(stop - ms * speed) < 15)) ?? snap(ms * speed, free)),
      nudge: (by) => set(Math.round(phase) + by * 10) })
  }
  return marks
}
