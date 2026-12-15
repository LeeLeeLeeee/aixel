import { PARAM_SPECS, START_SHAPES } from './params'
import { readStroke } from './stroke'
import { EFFECT_PALETTES, type EffectBody, type EffectColor, type EffectFile, type EffectLayer, type EffectPalettes, type ProceduralStyle } from './types'

const HEX = /^#[0-9a-f]{6}$/
export const EFFECT_ID_PATTERN = /^[a-z][a-z0-9-]{0,47}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

class FieldReader {
  readonly source: Record<string, unknown>

  constructor(raw: unknown, readonly problems: string[] = [], private readonly path = '') {
    this.source = isRecord(raw) ? raw : {}
  }

  protected fail(key: string, reason: string): void {
    this.problems.push(`${this.path}${key}: ${reason}`)
  }

  str(key: string, { max, pattern, label }: { max?: number; pattern?: RegExp; label?: string } = {}): string {
    const value = this.source[key]
    if (typeof value === 'string' && (max === undefined || value.length <= max) && (!pattern || pattern.test(value))) return value
    this.fail(key, label ?? (max === undefined ? '올바른 문자열이어야 합니다' : `${max}자 이하여야 합니다`))
    return pattern ? 'invalid' : ''
  }

  int(key: string, min: number, max: number, label = `${min}–${max} 정수여야 합니다`): number {
    const value = this.source[key]
    if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) return value
    this.fail(key, label)
    return min
  }

  num(key: string, min: number, max: number, label = `${min}–${max} 숫자여야 합니다`): number {
    const value = this.source[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max) return value
    this.fail(key, label)
    return min
  }

  oneOf<T extends string>(key: string, values: readonly T[], label = `${values.join(' / ')} 중 하나여야 합니다`): T {
    const found = values.find((option) => option === this.source[key])
    if (found !== undefined) return found
    this.fail(key, label)
    return values[0]
  }
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; problems: string[] }

class Reader extends FieldReader {
  constructor(source: unknown, where: string) { super(source, undefined, where) }
  text(key: string, min: number, max: number, count = (value: string) => value.length): string {
    const value = this.source[key]
    if (typeof value !== 'string' || count(value.trim()) < min || count(value) > max) { this.fail(key, `${min}–${max}자 글자여야 합니다`); return '' }
    return value
  }
  color(key: string): string {
    const value = this.source[key]
    if (typeof value !== 'string' || !HEX.test(value)) { this.fail(key, '#rrggbb 색이어야 합니다'); return '#ffffff' }
    return value
  }
  id(key: string): string {
    return this.str(key, { pattern: EFFECT_ID_PATTERN, label: '영문 소문자·숫자·- ID여야 합니다' })
  }
  record(key: string): Record<string, unknown> {
    const value = this.source[key]
    if (!isRecord(value)) { this.fail(key, '객체여야 합니다'); return {} }
    return value
  }
  list(key: string, max: number): unknown[] {
    const value = this.source[key]
    if (!Array.isArray(value) || value.length > max) { this.fail(key, `최대 ${max}개 목록이어야 합니다`); return [] }
    return value
  }
}

export function readParams(style: ProceduralStyle, source: Record<string, unknown>, out: string[]): EffectBody {
  const r = new Reader(source, 'params.')
  const nums = Object.fromEntries(PARAM_SPECS[style].map((spec) => [spec.key, r.int(spec.key, spec.min, spec.max)]))
  let body: EffectBody
  if (style === 'ring') {
    body = { style, params: { color: r.color('color'), lifeMs: nums.lifeMs, startRadius: nums.startRadius, endRadius: nums.endRadius, thickness: nums.thickness, squash: nums.squash } }
    if (nums.startRadius >= nums.endRadius) r.problems.push('params: 시작 크기는 끝 크기보다 작아야 합니다')
  } else if (style === 'dust') {
    body = { style, params: { color: r.color('color'), lifeMs: nums.lifeMs, count: nums.count, spread: nums.spread, rise: nums.rise, size: nums.size } }
  } else if (style === 'sparks') {
    const colors = r.list('colors', 4)
    if (colors.length === 0 || !colors.every((c) => typeof c === 'string' && HEX.test(c))) r.problems.push('params.colors: #rrggbb 색 1–4개여야 합니다')
    body = { style, params: { colorSource: r.oneOf('colorSource', ['fixed', 'target'] as const), colors: colors.filter((c): c is string => typeof c === 'string'),
      lifeMs: nums.lifeMs, count: nums.count, speed: nums.speed, gravity: nums.gravity, spreadDeg: nums.spreadDeg, size: nums.size, shape: r.oneOf('shape', ['square', 'star'] as const) } }
  } else if (style === 'slash') {
    body = { style, params: { color: r.color('color'), lifeMs: nums.lifeMs, radius: nums.radius, thickness: nums.thickness, fromDeg: nums.fromDeg, toDeg: nums.toDeg, sweep: nums.sweep, squash: nums.squash } }
    if (nums.fromDeg === nums.toDeg) r.problems.push('params: 시작 각도와 끝 각도가 달라야 합니다')
  } else if (style === 'lines') {
    body = { style, params: { color: r.color('color'), lifeMs: nums.lifeMs, count: nums.count, inner: nums.inner, length: nums.length, speed: nums.speed, spreadDeg: nums.spreadDeg } }
  } else if (style === 'orb') {
    body = { style, params: { color: r.color('color'), core: r.color('core'), lifeMs: nums.lifeMs, radius: nums.radius, pulse: nums.pulse, pulseMs: nums.pulseMs } }
  } else if (style === 'streak') {
    body = { style, params: { color: r.color('color'), lifeMs: nums.lifeMs, length: nums.length, thickness: nums.thickness, fade: nums.fade } }
  } else {
    body = { style, params: { lifeMs: nums.lifeMs, count: nums.count, gapMs: nums.gapMs, alpha: nums.alpha, tint: r.color('tint'), tintAmount: nums.tintAmount } }
  }
  out.push(...r.problems)
  return body
}

