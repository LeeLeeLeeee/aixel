import { useState } from 'react'
import { baseWeightsShared } from '../../../shared/tileBaseMap'
import { DragHandle } from '../effects/DragHandle'
import { TagInput } from '../effects/HandleTags'

/** Each 무늬 keeps room for its name; the rest of the bar's height is shared by the ratio. */
const ROW = 46, SHARED = 160

/** 무늬 비율: the bar's borders are dragged, so the two next to it share what they have and the sum stays 100%. */
export function RatioBar({ weights, shown, pictures, counts, picked, disabled, onPick, onPreview, onSave }: {
  weights: readonly number[]
  /** While a border is dragged. */
  shown: readonly number[]
  pictures: readonly string[]
  counts: readonly number[]
  picked: number
  disabled: boolean
  onPick(variant: number): void
  onPreview(weights: number[] | null): void
  onSave(weights: number[]): void
}): React.JSX.Element {
  const [typing, setTyping] = useState<number | null>(null)
  const heights = shown.map((weight) => ROW + weight / 100 * SHARED)
  const share = (k: number, by: number): number[] => {
    const both = weights[k] + weights[k + 1]
    const mine = Math.max(0, Math.min(both, Math.round(weights[k] + by)))
    return weights.map((weight, i) => i === k ? mine : i === k + 1 ? both - mine : weight)
  }
  let top = 0
  return <div className="tm-ratio" role="group" aria-label="무늬 비율">
    {shown.map((weight, i) => {
      const name = `변형 ${i + 1}`
      return <div key={i} className="tm-ratio-row" style={{ height: heights[i] }}>
        <button type="button" className="tm-ratio-pick" aria-pressed={picked === i} aria-label={`찍을 무늬 · ${name}`}
          title={`찍을 무늬 · ${name}${picked === i ? ' · 고름' : ''}`} onClick={() => onPick(i)}>
          <span className="tm-ratio-strip" style={{ backgroundImage: pictures[i] ? `url("${pictures[i]}")` : undefined }} />
          <span><b>{name}{picked === i ? <em> 고름</em> : null}</b><span className="tm-dim">{i ? '' : '메인 · '}{counts[i] ?? 0}칸</span></span>
        </button>
        {typing === i ? <TagInput label={`${name} 비율 %`} number={{ value: weight, min: 0, max: 100, save: (value) => onSave(baseWeightsShared(weights, i, Math.round(value))) }} done={() => setTyping(null)} />
          : <button type="button" className="tm-ratio-number" aria-label={`${name} 비율 직접 적기`} title="눌러서 적기 · 0–100%" disabled={disabled || weights.length < 2} onClick={() => setTyping(i)}>{weight}%</button>}
      </div>
    })}
    {weights.slice(1).map((_, k) => {
      top += heights[k]
      const words = `변형 ${k + 1} ${shown[k]}% · 변형 ${k + 2} ${shown[k + 1]}%`
      return <DragHandle key={k} name={`ratio-${k}`} className="tm-ratio-edge" label={`변형 ${k + 1}과 변형 ${k + 2}의 경계`} value={words} disabled={disabled} style={{ top }}
        start={() => {
          let next = [...weights]
          return {
            move: (_dx, dy) => { next = share(k, dy / SHARED * 100); onPreview(next) },
            end: () => { onPreview(null); onSave(next) },
            cancel: () => onPreview(null)
          }
        }}
        nudge={(dx, dy, big) => onSave(share(k, (dx + dy) * (big ? 8 : 1)))} />
    })}
  </div>
}
