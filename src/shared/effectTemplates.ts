/**
 * M33c 스킬 그림 묶음 템플릿 4종(불덩이, 베기, 회복, 폭발)과 색 변형(설계 2-2절). 값은 모두 `PARAM_SPECS` 범위 안입니다.
 * 템플릿을 고르면 단계마다 값 이펙트 하나(판 1)와 묶음 하나가 만들어집니다.
 */
import type { ColorPreset, ColorSwap, SetPhase, SetTemplateId } from './effectSets'
import { newEffectLayer, TEMPLATES } from './effects/params'
import type { EffectBody, EffectFile, EffectLayer, ProceduralStyle } from './effects/types'

type LayerSpec = { [S in ProceduralStyle]: { style: S; params?: Partial<Extract<EffectBody, { style: S }>['params']>; at?: Partial<Pick<EffectLayer, 'delayMs' | 'order' | 'offsetX' | 'offsetY' | 'scale' | 'follow'>> } }[ProceduralStyle]

interface PhaseTemplate {
  name: string
  layers: LayerSpec[]
}

export interface SetTemplate {
  id: SetTemplateId
  /** 「만들어질 것」 한 줄에 쓰는 단계별 이펙트. 비운 단계는 없음. */
  phases: Partial<Record<SetPhase, PhaseTemplate>>
  /** 이어 보기 기본값: 비행 거리(그림 칸)와 시간. 날아감이 없으면 대상까지 거리만. */
  distance: number
  travelMs: number
}

export const SET_TEMPLATE_DATA: Readonly<Record<SetTemplateId, SetTemplate>> = {
  fireball: {
    id: 'fireball', distance: 96, travelMs: 600,
    phases: {
      cast: { name: '시전 불꽃', layers: [
        { style: 'ring', params: { color: '#ffb347', lifeMs: 200, startRadius: 1, endRadius: 8, thickness: 1 } },
        { style: 'sparks', params: { colors: ['#ffb347', '#ff6a1a'], lifeMs: 300, count: 10, speed: 60, gravity: 0, spreadDeg: 360 }, at: { delayMs: 20 } }
      ] },
      travel: { name: '불덩이 몸통', layers: [
        { style: 'streak', params: { color: '#ff9a3c', length: 16, thickness: 2, fade: 80 }, at: { order: -1, follow: 'anchor' } },
        { style: 'orb', params: { color: '#ff7a1a', core: '#fff1c1', radius: 4, pulse: 30, pulseMs: 160 }, at: { follow: 'anchor' } }
      ] },
      hit: { name: '맞은 자리 폭발', layers: [
        { style: 'ring', params: { color: '#ffb347', lifeMs: 260, startRadius: 2, endRadius: 18, thickness: 2 } },
        { style: 'lines', params: { color: '#fff1c1', count: 8, inner: 6, length: 10, speed: 80 }, at: { delayMs: 20 } },
        { style: 'sparks', params: { colors: ['#ff7a1a', '#ffd27a'], count: 14, speed: 110, spreadDeg: 360 } }
      ] }
    }
  },
  slash: {
    id: 'slash', distance: 32, travelMs: 0,
    phases: {
      cast: { name: '휘두르기 궤적', layers: [
        { style: 'slash', params: { color: '#ffffff', radius: 22, thickness: 3, fromDeg: -70, toDeg: 70, sweep: 40 } }
      ] },
      hit: { name: '베인 자리', layers: [
        { style: 'lines', params: { color: '#ffffff', count: 6, inner: 4, length: 12, speed: 90, spreadDeg: 120 } },
        { style: 'sparks', params: { colors: ['#ffffff', '#cfe3ff'], count: 8, speed: 80, gravity: 200, spreadDeg: 140, shape: 'square' } }
      ] }
    }
  },
  heal: {
    id: 'heal', distance: 0, travelMs: 0,
    phases: {
      cast: { name: '회복 빛 모음', layers: [
        { style: 'ring', params: { color: '#9cf5a8', lifeMs: 400, startRadius: 18, endRadius: 4, thickness: 1, squash: 60 } },
        { style: 'sparks', params: { colors: ['#c8ffd0', '#ffffff'], lifeMs: 400, count: 10, speed: 30, gravity: 0, spreadDeg: 360 } }
      ] },
      hit: { name: '회복 반짝임', layers: [
        { style: 'dust', params: { color: '#9cf5a8', lifeMs: 600, count: 8, spread: 14, rise: 20, size: 2 } },
        { style: 'sparks', params: { colors: ['#e8fff0', '#7ee08f'], lifeMs: 700, count: 12, speed: 40, gravity: 0, spreadDeg: 90 }, at: { offsetY: -8 } }
      ] },
      end: { name: '빛 흩어짐', layers: [
        { style: 'ring', params: { color: '#c8ffd0', lifeMs: 300, startRadius: 4, endRadius: 16, thickness: 1, squash: 60 } }
      ] }
    }
  },
  blast: {
    id: 'blast', distance: 64, travelMs: 0,
    phases: {
      cast: { name: '모으는 빛', layers: [
        { style: 'sparks', params: { colors: ['#ffe08a', '#ffffff'], lifeMs: 260, count: 8, speed: 40, gravity: 0, spreadDeg: 360 } }
      ] },
      hit: { name: '큰 폭발', layers: [
        { style: 'ring', params: { color: '#ffd27a', lifeMs: 320, startRadius: 4, endRadius: 32, thickness: 3, squash: 70 } },
        { style: 'lines', params: { color: '#fff4d6', count: 12, inner: 10, length: 16, speed: 120 }, at: { delayMs: 20 } },
        { style: 'dust', params: { color: '#8a7f74', lifeMs: 700, count: 10, spread: 30, rise: 10, size: 3 }, at: { order: -1 } },
        { style: 'sparks', params: { colors: ['#ff8a2a', '#ffd27a'], lifeMs: 500, count: 20, speed: 160, spreadDeg: 360, size: 2, shape: 'square' } }
      ] },
      end: { name: '연기', layers: [
        { style: 'dust', params: { color: '#6f6a66', lifeMs: 800, count: 8, spread: 24, rise: 16, size: 3 } }
      ] }
    }
  },
  empty: { id: 'empty', distance: 64, travelMs: 0, phases: {} }
}

