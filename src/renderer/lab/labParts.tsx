import { useEffect, useRef, useState, type ReactNode } from 'react'
import { labDifferences, type LabPair, type LabReply, type LabRun, type LabSentence } from '../../shared/optionLab'
import { RUN_TOOL_LABELS } from '../../shared/runs'
import { shownOptions, type LabOption } from './labOptions'

export const SIDES = [['now', '지금 설정'], ['compare', '견줄 설정']] as const
export type Side = typeof SIDES[number][0]

const RESULT_DELAY_MS = 250


/** The newest answer. The one before it stays in view while the next is made. */
export function useLatest<T>(ask: (() => Promise<LabReply<T>>) | null): { value: T | null; error: string | null; busy: boolean } {
  const [state, setState] = useState<{ value: T | null; error: string | null; busy: boolean }>({ value: null, error: null, busy: true })
  useEffect(() => {
    if (!ask) return
    let live = true
    setState((last) => ({ ...last, busy: true }))
    const timer = setTimeout(() => {
      void ask().then(
        (reply) => { if (live) setState((last) => reply.ok ? { value: reply.value, error: null, busy: false } : { ...last, error: reply.error, busy: false }) },
        (error: unknown) => { if (live) setState((last) => ({ ...last, error: String(error), busy: false })) }
      )
    }, RESULT_DELAY_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [ask])
  return state
}

const indexOfValue = <T,>({ key, values }: LabOption<T>, settings: T): number =>
  values.findIndex(({ value }) => JSON.stringify(value) === JSON.stringify(settings[key]))

/** `change`: what else 새 에셋 changes with a value. Left out: only that value. */
export function OptionRows<T extends object>({ options, pair, onChange, change = (settings, key, value) => ({ ...settings, [key]: value }) }: {
  options: LabOption<T>[]; pair: LabPair<T>; onChange: (pair: LabPair<T>) => void; change?: (settings: T, key: keyof T, value: T[keyof T]) => T
}) {
  const different = labDifferences(pair)
  const set = (side: Side, key: keyof T, value: T[keyof T]): void => onChange({ ...pair, [side]: change(pair[side], key, value) })
  return shownOptions(options, pair).map((option) => <div key={String(option.key)} className="lab-row" data-different={different.includes(option.key)}>
    <span className="lab-name">{option.label}</span>
    {SIDES.map(([side, name]) => option.typed
      ? <input key={side} className="input input-sm" aria-label={`${option.label} · ${name}`} inputMode={option.typed === 'number' ? 'numeric' : undefined}
        placeholder={option.placeholder?.(pair[side])} disabled={option.off?.(pair[side])} value={String(pair[side][option.key])}
        onChange={({ currentTarget: { value } }) => set(side, option.key, (option.typed === 'number' ? value.replace(/[^0-9]/g, '') : value) as T[keyof T])} />
      : <select key={side} className="input input-sm" aria-label={`${option.label} · ${name}`} disabled={option.off?.(pair[side])} value={indexOfValue(option, pair[side])}
        onChange={(event) => set(side, option.key, option.values[Number(event.currentTarget.value)].value)}>
        {option.values.map(({ label }, i) => <option key={i} value={i}>{label}</option>)}
      </select>)}
  </div>)
}

export function runWords({ tool, model, effort }: LabRun): string {
  return [RUN_TOOL_LABELS[tool], model ?? 'CLI 기본 모델', effort ? `추론 강도 ${effort}` : '추론 강도 전달 안 함'].join(' · ')
}

export function RequestText({ sentences, label }: { sentences: LabSentence[]; label: string }) {
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    const first = box.current?.querySelector('mark')
    if (box.current && first) box.current.scrollTop = Math.max(0, first.offsetTop - 40)
  }, [sentences])
  return <pre ref={box} className="lab-text" aria-label={label} tabIndex={0}>
    {sentences.map(({ text, changed }, i) => changed ? <mark key={i}>{text}</mark> : text)}
  </pre>
}

export function Why({ rows }: { rows: { label: string; from: string; to: string; sent: boolean; text: string }[] }) {
  return <section className="lab-why" aria-label="까닭">
    <h2>까닭</h2>
    {!rows.length ? <p className="hint">두 설정이 같습니다. 왼쪽에서 옵션 하나를 바꿔 보세요.</p> : <ul>
      {rows.map(({ label, from, to, sent, text }) => <li key={label}>
        <strong>{label}</strong><span>{from} → {to}</span><span className={sent ? 'lab-sent' : 'lab-unsent'}>{text}</span>
      </li>)}
    </ul>}
  </section>
}

export function Status({ busy, error, children }: { busy: boolean; error: string | null; children?: ReactNode }) {
  return <p className={error ? 'hint hint-warn' : 'hint'} role="status">{error ?? (busy ? '계산하는 중' : children)}</p>
}

/** Rows of 까닭, from the settings the shown result was made with. */
export function whyRows<T extends object, E extends { key: keyof T }>(options: LabOption<T>[], pair: LabPair<T>, effects: E[], words: (effect: E) => { sent: boolean; text: string }) {
  return effects.flatMap((effect) => {
    const option = shownOptions(options, pair).find(({ key }) => key === effect.key)
    const label = (settings: T): string => (option?.typed ? String(settings[option.key]) || option.placeholder?.(settings) : option?.values[indexOfValue(option, settings)]?.label) ?? ''
    return option ? [{ label: option.label, from: label(pair.now), to: label(pair.compare), ...words(effect) }] : []
  })
}

export function LabHead({ onSame }: { onSame: () => void }) {
  return <div className="lab-row lab-head">
    <button type="button" className="btn btn-sm" title="견줄 설정을 지금 설정과 같게 합니다" onClick={onSame}>두 설정 같게</button>
    {SIDES.map(([side, name]) => <strong key={side}>{name}</strong>)}
  </div>
}
