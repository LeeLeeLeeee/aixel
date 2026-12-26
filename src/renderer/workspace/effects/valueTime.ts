import { materialLife } from '../../../shared/effects/draw'
import { PARAM_SPECS, parameterBounds } from '../../../shared/effects/params'
import { STROKE_LIMITS } from '../../../shared/effects/stroke'
import type { EffectLayer } from '../../../shared/effects/types'
import type { TimelineInterval } from '../timeline/types'
import type { TagNumber } from './placeTags'
import { clamp, parameter, setParam, withParam } from './valueHandleModel'

export const CHARACTER_ROW = 'character'
const DELAY_MAX = 6000

export function assignLayerOrder(layers: EffectLayer[]): EffectLayer[] {
  return layers.map((layer, i) => ({ ...layer, order: layer.order < 0 ? i - layers.length : i }))
}

/** 시간줄의 줄 차례: 위가 앞이고, 캐릭터 줄보다 아래면 캐릭터 뒤입니다. `layers`는 뒤에서 앞 차례. */
export function valueRowOrder(layers: readonly EffectLayer[]): string[] {
  const ids = (behind: boolean): string[] => layers.filter(({ order }) => order < 0 === behind).map(({ id }) => id).reverse()
  return [...ids(false), CHARACTER_ROW, ...ids(true)]
}

export function reorderValueLayers(layers: readonly EffectLayer[], rows: readonly string[]): EffectLayer[] {
  const character = rows.indexOf(CHARACTER_ROW)
  return assignLayerOrder([...rows].reverse().flatMap((id) => {
    const layer = layers.find((item) => item.id === id)
    return layer ? [{ ...layer, order: rows.indexOf(id) > character ? -1 : 0 }] : []
  }))
}

/** 이펙트 전체가 한눈에 들어오는 가장 큰 눈금. 컷 단추에 글이 들어갈 만큼은 넓힙니다. */
export function timeScale(totalMs: number, shortestMs = Infinity): { pxPerMs: number; tickMs: number } {
  const steps = [3, 2, 1.5, 1, 0.75, 0.5, 0.25, 0.125]
  const fit = steps.find((px) => px * totalMs <= 800) ?? 0.125
  const pxPerMs = Math.min(3, Math.max(fit, [...steps].reverse().find((px) => px * shortestMs >= 34) ?? 0))
  return { pxPerMs, tickMs: [20, 50, 100, 200, 500, 1000].find((ms) => ms * pxPerMs >= 60) ?? 2000 }
}

/** 10ms씩 움직이다가, 다른 레이어의 시작이나 끝이 6px 안에 오면 붙습니다. */
function near(ms: number, edges: readonly number[], pxPerMs: number): number | null {
  let best: number | null = null
  for (const edge of edges) if (Math.abs(edge - ms) * pxPerMs < 6 && (best === null || Math.abs(edge - ms) < Math.abs(best - ms))) best = edge
  return best
}

export function setLife(layer: EffectLayer, ms: number): EffectLayer {
  if (layer.style === 'stroke') {
    return { ...layer, params: { ...layer.params, lifeMs: clamp(Math.round(ms), layer.params.drawMs, STROKE_LIMITS.lifeMs.max) } }
  }
  const spec = PARAM_SPECS[layer.style].find(({ key }) => key === 'lifeMs')
  return spec ? setParam(layer, spec, ms) : layer
}

/** 펼침 시간을 바꿔도 옅어지는 시간은 그대로 둡니다. */
export function setDraw(layer: Extract<EffectLayer, { style: 'stroke' }>, ms: number): EffectLayer {
  const fade = layer.params.lifeMs - layer.params.drawMs
  const drawMs = clamp(Math.round(ms), STROKE_LIMITS.drawMs.min, Math.min(STROKE_LIMITS.drawMs.max, STROKE_LIMITS.lifeMs.max - fade))
  return { ...layer, params: { ...layer.params, drawMs, lifeMs: drawMs + fade } }
}

export const lifeLabel = (layer: EffectLayer): string => layer.style === 'stroke' ? '옅어짐' : '수명'