function checkTimes(points: readonly { t: number }[], label: string, problems: string[]): void {
  if (points[0]?.t !== 0 || points.at(-1)?.t !== 1 || points.some(({ t }, index) => index > 0 && t <= points[index - 1].t)) {
    problems.push(`${label}: 시간은 0에서 1까지 순서대로 늘어나야 합니다`)
  }
}

function readEffectLayer(value: unknown, index: number, out: string[]): EffectLayer {
  const source = isRecord(value) ? value : {}
  const r = new Reader(source, '')
  const style = r.oneOf('style', [...START_SHAPES, 'trail', 'stroke'] as const)
  const body = style === 'stroke' ? readStroke(source, r.problems) : readParams(style, r.record('params'), r.problems)
  if (source.trigger !== undefined && source.trigger !== 'inherit') r.problems.push('trigger: inherit여야 합니다')
  if (source.hidden !== undefined && typeof source.hidden !== 'boolean') r.problems.push('hidden: 참/거짓이어야 합니다')
  const layer: EffectLayer = {
    ...body, id: r.id('id'), trigger: 'inherit', delayMs: r.int('delayMs', 0, Number.MAX_SAFE_INTEGER),
    follow: r.oneOf('follow', ['world', 'anchor'] as const),
    ...(source.hidden === true ? { hidden: true } : {}),
    order: r.int('order', -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
    offsetX: r.num('offsetX', -Infinity, Infinity), offsetY: r.num('offsetY', -Infinity, Infinity),
    scale: r.num('scale', Number.MIN_VALUE, Infinity)
  }
  if (source.curves !== undefined) {
    const curves = r.record('curves')
    layer.curves = {}
    for (const property of ['size', 'opacity'] as const) {
      if (curves[property] === undefined) continue
      const key = `curves.${property}`
      const raw = curves[property]
      if (!Array.isArray(raw) || raw.length !== 3) { r.problems.push(`${key}: 점 3개가 필요합니다`); continue }
      const points = raw.map((point, i) => {
        const reader = new Reader(isRecord(point) ? point : {}, `${key}[${i}].`)
        const result = { t: reader.num('t', 0, 1), value: reader.num('value', 0, property === 'opacity' ? 1 : Infinity) }
        r.problems.push(...reader.problems)
        return result
      })
      checkTimes(points, key, r.problems)
      layer.curves[property] = points
    }
  }
  if (source.colorRamp !== undefined) {
    layer.colorRamp = r.list('colorRamp', Infinity).map((stop, i) => {
      const reader = new Reader(isRecord(stop) ? stop : {}, `colorRamp[${i}].`)
      const t = reader.num('t', 0, 1)
      let color: EffectColor
      if (isRecord(stop) && isRecord(stop.color)) {
        const slot = new Reader(stop.color, `colorRamp[${i}].color.`)
        color = { palette: slot.oneOf('palette', EFFECT_PALETTES), index: slot.int('index', 0, Number.MAX_SAFE_INTEGER) }
        r.problems.push(...slot.problems)
      } else color = reader.color('color')
      r.problems.push(...reader.problems)
      return { t, color }
    })
    checkTimes(layer.colorRamp, 'colorRamp', r.problems)
  }
  out.push(...r.problems.map((problem) => `layers[${index}].${problem}`))
  return layer
}

export function resolveEffectColor(color: EffectColor, palettes: EffectPalettes): string | null {
  const hex = typeof color === 'string' ? color : palettes[color.palette]?.[color.index]
  return hex && HEX.test(hex) ? hex : null
}

export function effectPaletteProblems(effect: EffectFile, palettes: EffectPalettes): string[] {
  return effect.layers.flatMap((layer) => layer.hidden ? [] : (layer.colorRamp ?? []).flatMap(({ color }) =>
    typeof color !== 'string' && !resolveEffectColor(color, palettes)
      ? [`${layer.id}: 게임 팔레트 ${color.index + 1}번 색이 없습니다`] : []))
}

export function parseEffect(value: unknown, { allowEmpty = false }: { allowEmpty?: boolean } = {}): Parsed<EffectFile> {
  if (!isRecord(value)) return { ok: false, problems: ['JSON 객체가 아닙니다'] }
  const r = new Reader(value, '')
  if (value.version !== 2) r.problems.push('version: 2여야 합니다')
  const id = r.id('id')
  const name = r.text('name', 1, 40, (text) => [...text].length)
  const description = typeof value.description === 'string' ? r.text('description', 0, 300, (text) => [...text].length) : ''
  const seed = value.seed === undefined ? undefined : r.int('seed', 0, 0xffffffff)
  const layers = r.list('layers', Infinity).map((layer, index) => readEffectLayer(layer, index, r.problems))
  if (!allowEmpty && !layers.length) r.problems.push('layers: 층이 하나 이상 필요합니다')
  if (new Set(layers.map((layer) => layer.id)).size !== layers.length) r.problems.push('layers: 층 ID가 겹칩니다')
  if (r.problems.length) return { ok: false, problems: r.problems }
  return { ok: true, value: { version: 2, id, name, description, layers, ...(seed === undefined ? {} : { seed }) } }
}
