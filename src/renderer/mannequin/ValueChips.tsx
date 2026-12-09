/**
 * M15a: a value picked from a few named steps instead of a number field or a slider. The step in use is pressed and
 * said in words in the note beside the chips; a value between steps (an older document) presses none and keeps its value.
 */
export interface Step {
  word: string
  value: number
}

export function stepOf(steps: readonly Step[], value: number): Step | null {
  return steps.find((s) => Math.abs(s.value - value) < 1e-6) ?? null
}

/** Steps kept in order of first appearance, without two of the same value. */
export function uniqueSteps(steps: readonly Step[]): Step[] {
  return steps.filter((s, i) => steps.findIndex((t) => Math.abs(t.value - s.value) < 1e-6) === i)
}

export function ValueChips({ label, steps, value, note, disabledWhy, chipClass = 'ed-btn-sm vc-chip', inline = false, onPick, onPreview }: {
  label: string
  steps: readonly Step[]
  value: number
  /** The value now, in words (「보통 · 다리 길이의 0.75배」). */
  note: string
  disabledWhy?: string | null
  chipClass?: string
  /** One line (a footer row): name, chips, note side by side. */
  inline?: boolean
  onPick: (value: number) => void
  /** Pointing at a chip shows its value; leaving shows the saved one again. */
  onPreview?: (value: number | null) => void
}): React.JSX.Element {
  const now = stepOf(steps, value)
  return (
    <div className={inline ? 'vc-row vc-inline' : 'vc-row'} role="group" aria-label={label}>
      <span className="vc-label">{label}</span>
      <span className="vc-chips">
        {steps.map((s) => (
          <button key={s.word} type="button" className={chipClass} aria-pressed={s === now} disabled={!!disabledWhy} title={disabledWhy ?? undefined}
            onPointerEnter={onPreview && s !== now ? () => onPreview(s.value) : undefined} onPointerLeave={onPreview ? () => onPreview(null) : undefined}
            onClick={() => { if (s !== now) onPick(s.value) }}>{s.word}</button>
        ))}
      </span>
      <span className="dim-text vc-note" title={note}>{note}</span>
    </div>
  )
}

/** M15a: a value shown, not typed or slid; the handle that changes it is named in its group's title. */
export function ReadRow({ label, value, range }: { label: string; value: string; range: string }): React.JSX.Element {
  return (
    <div className="mq-row mq-read">
      <span>{label}</span>
      <output>{value}</output>
      <span className="dim-text mq-range">{range}</span>
    </div>
  )
}
