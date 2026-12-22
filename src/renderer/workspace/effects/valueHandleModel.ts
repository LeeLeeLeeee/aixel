import { PARAM_SPECS, parameterBounds, type NumSpec } from '../../../shared/effects/params'
import type { EffectLayer } from '../../../shared/effects/types'

/** 값 레이어에서 그림 위로 끌 수 있는 것. 자리와 움직임은 무대 px이고, 오른쪽을 볼 때 기준입니다. */
export interface ValueHandle {
  key: string
  label: string
  x: number
  y: number
  cursor: string
  text: string
  project: (dx: number, dy: number, alt: boolean) => EffectLayer
  nudge: (dx: number, dy: number, big: boolean) => EffectLayer
}

const TURNED = ['startRadius', 'endRadius', 'radius', 'thickness', 'width', 'fromDeg', 'toDeg', 'spreadDeg']
const LIMITS = { offset: { min: -128, max: 128 }, scale: { min: 0.05, max: 4 } }

export function parameter(layer: EffectLayer, key: string): number {
  return Number(Object.entries(layer.params).find(([name]) => name === key)?.[1])
}
export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))
const bounded = (value: number, min: number, max: number): number => clamp(Math.round(value), min, max)
const to = (value: number, step: number): number => Number((Math.round(value / step) * step).toFixed(2))
export const withParam = (layer: EffectLayer, key: string, value: number): EffectLayer =>
  ({ ...layer, params: { ...layer.params, [key]: value } } as EffectLayer)

export function setParam(layer: EffectLayer, spec: NumSpec, value: number): EffectLayer {
  const { min, max } = parameterBounds(layer, spec)
  return withParam(layer, spec.key, bounded(value, min, max))
}

/** 가운데쯤 튀는 파편 하나가 지나는 길: 중력은 이 길의 끝을 끌어 바꿉니다. */
const FLY = { angle: (-62 * Math.PI) / 180, speed: 0.8, life: 0.8 }
export function sparkPath(layer: Extract<EffectLayer, { style: 'sparks' }>, part = 1): { x: number; y: number; seconds: number } {
  const { speed, gravity, lifeMs } = layer.params
  const seconds = (lifeMs / 1000) * FLY.life * part
  return { x: Math.cos(FLY.angle) * speed * FLY.speed * seconds,
    y: Math.sin(FLY.angle) * speed * FLY.speed * seconds + 0.5 * gravity * seconds * seconds, seconds }
}

/** 배율을 곱하기 전, 그림이 가운데에서 뻗는 거리(px). */
export function valueReach(layer: EffectLayer): number {
  switch (layer.style) {
    case 'ring': return layer.params.endRadius
    case 'dust': return layer.params.spread
    case 'sparks': return 26
    case 'trail': return 14
    case 'slash': return layer.params.radius
    case 'lines': return layer.params.inner + layer.params.length
    case 'orb': return layer.params.radius + 3
    case 'streak': return layer.params.length
    case 'stroke': return Math.max(8, ...layer.trace.points.flatMap(({ x, y }) => [Math.abs(x), Math.abs(y)]))
  }
}

type Pull = { key: string; x: number; y: number; along: 'x' | 'y'; value: (dx: number, dy: number) => number }
/** 숫자칸으로만 바꾸던 값의 자리(배율을 곱하기 전 px)와, 끈 거리로 정하는 새 값. */
function pulls(layer: EffectLayer): Pull[] {
  switch (layer.style) {
    case 'ring': case 'slash': {
      const { squash } = layer.params
      const reach = valueReach(layer)
      return [{ key: 'squash', x: 0, y: reach * squash / 100, along: 'y', value: (_x, y) => squash + y / reach * 100 }]
    }
    case 'dust': {
      const { spread, rise, size } = layer.params
      return [
        { key: 'spread', x: spread, y: 0, along: 'x', value: (x) => spread + x },
        { key: 'rise', x: 0, y: -rise - 2, along: 'y', value: (_x, y) => rise - y },
        { key: 'size', x: -spread * 0.6, y: -size * 2, along: 'y', value: (_x, y) => size - y / 2 }
      ]
    }
    case 'sparks': {
      const { gravity, size } = layer.params
      const end = sparkPath(layer)
      return [
        { key: 'gravity', x: end.x, y: end.y, along: 'y', value: (_x, y) => gravity + y / (0.5 * end.seconds ** 2) },
        { key: 'size', x: -end.x - size, y: end.y, along: 'x', value: (x) => size - x }
      ]
    }
    case 'lines': {
      const { inner, length } = layer.params
      return [
        { key: 'inner', x: 0, y: -inner, along: 'y', value: (_x, y) => inner - y },
        { key: 'length', x: 0, y: -inner - length, along: 'y', value: (_x, y) => length - y }
      ]
    }
    case 'streak': {
      const { length } = layer.params
      return [{ key: 'length', x: -length, y: 0, along: 'x', value: (x) => length - x }]
    }
    default: return []
  }
}

