import { useRef, useState } from 'react'
import type { CurvePoint, EffectLayer, EffectPalettes } from '../../../shared/effects/types'
import { resolveEffectColor } from '../../../shared/effects/validate'
import { CURVE_PRESETS, FLAT, startRamp } from '../../effects/ValueFields'
import { DragHandle } from './DragHandle'
import { useShown, type Draft } from './draft'
import { clamp } from './valueHandleModel'

type Property = 'size' | 'opacity'
const NAMES: Record<Property, string> = { size: '크기 곡선', opacity: '진하기 곡선' }
const POINTS = ['시작', '가운데', '끝']
const round = (value: number, step: number): number => Number((Math.round(value / step) * step).toFixed(2))
const topOf = (property: Property, points: readonly CurvePoint[]): number =>
  property === 'opacity' ? 1 : Math.max(2, ...points.map(({ value }) => value * 1.15))

interface Props {
  draft: Draft<EffectLayer>; layer: EffectLayer; palettes: EffectPalettes; disabled: boolean
  onChange: (next: EffectLayer, reason: string) => void
}

/** 오른쪽 칸: 크기와 진하기 곡선의 세 점, 시간에 따라 바뀌는 색의 점을 끕니다. 정확한 숫자는 「값 메뉴」의 곡선과 색에 있습니다. */
export function ValueCurves(props: Props): React.JSX.Element {
  const layer = useShown(props.draft, props.layer)
  const { onChange, disabled } = props
  return <section className="d4-details-group d4-curves" aria-label="곡선과 색 띠">
    <div className="d4-actions">
      {CURVE_PRESETS.map(({ label, curves }) => <button key={label} type="button" className="ws-btn" disabled={disabled}
        onClick={() => onChange({ ...layer, curves }, label)}>{label}</button>)}
    </div>
    <Curve {...props} shown={layer} property="size" />
    <Curve {...props} shown={layer} property="opacity" />
    {layer.style !== 'trail' ? <Ramp {...props} shown={layer} /> : null}
  </section>
}

function Curve({ draft, layer: saved, shown, property, disabled, onChange }: Props & { shown: EffectLayer; property: Property }): React.JSX.Element {
  // The scale stays put while a point is dragged, or the point would run from the pointer.
  const [heldTop, setHeldTop] = useState<number | null>(null)
  const name = NAMES[property]
  const reason = `${property === 'size' ? '크기' : '진하기'} 곡선 편집`
  const points = shown.curves?.[property]
  const top = heldTop ?? topOf(property, points ?? FLAT)
  const change = (basis: EffectLayer, index: number, patch: Partial<CurvePoint>): EffectLayer => ({
    ...basis, curves: { ...basis.curves, [property]: basis.curves?.[property]?.map((point, i) => i === index ? { ...point, ...patch } : point) }
  })
  const moved = (basis: EffectLayer, index: number, dt: number, dv: number, step: number): EffectLayer => {
    const point = basis.curves?.[property]?.[index]
    if (!point) return basis
    return change(basis, index, {
      value: clamp(round(point.value + dv, step), 0, property === 'size' ? Math.max(4, point.value) : 1),
      ...(index === 1 ? { t: clamp(round(point.t + dt, 0.01), 0.01, 0.99) } : {})
    })
  }
  return <div className="d4-curve" role="group" aria-label={name}>
    <div className="d4-curve-head"><span>{name}</span>
      <button type="button" role="switch" className="ws-btn" aria-label={name} aria-checked={!!points} disabled={disabled}
        onClick={() => onChange({ ...shown, curves: { ...shown.curves, [property]: points ? undefined : FLAT } }, reason)}>{points ? '끄기' : '켜기'}</button></div>
    {points ? <div className="d4-plot">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {property === 'size' ? <line x1="0" x2="100" y1={100 - 100 / top} y2={100 - 100 / top} /> : null}
        <polyline className={points ? undefined : 'd4-off'} points={(points ?? FLAT).map(({ t, value }) => `${t * 100},${100 - value / top * 100}`).join(' ')} />
      </svg>
      {points?.map((point, index) => <DragHandle key={index} name={`${property}-${index}`} className="d4-point" label={`${name} ${POINTS[index]} 점 끌기`}
        value={`${Math.round(point.t * 100)}% · ${point.value}`} disabled={disabled}
        style={{ left: `${point.t * 100}%`, top: `${100 - point.value / top * 100}%`, cursor: index === 1 ? 'move' : 'ns-resize' }}
        start={(event) => {
          const from = draft.from(saved)
          const box = event.currentTarget.parentElement!.getBoundingClientRect()
          if (!from) return null
          setHeldTop(top)
          return {
            move: (dx, dy, { alt }) => draft.show(moved(from, index, dx / box.width, -dy / box.height * top, alt ? 0.01 : 0.05)),
            end: () => { setHeldTop(null); draft.drop(reason) },
            cancel: () => { setHeldTop(null); draft.cancel() }
          }
        }}
        nudge={(dx, dy, big) => {
          const from = draft.from(saved)
          if (from) draft.show(moved(from, index, dx * (big ? 0.08 : 0.01), -dy * (big ? 0.4 : 0.05), 0.01))
        }}
        settle={() => draft.drop(reason)}>
        <span>{Math.round(point.t * 100)}% · {point.value}</span></DragHandle>)}
    </div> : null}
  </div>
}