export function valueInterval(layer: EffectLayer, layers: readonly EffectLayer[], pxPerMs: number): TimelineInterval {
  const startMs = layer.delayMs
  const durationMs = materialLife(layer)
  const edges = layers.flatMap((item) => item.id === layer.id ? [] : [item.delayMs, item.delayMs + materialLife(item)])
  return { id: layer.id, startMs, durationMs, edit: {
    move: true, end: true,
    project: (handle, deltaMs) => {
      // An arrow key moves 10ms: it must be able to leave a place it is stuck to.
      const snap = (ms: number): number | null => Math.abs(deltaMs) > 10 ? near(ms, edges, pxPerMs) : null
      if (!deltaMs) return { startMs, durationMs }
      if (handle === 'move') {
        const start = startMs + deltaMs
        const end = snap(start + durationMs)
        const at = snap(start) ?? (end === null ? start : end - durationMs)
        return { startMs: clamp(at, 0, Math.max(DELAY_MAX, startMs)), durationMs }
      }
      const end = startMs + durationMs + deltaMs
      return { startMs, durationMs: materialLife(setLife(layer, (snap(end) ?? end) - startMs)) }
    }
  } }
}

/** 고른 레이어의 막대 안에서 끄는 시각. `ms`는 레이어 시작부터. */
export interface TimeMark { key: string; label: string; ms: number; text: string; step: number; set: (ms: number) => EffectLayer; number: TypedNumber }
/** 눌러 적는 값. */
type TypedNumber = Omit<TagNumber, 'save'> & { set: (value: number) => EffectLayer }

/** 막대의 시작과 끝: 지연과 수명(경로 선은 옅어짐). */
export function barNumbers(layer: EffectLayer): (TypedNumber & { name: string })[] {
  const delay = { name: '지연', unit: 'ms', value: layer.delayMs, min: 0, max: Math.max(DELAY_MAX, layer.delayMs), set: (delayMs: number) => ({ ...layer, delayMs }) }
  if (layer.style === 'stroke') {
    const { drawMs, lifeMs } = layer.params
    return [delay, { name: '옅어짐', unit: 'ms', value: lifeMs - drawMs, min: 0, max: STROKE_LIMITS.lifeMs.max - drawMs, set: (fade) => withParam(layer, 'lifeMs', drawMs + fade) }]
  }
  const spec = PARAM_SPECS[layer.style].find(({ key }) => key === 'lifeMs')
  return spec ? [delay, { name: spec.label, unit: 'ms', value: layer.params.lifeMs, ...parameterBounds(layer, spec), step: spec.step, set: (value) => withParam(layer, 'lifeMs', value) }] : [delay]
}

export function timeMarks(layer: EffectLayer): TimeMark[] {
  const mark = (key: string): TimeMark[] => {
    const spec = PARAM_SPECS[layer.style].find((item) => item.key === key)
    if (!spec) return []
    const value = parameter(layer, key)
    return [{ key, label: spec.label, ms: value, text: `${value}ms`, step: Math.max(5, spec.step === 1 ? 10 : spec.step), set: (ms) => setParam(layer, spec, ms),
      number: { unit: spec.unit, value, ...parameterBounds(layer, spec), step: spec.step, set: (next) => withParam(layer, key, next) } }]
  }
  switch (layer.style) {
    case 'slash': {
      const spec = PARAM_SPECS.slash.find(({ key }) => key === 'sweep')!
      const { sweep, lifeMs } = layer.params
      const step = lifeMs * spec.step / 100
      return [{ key: 'sweep', label: spec.label, ms: lifeMs * sweep / 100, text: `${sweep}%`, step,
        set: (ms) => setParam(layer, spec, Math.round(ms / step) * spec.step),
        number: { unit: '%', value: sweep, ...parameterBounds(layer, spec), step: spec.step, set: (next) => withParam(layer, 'sweep', next) } }]
    }
    case 'orb': return mark('pulseMs')
    case 'trail': return mark('gapMs')
    case 'stroke': return [...mark('tailMs'), ...(layer.trace.kind === 'shape' ? [{ key: 'drawMs', label: '펼침 시간', ms: layer.params.drawMs,
      text: `${layer.params.drawMs}ms`, step: 10, set: (ms: number) => setDraw(layer, ms),
      number: { unit: 'ms', value: layer.params.drawMs, min: STROKE_LIMITS.drawMs.min, set: (ms: number) => setDraw(layer, ms),
        max: Math.min(STROKE_LIMITS.drawMs.max, STROKE_LIMITS.lifeMs.max - layer.params.lifeMs + layer.params.drawMs) } }] : [])]
    default: return []
  }
}
