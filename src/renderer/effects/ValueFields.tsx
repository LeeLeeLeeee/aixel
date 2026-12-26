import { Fragment, useEffect, useId, useState } from 'react'
import { STROKE_LIMITS } from '../../shared/effects/stroke'
import { PARAM_SPECS, parameterBounds, STYLE_LABEL } from '../../shared/effects/params'
import type { ColorStop, CurvePoint, EffectLayer, EffectPalettes } from '../../shared/effects/types'
import { resolveEffectColor } from '../../shared/effects/validate'
import { EffectPicture } from './EffectPicture'

export function ValueNumber({ label, unit, value, min, max, step, onValue, slider = true }: {
  label: string; unit?: string; value: number; min: number; max: number; step: number
  onValue: (value: number) => void; slider?: boolean
}): React.JSX.Element {
  const inputId = useId()
  const [typed, setTyped] = useState<string | null>(null)
  const shown = typed ?? String(value)
  function commit(text: string): void {
    setTyped(null)
    const next = Number(text)
    if (!text.trim() || !Number.isFinite(next) || next === value) return
    const clamped = Math.max(min, Math.min(max, next))
    if (clamped !== value) onValue(clamped)
  }
  return <div className="value-number">
    <label htmlFor={inputId}>{label}{unit ? <small> {unit}</small> : null}</label>
    {slider ? <input type="range" aria-label={`${label} 막대`} value={shown} min={min} max={max} step={step}
      onChange={(event) => setTyped(event.currentTarget.value)}
      onPointerUp={(event) => commit(event.currentTarget.value)}
      onKeyUp={(event) => commit(event.currentTarget.value)}
      onBlur={(event) => { if (typed !== null) commit(event.currentTarget.value) }} /> : null}
    <input id={inputId} className="input input-sm" type="number" value={shown} min={min} max={max} step={step}
      onChange={(event) => setTyped(event.currentTarget.value)} onBlur={(event) => { if (typed !== null) commit(event.currentTarget.value) }}
      onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} />
  </div>
}

function fixedColors(layer: EffectLayer): string[] {
  switch (layer.style) {
    case 'sparks': return layer.params.colors
    case 'trail': return [layer.params.tint]
    case 'orb': return [layer.params.color, layer.params.core]
    default: return [layer.params.color]
  }
}

export const startRamp = (layer: EffectLayer): ColorStop[] => [{ t: 0, color: fixedColors(layer)[0] }, { t: 1, color: '#ffffff' }]

export const FLAT: CurvePoint[] = [{ t: 0, value: 1 }, { t: 0.5, value: 1 }, { t: 1, value: 1 }]
export const CURVE_PRESETS = [
  { label: '빠르게 퍼짐', curves: { size: [{ t: 0, value: 0.4 }, { t: 0.25, value: 1.3 }, { t: 1, value: 1.6 }],
    opacity: [{ t: 0, value: 1 }, { t: 0.4, value: 0.8 }, { t: 1, value: 0 }] } },
  { label: '부드럽게 사라짐', curves: { size: FLAT, opacity: [{ t: 0, value: 1 }, { t: 0.55, value: 0.8 }, { t: 1, value: 0 }] } },
  { label: '맥동', curves: { size: [{ t: 0, value: 0.8 }, { t: 0.5, value: 1.5 }, { t: 1, value: 0.8 }], opacity: FLAT } }
]