/** `zoom`: 이펙트 한 칸의 무대 px. */
export function valueHandles(layer: EffectLayer, zoom: number): ValueHandle[] {
  const scale = zoom * layer.scale
  const radius = layer.style === 'slash' ? layer.params.radius : 14
  const out: ValueHandle[] = [{
    key: 'position', label: '위치', x: 0, y: 0, cursor: 'move', text: `${layer.offsetX}, ${layer.offsetY}`,
    project: (dx, dy) => ({ ...layer, offsetX: bounded(layer.offsetX + dx / zoom, LIMITS.offset.min, LIMITS.offset.max),
      offsetY: bounded(layer.offsetY + dy / zoom, LIMITS.offset.min, LIMITS.offset.max) }),
    nudge: (dx, dy, big) => ({ ...layer, offsetX: bounded(layer.offsetX + dx * (big ? 8 : 1), LIMITS.offset.min, LIMITS.offset.max),
      offsetY: bounded(layer.offsetY + dy * (big ? 8 : 1), LIMITS.offset.min, LIMITS.offset.max) })
  }]
  const nudgeOf = (spec: NumSpec) => (dx: number, dy: number, big: boolean): EffectLayer =>
    setParam(layer, spec, parameter(layer, spec.key) + (dx || -dy) * spec.step * (big ? 8 : 1))
  for (const spec of PARAM_SPECS[layer.style]) {
    const { key, label, unit } = spec
    if (!TURNED.includes(key) && key !== 'speed' && key !== 'count') continue
    const size = parameter(layer, key)
    const angle = unit === '°'
    const thickness = key === 'thickness' || key === 'width'
    const start = key === 'startRadius' || key === 'fromDeg'
    const radians = (key === 'spreadDeg' ? size / 2 : size) * Math.PI / 180
    const reach = radius * scale + 18
    const x = angle ? Math.cos(radians) * reach : thickness ? -28 : (size * scale + 12) * (start ? -1 : 1)
    const y = angle ? Math.sin(radians) * reach : thickness ? -(size * scale + 12) : 0
    out.push({
      key, label, x, y, cursor: 'grab', text: `${size}${unit}`, nudge: (dx, dy, big) => nudgeOf(spec)(start && !angle ? -dx : dx, dy, big),
      project: (dx, dy) => {
        const degrees = Math.atan2(y + dy, x + dx) * 180 / Math.PI
        return setParam(layer, spec, angle ? (key === 'spreadDeg' ? Math.abs(degrees) * 2 : degrees)
          : size + (thickness ? -dy : dx * (start ? -1 : 1)) / scale)
      }
    })
  }
  for (const { key, x, y, along, value } of pulls(layer)) {
    const spec = PARAM_SPECS[layer.style].find((item) => item.key === key)
    if (!spec) continue
    out.push({
      key, label: spec.label, x: x * scale, y: y * scale, cursor: along === 'x' ? 'ew-resize' : 'ns-resize',
      text: `${parameter(layer, key)}${spec.unit}`,
      // 화살표는 손잡이가 가는 쪽: 아래로 끌어 커지는 값은 ↓로 커집니다.
      nudge: (dx, dy, big) => nudgeOf(spec)((along === 'x' ? dx : dy) * Math.sign(value(1, 1) - value(0, 0)), 0, big),
      project: (dx, dy, alt) => {
        const next = value(dx / scale, dy / scale)
        return setParam(layer, spec, alt ? next : to(next, spec.step))
      }
    })
  }
  const reach = valueReach(layer) * scale
  const resize = (value: number, step: number): EffectLayer =>
    ({ ...layer, scale: clamp(to(value, step), Math.min(LIMITS.scale.min, layer.scale), Math.max(LIMITS.scale.max, layer.scale)) })
  out.push({
    key: 'scale', label: '배율', x: reach + 14, y: -reach - 14, cursor: 'nesw-resize', text: `${layer.scale}배`,
    project: (dx, dy, alt) => resize(layer.scale * (1 + (dx - dy) / 2 / Math.max(1, reach)), alt ? 0.01 : 0.05),
    nudge: (dx, dy, big) => resize(layer.scale + (dx || -dy) * 0.05 * (big ? 8 : 1), 0.01)
  })
  return out
}