const RAMP_REASON = '시간에 따라 바뀌는 색'
const OUTSIDE = 34

function Ramp({ draft, layer: saved, shown, palettes, disabled, onChange }: Props & { shown: EffectLayer }): React.JSX.Element {
  const band = useRef<HTMLButtonElement>(null)
  const [cut, setCut] = useState<number | null>(null)
  const ramp = shown.colorRamp
  const color = (index: number): string => (ramp && resolveEffectColor(ramp[index].color, palettes)) ?? '#888888'
  const without = (basis: EffectLayer, index: number): EffectLayer => ({ ...basis, colorRamp: basis.colorRamp?.filter((_, i) => i !== index) })
  const moved = (basis: EffectLayer, index: number, dt: number): EffectLayer => {
    const stops = basis.colorRamp
    if (!stops) return basis
    // Two stops may not share a time, and neighbours can be nearer than one step.
    const low = stops[index - 1].t, high = stops[index + 1].t
    const t = clamp(round(stops[index].t + dt, 0.01), round(low + 0.01, 0.01), round(high - 0.01, 0.01))
    return t > low && t < high ? { ...basis, colorRamp: stops.map((stop, i) => i === index ? { ...stop, t } : stop) } : basis
  }
  /** 띠에서 누른 시각에 앞 점의 색으로 더합니다. */
  const add = (at: number): void => {
    if (!ramp) return
    const t = clamp(round(at, 0.01), 0.01, 0.99)
    const next = ramp.findIndex((stop) => stop.t > t)
    if (next < 1 || ramp[next - 1].t === t) return
    onChange({ ...shown, colorRamp: [...ramp.slice(0, next), { t, color: ramp[next - 1].color }, ...ramp.slice(next)] }, RAMP_REASON)
  }
  return <div className="d4-curve" role="group" aria-label="색 띠">
    <div className="d4-curve-head"><span>{RAMP_REASON}</span>
      <button type="button" role="switch" className="ws-btn" aria-label={RAMP_REASON} aria-checked={!!ramp} disabled={disabled}
        onClick={() => onChange({ ...shown, colorRamp: ramp ? undefined : startRamp(shown) }, RAMP_REASON)}>{ramp ? '끄기' : '켜기'}</button></div>
    {ramp ? <div className="d4-ramp">
      <button ref={band} type="button" className="d4-ramp-band" aria-label="색 점 더하기" title="누른 자리에 색 점 더하기" disabled={disabled}
        style={{ background: `linear-gradient(to right, ${ramp.map((stop, i) => `${color(i)} ${stop.t * 100}%`).join(', ')})` }}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect()
          if (event.detail) return add((event.clientX - box.left) / box.width)
          const gaps = ramp.slice(1).map((stop, i) => ({ size: stop.t - ramp[i].t, middle: (stop.t + ramp[i].t) / 2 }))
          add(gaps.reduce((a, b) => b.size > a.size ? b : a).middle)
        }} />
      {ramp.map((stop, index) => {
        const style = { left: `${stop.t * 100}%`, background: color(index) }
        if (index === 0 || index === ramp.length - 1) return <span key={index} className="d4-stop" style={style} />
        return <DragHandle key={index} name={`stop-${index}`} className={`d4-stop${cut === index ? ' d4-stop-cut' : ''}`} label={`색 점 ${index + 1} 끌기`}
          value={`${Math.round(stop.t * 100)}%`} disabled={disabled} style={style}
          start={() => {
            const from = draft.from(saved)
            const width = band.current?.getBoundingClientRect().width
            if (!from || !width) return null
            let away = false
            return {
              move: (dx, dy) => { away = Math.abs(dy) > OUTSIDE; setCut(away ? index : null); draft.show(moved(from, index, dx / width)) },
              end: () => { setCut(null); if (away) draft.show(without(from, index)); draft.drop(RAMP_REASON) },
              cancel: () => { setCut(null); draft.cancel() }
            }
          }}
          nudge={(dx, _dy, big) => {
            const from = draft.from(saved)
            if (from && dx) draft.show(moved(from, index, dx * (big ? 0.08 : 0.01)))
          }}
          settle={() => draft.drop(RAMP_REASON)}
          onKey={(key) => {
            if (key !== 'Delete' && key !== 'Backspace') return false
            onChange(without(shown, index), RAMP_REASON)
            return true
          }}><span>{cut === index ? '놓으면 지움' : `${Math.round(stop.t * 100)}%`}</span></DragHandle>
      })}
    </div> : null}
  </div>
}