function RampFields({ ramp, palettes, onRamp }: {
  ramp: ColorStop[]; palettes: EffectPalettes; onRamp: (ramp: ColorStop[]) => void
}): React.JSX.Element {
  const palette = palettes.game ?? []
  const change = (index: number, stop: ColorStop) => onRamp(ramp.map((other, i) => i === index ? stop : other))
  const add = (): void => {
    let widest = 1
    for (let i = 2; i < ramp.length; i++) {
      if (ramp[i].t - ramp[i - 1].t > ramp[widest].t - ramp[widest - 1].t) widest = i
    }
    const prev = ramp[widest - 1]
    const next = ramp[widest]
    const t = (prev.t + next.t) / 2
    if (t > prev.t && t < next.t) onRamp([...ramp.slice(0, widest), { t, color: prev.color }, ...ramp.slice(widest)])
  }
  return <>
    {ramp.map((stop, index) => {
      const label = `색 점 ${index + 1}`
      const interior = index > 0 && index < ramp.length - 1
      const resolved = resolveEffectColor(stop.color, palettes)
      return <div className="value-row" key={index}>
        {interior ? <ValueNumber label={`${label} 시각`} value={stop.t} min={ramp[index - 1].t} max={ramp[index + 1].t} step={0.01} slider={false}
          onValue={(t) => { if (t > ramp[index - 1].t && t < ramp[index + 1].t) change(index, { ...stop, t }) }} />
          : <span>{index === 0 ? '시작 색' : '끝 색'}</span>}
        <select aria-label={`${label} 색 출처`} className="input" value={typeof stop.color === 'string' ? 'fixed' : 'game'}
          onChange={(event) => change(index, { ...stop, color: event.target.value === 'game' ? { palette: 'game', index: 0 } : resolved ?? '#ffffff' })}>
          <option value="fixed">직접 고른 색</option>
          <option value="game" disabled={!palette.length}>게임 팔레트</option>
        </select>
        {typeof stop.color === 'string'
          ? <FixedColor label={label} value={stop.color} onColor={(color) => change(index, { ...stop, color })} />
          : <select className="input" aria-label={`${label} 팔레트 색`} value={stop.color.index}
              onChange={(event) => change(index, { ...stop, color: { palette: 'game', index: Number(event.target.value) } })}>
              {!resolved ? <option value={stop.color.index} disabled>없는 색</option> : null}
              {palette.map((color, i) => <option key={i} value={i}>{i + 1}. {color}</option>)}
            </select>}
        {interior ? <button className="btn" type="button" onClick={() => onRamp(ramp.filter((_, i) => i !== index))}>색 점 지우기</button> : null}
      </div>
    })}
    <button className="btn" type="button" onClick={add}>색 점 더하기</button>
  </>
}

