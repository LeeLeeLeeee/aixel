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
