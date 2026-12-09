import { useRef, useState } from 'react'

export interface Step<T> {
  value: T
  text: string
}

/**
 * M15c. A value picked from a few named steps (원칙 2), or from common values with a small 「직접 적기」 after them
 * (원칙 4). The step in use is named in words after the chips; a value off the steps reads as itself there. The typed
 * box takes the button's place at the same size, so nothing moves when it opens.
 */
export function StepChips<T extends string | number>({ label, steps, value, onPick, disabled, now, typed }: {
  label: string
  steps: Step<T>[]
  value: T
  onPick: (value: T) => void
  disabled?: boolean
  /** The words after the chips; by default the step's text, or the value when it is off the steps. */
  now?: string
  /** 「직접 적기」 for a whole number (or a decimal with `step` below 1) within min–max. */
  typed?: { min: number; max: number; unit?: string; step?: number; onTyped: (n: number) => void }
}): React.JSX.Element {
  const [typing, setTyping] = useState<string | null>(null)
  const [why, setWhy] = useState<string | null>(null)
  /** Set by Escape before the box goes, so the blur that may follow saves nothing. */
  const cancelled = useRef(false)
  const on = steps.find((s) => s.value === value)
  const shown = why ?? now ?? (on ? on.text : `${String(value)}${typed?.unit ?? ''}`)
  const commit = (text: string): void => {
    setTyping(null)
    if (cancelled.current) {
      cancelled.current = false
      return
    }
    if (!typed || text.trim() === '') return setWhy(null)
    const n = Number(text.trim())
    const whole = (typed.step ?? 1) >= 1
    if (!Number.isFinite(n) || (whole && !Number.isInteger(n)) || n < typed.min || n > typed.max) {
      return setWhy(`${typed.min}–${typed.max}${typed.unit ?? ''} ${whole ? '정수' : '값'}로 적어 주세요`)
    }
    setWhy(null)
    typed.onTyped(n)
  }
  return (
    <div className="step-chips" role="group" aria-label={label}>
      <span className="step-chips-label">{label}</span>
      {steps.map((s) => (
        <button key={String(s.value)} type="button" className="pill pill-sm" aria-pressed={s.value === value} disabled={disabled}
          onClick={() => { setWhy(null); onPick(s.value) }}>{s.text}</button>
      ))}
      {typed ? typing === null ? (
        <button type="button" className="step-chips-type" disabled={disabled} onClick={() => setTyping('')}>직접 적기</button>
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
      <span className={why ? 'step-chips-now hint-warn' : 'step-chips-now'} aria-live="polite">{shown}</span>
    </div>
  )
}