/** `#rrggbb` (lower case) from typed text, with or without `#`; null while it is not a whole colour. */
export function hexColor(text: string): string | null {
  const hex = text.trim().replace(/^#/, '')
  return /^[0-9a-fA-F]{6}$/.test(hex) ? `#${hex.toLowerCase()}` : null
}

/** W65: a fixed colour as a swatch and its code, so the code can be copied or typed. A partial code waits until whole. */
function FixedColor({ label, value, onColor, caption }: {
  label: string; value: string; onColor: (color: string) => void
  /** Words shown before the swatch (the layer's own colours say 「색 1」; a ramp stop is named by its row). */
  caption?: string
}): React.JSX.Element {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return <span className="value-color">
    {caption ? <span>{caption}</span> : null}
    <input aria-label={label} type="color" value={value} onChange={(event) => onColor(event.target.value)} />
    <input aria-label={`${label} 코드`} className="input input-sm mono" size={8} maxLength={7} value={text} spellCheck={false}
      onChange={(event) => {
        setText(event.target.value)
        const color = hexColor(event.target.value)
        if (color && color !== value) onColor(color)
      }}
      onBlur={() => setText(value)} />
  </span>
}

/** 경로 선의 시간 둘. 펼침 시간을 바꿔도 옅어지는 시간은 그대로입니다. */
export function StrokeTimes({ layer, slider, onChange }: {
  layer: Extract<EffectLayer, { style: 'stroke' }>; slider: boolean; onChange: (layer: EffectLayer, reason: string) => void
}): React.JSX.Element {
  const { drawMs, lifeMs } = layer.params
  const change = (params: Partial<typeof layer.params>, reason: string): void => onChange({ ...layer, params: { ...layer.params, ...params } }, reason)
  return <>
    {layer.trace.kind === 'shape' ? <ValueNumber label="펼침 시간" unit="ms" value={drawMs}
      min={STROKE_LIMITS.drawMs.min} max={Math.min(STROKE_LIMITS.drawMs.max, STROKE_LIMITS.lifeMs.max - lifeMs + drawMs)} step={1} slider={slider}
      onValue={(next) => change({ drawMs: next, lifeMs: next + lifeMs - drawMs }, '펼침 시간 바꾸기')} />
      : <span>경로 길이 {drawMs} ms</span>}
    <ValueNumber label="옅어짐" unit="ms" value={lifeMs - drawMs}
      min={0} max={STROKE_LIMITS.lifeMs.max - drawMs} step={1} slider={slider}
      onValue={(fade) => change({ lifeMs: drawMs + fade }, '옅어짐 바꾸기')} />
  </>
}

/** M49: one part of the fields, for the layer editor's narrow column (no sliders, no size strip). Absent: all of them. */
export type ValueFieldsPart = 'numbers' | 'color' | 'curves' | 'place' | 'follow'

export function ValueFields({ layer, palettes, seed, onChange, part }: {
  layer: EffectLayer; palettes: EffectPalettes; seed?: number; onChange: (layer: EffectLayer, reason: string) => void
  part?: ValueFieldsPart
}): React.JSX.Element {
  const show = (which: ValueFieldsPart): boolean => !part || part === which
  const slider = !part
  const colors = fixedColors(layer)
  const changeParams = (values: Record<string, string | number | string[]>, reason: string) =>
    onChange({ ...layer, params: { ...layer.params, ...values } } as EffectLayer, reason)
  const changeColor = (color: string, index: number): void => {
    if (layer.style === 'sparks') changeParams({ colorSource: 'fixed', colors: colors.map((prior, i) => i === index ? color : prior) }, '파편 색 바꾸기')
    else changeParams({ [layer.style === 'trail' ? 'tint' : index ? 'core' : 'color']: color }, '색 바꾸기')
  }
  const oneLayer = [{ ...layer, delayMs: 0, offsetX: 0, offsetY: 0, hidden: undefined }]
  const curve = (property: 'size' | 'opacity') => {
    const label = property === 'size' ? '크기' : '진하기'
    const points = layer.curves?.[property]
    const change = (next?: CurvePoint[]) => onChange({ ...layer, curves: { ...layer.curves, [property]: next } }, `${label} 곡선 편집`)
    const toggle = <label><input type="checkbox" checked={!!points} onChange={(event) => change(event.target.checked ? FLAT : undefined)} /> {label} 곡선</label>
    const numbers = points ? <>
      <ValueNumber label={`${label} 가운데 점 시각`} value={points[1].t} min={0.01} max={0.99} step={0.01} slider={slider}
        onValue={(t) => change([points[0], { ...points[1], t }, points[2]])} />
      {points.map((point, i) => <ValueNumber key={i} label={`${label} ${['시작', '가운데', '끝'][i]}`} value={point.value}
        min={0} max={property === 'size' ? Math.max(4, point.value) : 1} step={0.05} slider={slider}
        onValue={(value) => change(points.map((other, index) => index === i ? { ...other, value } : other))} />)}
    </> : null
    return { toggle, numbers }
  }
  return <section aria-label="층 값">
    {part ? null : <h3>{STYLE_LABEL[layer.style]} 값</h3>}
    {show('numbers') ? <div className="value-numbers">
      {PARAM_SPECS[layer.style].map((spec) => {
        const value = Number(Object.entries(layer.params).find(([key]) => key === spec.key)?.[1])
        const { min, max } = parameterBounds(layer, spec)
        return <ValueNumber key={spec.key} label={spec.label} unit={spec.unit} step={spec.step} value={value} min={min} max={max} slider={slider}
          onValue={(next) => changeParams({ [spec.key]: next }, `${spec.label} 바꾸기`)} />
      })}
      {layer.style === 'stroke' ? <StrokeTimes layer={layer} slider={slider} onChange={onChange} /> : null}
    </div> : null}
    {show('color') ? <><div className="value-row">
      {colors.map((color, i) => <FixedColor key={i} label={`색${colors.length > 1 ? ` ${i + 1}` : ''}`} caption={`색${colors.length > 1 ? ` ${i + 1}` : ''}`} value={color}
        onColor={(next) => changeColor(next, i)} />)}
      {layer.style === 'sparks' ? <label>모양 <select className="input" value={layer.params.shape}
        onChange={(event) => changeParams({ shape: event.target.value }, '파편 모양 바꾸기')}>
        <option value="star">별</option><option value="square">네모</option>
      </select></label> : null}
      {layer.style !== 'trail' ? <label><input type="checkbox" checked={!!layer.colorRamp}
        onChange={(event) => onChange({ ...layer, colorRamp: event.target.checked ? startRamp(layer) : undefined }, '시간에 따라 바뀌는 색')} /> 시간에 따라 바뀌는 색</label> : null}
    </div>
    {layer.colorRamp ? <RampFields ramp={layer.colorRamp} palettes={palettes}
      onRamp={(colorRamp) => onChange({ ...layer, colorRamp }, '시간에 따라 바뀌는 색')} /> : null}
    </> : null}
    {show('curves') ? <>
    {part ? null : <h4>크기·진하기 곡선</h4>}
    <div className="pill-row">
      {CURVE_PRESETS.map(({ label, curves }) => <button key={label} className="pill" type="button"
        onClick={() => onChange({ ...layer, curves }, label)}>{label}</button>)}
      <button className="pill" type="button" onClick={() => onChange({ ...layer, curves: undefined }, '곡선 끄기')}>직접</button>
    </div>
    {part ? <div className="value-curve-grid" role="group" aria-label="크기·진하기 곡선">
      <span /><span>가운데 시각</span><span>시작</span><span>가운데</span><span>끝</span>
      {(['size', 'opacity'] as const).map((property) => {
        const { toggle, numbers } = curve(property)
        return <Fragment key={property}>{toggle}{numbers ?? <span className="hint value-curve-off">꺼짐 · 처음부터 끝까지 그대로</span>}</Fragment>
      })}
    </div> : (['size', 'opacity'] as const).map((property) => {
      const { toggle, numbers } = curve(property)
      return <div className="value-curve" key={property}>
        {toggle}
        {numbers ? <div className="value-numbers">{numbers}</div> : null}
      </div>
    })}
    </> : null}
    {part ? null : <><h4>크기 시간 띠</h4>
    <div className="value-size-strip">{Array.from({ length: 7 }, (_, i) => {
      const time = layer.params.lifeMs * i / 7
      return <figure key={i}><EffectPicture layers={oneLayer} palettes={palettes} seed={seed} time={time} />
        <figcaption>{Math.round(time)} ms</figcaption></figure>
    })}</div></>}
    {show('place') ? <><div className="value-numbers">
      {([
        ['offsetX', '위치 X', 'px', -128, 128, 1], ['offsetY', '위치 Y', 'px', -128, 128, 1],
        ['scale', '배율', '배', 0.05, 4, 0.05], ['delayMs', '지연', 'ms', 0, 6000, 1]
      ] as const).map(([key, label, unit, min, max, step]) =>
        <ValueNumber key={key} label={label} unit={unit} step={step} value={layer[key]} slider={slider}
          min={Math.min(min, layer[key])} max={Math.max(max, layer[key])}
          onValue={(value) => onChange({ ...layer, [key]: value }, `${label} 바꾸기`)} />)}
    </div></> : null}
    {show('place') || part === 'follow' ? <div className="value-row">
      <label>따라가기 <select className="input" value={layer.follow}
        onChange={(event) => onChange({ ...layer, follow: event.target.value === 'anchor' ? 'anchor' : 'world' }, '따라가기 바꾸기')}>
        <option value="world">제자리</option><option value="anchor">붙은 곳</option>
      </select></label>
      <label>캐릭터 <select className="input" value={layer.order < 0 ? 'behind' : 'front'}
        onChange={(event) => onChange({ ...layer, order: event.target.value === 'behind' ? -1 : 0 }, '앞뒤 바꾸기')}>
        <option value="front">앞</option><option value="behind">뒤</option>
      </select></label>
    </div> : null}
  </section>
}
