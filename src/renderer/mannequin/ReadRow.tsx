import { numberText, rangeText, type PoseKeyInfo } from '../../shared/mannequin'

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

/** U6: a move measured in the model's height (키 in the saved values), said as 「몸 높이 0.5배」 on screen. */
export function heightText(value: number): string {
  return `몸 높이 ${numberText(value)}배`
}

/** The range beside a value: a height move reads 「±2배」, an angle keeps its 「±90°」. */
export function rangeWords(info: Pick<PoseKeyInfo, 'min' | 'max' | 'unit'>): string {
  return info.unit === '키' ? rangeText(info).replace(/ 키$/, '배') : rangeText(info)
}
