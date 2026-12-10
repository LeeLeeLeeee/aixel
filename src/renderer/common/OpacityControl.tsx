import './opacityControl.css'

export function OpacityControl({ value, onChange, visible = true, label = '위 그림' }: {
  value: number
  onChange: (value: number) => void
  visible?: boolean
  label?: string
}): React.JSX.Element {
  return (
    <label className="compare-opacity" style={visible ? undefined : { visibility: 'hidden' }}>
      <input type="range" min={0} max={100} value={value} aria-label={label} aria-valuetext={`${value}%`}
        onChange={(e) => onChange(e.currentTarget.valueAsNumber)} />
      <span>{label} {value}%</span>
    </label>
  )
}
