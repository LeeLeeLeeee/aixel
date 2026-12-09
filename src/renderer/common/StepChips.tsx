import { useRef, useState } from 'react'

export interface Step<T> {
  value: T
  text: string
}

/** The chip a value matches; like the chips, only an exact match counts. */
export function stepFor<T>(steps: readonly Step<T>[], value: T): Step<T> | null {
  return steps.find((step) => step.value === value) ?? null
}

/** Steps in order of first appearance, without two of the same value (rounded presets may meet). */
export function uniqueSteps<T>(steps: readonly Step<T>[]): Step<T>[] {
  return steps.filter((step, i) => steps.findIndex((other) => other.value === step.value) === i)
}

/**
 * Named presets with an optional 「직접 적기」 field. Only an exact match selects a chip.
 * The typed box takes the button's place at the same size, so nothing moves when it opens.
 */
export function StepChips<T extends string | number>({
  label, steps, value, onPick, onPreview, disabled, disabledWhy, now, format, original, stacked, pickCurrent, typed
}: {
  label: string
  steps: readonly Step<T>[]
  value: T
  onPick: (value: T) => void
  /** Pointing at another chip shows its value (null when the pointer leaves); only a click saves. */
  onPreview?: (value: T | null) => void
  disabled?: boolean
  disabledWhy?: string | null
  /** The words after the chips; by default the step's text, or the value when it is off the steps. */
  now?: string
  format?: (value: T) => string
  /** The value comes from the source asset. Name it 「원래 값」 when it has no matching chip. */
  original?: boolean
  /** Put the label and readout above the chips. */
  stacked?: boolean
  pickCurrent?: boolean
  /**
   * 「직접 적기」 for a whole number (or a decimal with `step` below 1) within min–max; with `open`, above min (not equal).
   * Keep these the same as what saving takes, so a value the plan already holds can be typed back.
   */
  typed?: { min: number; max: number; open?: boolean; unit?: string; step?: number; onTyped: (n: number) => void }
}): React.JSX.Element {
  const [typing, setTyping] = useState<string | null>(null)
  const [why, setWhy] = useState<string | null>(null)
  /** Set by Escape before the box goes, so the blur that may follow saves nothing. */
  const cancelled = useRef(false)
  const current = steps.find((step) => step.value === value)
  const readout = now ?? current?.text ?? (format ? format(value) : `${String(value)}${typed?.unit ?? ''}`)
  const shown = why ?? (original && !current ? `원래 값 ${readout}` : readout)
  const locked = disabled || !!disabledWhy
  const commit = (text: string): void => {
    setTyping(null)
    if (cancelled.current) {
      cancelled.current = false
      return
    }
    if (!typed || text.trim() === '') return setWhy(null)
    const n = Number(text.trim())
    const whole = (typed.step ?? 1) >= 1
    const low = typed.open ? n > typed.min : n >= typed.min
    if (!Number.isFinite(n) || (whole && !Number.isInteger(n)) || !low || n > typed.max) {
      const unit = typed.unit ?? ''
      const range = !typed.open ? `${typed.min}–${typed.max}${unit} ` : typed.max === Infinity ? `${typed.min}${unit}보다 큰 ` : `${typed.min}${unit}보다 크고 ${typed.max}${unit} 이하인 `
      return setWhy(`${range}${whole ? '정수로' : '값으로'} 적어 주세요`)
    }
    setWhy(null)
    typed.onTyped(n)
  }
  const options = (
    <>
      {steps.map((s, i) => (
        <button key={i} type="button" className={stacked ? 'ed-btn-sm' : 'pill pill-sm'} aria-pressed={s.value === value}
          disabled={locked} title={disabledWhy ?? undefined}
          onPointerEnter={onPreview && s.value !== value ? () => onPreview(s.value) : undefined}
          onPointerLeave={onPreview ? () => onPreview(null) : undefined} onClick={() => {
            setWhy(null)
            if (pickCurrent || s.value !== value) onPick(s.value)
          }}>{s.text}</button>
      ))}
      {typed ? typing === null ? (
        <button type="button" className="step-chips-type" disabled={locked} title={disabledWhy ?? undefined}
          onClick={() => setTyping('')}>직접 적기</button>
      ) : (
        <input className="step-chips-type" aria-label={`${label} 직접 적기`} autoFocus inputMode="decimal" value={typing}
          onChange={(e) => setTyping(e.target.value)} onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') {
              cancelled.current = true
              setWhy(null)
              e.currentTarget.blur()
            }
          }} />
      ) : null}
    </>
  )
  const status = <span className={why ? 'step-chips-now hint-warn' : 'step-chips-now'} aria-live="polite">
    {stacked ? `· ${shown}` : shown}
  </span>
  return (
    <div className={stacked ? 'step-chips step-chips-stacked' : 'step-chips'} role="group" aria-label={label}>
      <span className="step-chips-label">{label}{stacked && <> {status}</>}</span>
      {stacked ? <div className="step-chips-options">{options}</div> : options}
      {!stacked && status}
    </div>
  )
}
