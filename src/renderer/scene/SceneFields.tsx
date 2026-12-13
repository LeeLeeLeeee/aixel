import { useEffect, useRef, useState } from 'react'
import { StepChips } from '../common/StepChips'
import { wordJosa } from '../../shared/korean'

/** A draggable value for coordinates and angles; the number is a readout, not an input. */
export function DragField(o: {
  label: string; value: number; min: number; max: number; step?: number; unit?: string; radius?: number
  disabledWhy?: string | null
  onPreview: (value: number | null) => void; onCommit: (value: number) => void; onProblem: (text: string | null) => void
}): React.JSX.Element {
  const pending = useRef<number | null>(null)
  const [shown, setShown] = useState(o.value)
  useEffect(() => { if (pending.current === null) setShown(o.value) }, [o.value])
  const min = o.radius === undefined ? o.min : Math.max(o.min, o.value - o.radius)
  const max = o.radius === undefined ? o.max : Math.min(o.max, o.value + o.radius)
  const finish = (): void => {
    const value = pending.current
    pending.current = null
    if (value === null) return
    o.onPreview(null)
    if (value !== o.value) o.onCommit(value)
  }
  return <label className="sc-field sc-drag-field">
    <span>{o.label}</span>
    <input type="range" aria-label={`${o.label} 끌어 조절`} min={min} max={max} step={o.step ?? 1}
      value={shown} disabled={!!o.disabledWhy} title={o.disabledWhy ?? `${o.min}–${o.max}${o.unit ?? ''} 안에서 끌어 조절`}
      onChange={(e) => { const value = e.currentTarget.valueAsNumber; pending.current = value; setShown(value); o.onProblem(value === min || value === max ? (value === o.min || value === o.max ? `${o.label}${wordJosa(o.label, '은', '는')} ${o.min}–${o.max}${o.unit ?? ''} 범위에서 멈춥니다` : '놓고 다시 끌면 더 움직입니다.') : null); o.onPreview(value) }}
      onPointerUp={finish} onKeyUp={finish} onBlur={finish} />
    <output>{Math.round(shown * 10000) / 10000}{o.unit ?? ''}</output>
  </label>
}

/**
 * A number typed in place. Each valid keystroke previews the value (the live view follows it); Enter or leaving the field
 * saves it as one edit; Escape goes back to the saved value. A value out of range says why under the fields, not with a border.
 */
export function NumberField(o: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  disabledWhy?: string | null
  /** Keep a line under the field for why it is off. The editor-wide lock (`lockWhy`) has its own line and is not repeated. */
  showWhy?: boolean
  lockWhy?: string | null
  integer?: boolean
  /** Keep an invalid draft editable across blur until it is corrected or cancelled. */
  keepInvalid?: boolean
  /** Show a live value from another control without replacing the input draft. */
  displayValue?: number
  onPreview: (value: number | null) => void
  onCommit: (value: number) => void
  onProblem: (text: string | null) => void
}): React.JSX.Element {
  // Shown with at most four decimals (a fitted scale is 0.37037…); leaving the field untouched saves nothing.
  const display = (value: number) => String(Math.round(value * 1e4) / 1e4 || 0)
  const shown = display(o.value)
  const [input, setInput] = useState({ text: shown, invalid: false })
  useEffect(() => {
    setInput((previous) => o.keepInvalid && previous.invalid ? previous : { text: shown, invalid: false })
  }, [shown, o.keepInvalid])
  const parse = (raw: string): number | null => {
    const n = Number(raw)
    if (raw.trim() === '' || !Number.isFinite(n) || n < o.min || n > o.max || (o.integer && !Number.isInteger(n))) return null
    return n
  }
  const problem = `${o.label}${wordJosa(o.label, '은', '는')} ${o.min}–${o.max}${o.unit ?? ''}${o.integer ? ' 정수' : ''}로 적어 주세요.`
  const commit = (): void => {
    const n = parse(input.text)
    o.onPreview(null)
    if (n === null) {
      if (!o.keepInvalid) setInput({ text: shown, invalid: false })
      o.onProblem(input.text === shown ? null : problem)
      return
    }
    o.onProblem(null)
    if (input.text !== shown && n !== o.value) o.onCommit(n)
  }
  return (
    <label className="sc-field">
      <span>{o.label}</span>
      <input type="number" value={o.displayValue === undefined ? input.text : display(o.displayValue)} min={o.min} max={o.max}
        step={o.step ?? 'any'} disabled={!!o.disabledWhy} title={o.disabledWhy ?? undefined} aria-invalid={o.keepInvalid && input.invalid || undefined}
        onChange={(event) => {
          const text = event.target.value
          const n = parse(text)
          setInput({ text, invalid: n === null })
          o.onProblem(n === null ? problem : null)
          o.onPreview(n)
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit()
          if (event.key !== 'Escape') return
          setInput({ text: shown, invalid: false })
          o.onPreview(null)
          o.onProblem(null)
        }} />
      {o.unit ? <span className="dim-text">{o.unit}</span> : null}
      {o.showWhy ? <span className="dim-text sc-field-why">{o.disabledWhy && o.disabledWhy !== o.lockWhy ? o.disabledWhy : ' '}</span> : null}
    </label>
  )
}

/** A 켬/끔 switch whose state is in its words (the pixel editor's look), with the reason beside it when it cannot be used. */
export function OnOff(o: { label: string; on: boolean; set: (on: boolean) => void; disabledWhy?: string | null }): React.JSX.Element {
  return (
    <button type="button" className="ed-btn-sm sc-onoff" aria-pressed={o.on} disabled={!!o.disabledWhy} title={o.disabledWhy ?? undefined}
      style={{ background: o.on ? '#404040' : 'transparent', color: o.on ? '#ffffff' : '#a3a3a3' }} onClick={() => o.set(!o.on)}>
      {o.label} <span style={{ color: o.on ? '#ffffff' : '#8f8f8f' }}>{o.on ? '켬' : '끔'}</span>
    </button>
  )
}

export function SizeChoices({ presets, ...field }: Parameters<typeof NumberField>[0] & {
  presets: readonly number[]
}): React.JSX.Element {
  return <div className="sc-size-choices">
    <StepChips stacked label={field.label} value={field.value} disabledWhy={field.disabledWhy} onPick={(value) => {
      field.onProblem(null)
      field.onPreview(null)
      field.onCommit(value)
    }} steps={presets.filter((value) => value >= field.min && value <= field.max).map((value) => ({ value, text: String(value) }))}
      format={(value) => `${value}${field.unit ?? ''}`} />
    <details>
      <summary>직접 적기</summary>
      <NumberField {...field} />
    </details>
  </div>
}