function layerOf(spec: LayerSpec, index: number): EffectLayer {
  const start = TEMPLATES[spec.style]
  const body = { style: spec.style, params: { ...start.params, ...spec.params } } as EffectBody
  return { ...newEffectLayer(`layer-${index + 1}`, body), ...spec.at }
}

/** The value document of one template phase. `id` is a placeholder; the new asset gives its own. */
export function templateEffect(template: SetTemplateId, phase: SetPhase): EffectFile | null {
  const spec = SET_TEMPLATE_DATA[template].phases[phase]
  if (!spec) return null
  return { version: 2, id: 'template', name: spec.name, description: '', layers: spec.layers.map(layerOf) }
}

/** 「만들어질 것」: 단계마다 만들 이펙트 이름. */
export function templateSummary(template: SetTemplateId): { phase: SetPhase; name: string }[] {
  return (['cast', 'travel', 'hit', 'end'] as const).flatMap((phase) => {
    const spec = SET_TEMPLATE_DATA[template].phases[phase]
    return spec ? [{ phase, name: phase === 'travel' && spec.layers.some((l) => l.style === 'streak') ? `${spec.name}(꼬리 포함)` : spec.name }] : []
  })
}

// ── 색 변형 ─────────────────────────────────────────────────

const PRESET_HUE: Readonly<Record<ColorPreset, number>> = { ice: 205, poison: 110, lightning: 52, fire: 24 }

type Hsl = { h: number; s: number; l: number }

function toHsl(hex: string): Hsl {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) return { h: 0, s: 0, l }
  const s = d / (1 - Math.abs(2 * l - 1))
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return { h: (h * 60 + 360) % 360, s, l }
}

function toHex({ h, s, l }: Hsl): string {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]
  return '#' + [r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('')
}

function visitFixedColors(layer: EffectLayer, visit: (color: string) => string | void): void {
  const fixed = (color: string, set: (next: string) => void): void => {
    const next = visit(color)
    if (next !== undefined) set(next)
  }
  const { params } = layer
  if ('color' in params && typeof params.color === 'string') fixed(params.color, (next) => { params.color = next })
  if ('core' in params && typeof params.core === 'string') fixed(params.core, (next) => { params.core = next })
  if ('tint' in params && typeof params.tint === 'string') fixed(params.tint, (next) => { params.tint = next })
  if ('colors' in params && Array.isArray(params.colors)) {
    for (const [index, color] of params.colors.entries()) {
      if (typeof color === 'string') fixed(color, (next) => { params.colors[index] = next })
    }
  }
  for (const stop of layer.colorRamp ?? []) {
    if (typeof stop.color === 'string') fixed(stop.color, (next) => { stop.color = next })
  }
}

/** Every fixed colour the file uses (game palette slots are not listed: they follow the game palette). */
export function effectColors(file: EffectFile): string[] {
  const out = new Set<string>()
  for (const layer of file.layers) visitFixedColors(layer, (color) => { out.add(color) })
  return [...out].map((c) => c.toLowerCase())
}

/** Near-grey colours (white sparks, grey smoke) keep their colour under a preset. */
const GREY = 0.12

/** The colour map a swap gives for these colours: a preset moves the hues together onto the preset's hue. */
export function swapMap(colors: readonly string[], swap: ColorSwap): Record<string, string> {
  if (swap.kind === 'map') return Object.fromEntries(Object.entries(swap.map).map(([a, b]) => [a.toLowerCase(), b.toLowerCase()]))
  const hue = PRESET_HUE[swap.preset]
  if (hue === undefined) return {}
  const chromatic = colors.map(toHsl).filter((c) => c.s >= GREY)
  if (!chromatic.length) return {}
  // Circular mean of the hues: the set's main hue moves onto the preset's, the others keep their distance from it.
  const x = chromatic.reduce((sum, c) => sum + Math.cos((c.h * Math.PI) / 180) * c.s, 0)
  const y = chromatic.reduce((sum, c) => sum + Math.sin((c.h * Math.PI) / 180) * c.s, 0)
  const mean = (Math.atan2(y, x) * 180) / Math.PI
  const turn = hue - mean
  return Object.fromEntries(colors.flatMap((hex) => {
    const c = toHsl(hex)
    return c.s < GREY ? [] : [[hex, toHex({ ...c, h: (((c.h + turn) % 360) + 360) % 360 })]]
  }))
}

/** A copy of the file with its fixed colours mapped. The original is not changed. */
export function recolorEffect(file: EffectFile, map: Readonly<Record<string, string>>): EffectFile {
  const copy = structuredClone(file)
  for (const layer of copy.layers) visitFixedColors(layer, (color) => map[color.toLowerCase()])
  return copy
}
