import { useRef, type PointerEvent } from 'react'
import { PARAM_SPECS, parameterBounds } from '../../../shared/effects/params'
import type { EffectLayer } from '../../../shared/effects/types'
import { STAGE_H, STAGE_W } from '../../effects/EffectStage'
import { ValueNumber } from '../../effects/ValueFields'

const handles = ['startRadius', 'endRadius', 'radius', 'thickness', 'width', 'fromDeg', 'toDeg', 'spreadDeg']
const numbers = [
  { key: 'offsetX', label: '위치 X', unit: 'px', min: -128, max: 128, step: 1 },
  { key: 'offsetY', label: '위치 Y', unit: 'px', min: -128, max: 128, step: 1 },
  { key: 'scale', label: '배율', unit: '배', min: 0.05, max: 4, step: 0.05 },
  { key: 'delayMs', label: '지연', unit: 'ms', min: 0, max: 6000, step: 1 }
] as const
type Place = { x: number; y: number; scale: number; facing: 'left' | 'right' }

function parameter(layer: EffectLayer, key: string): number {
  return Number(Object.entries(layer.params).find(([name]) => name === key)?.[1])
}

const bounded = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, Math.round(value)))
const withParam = (layer: EffectLayer, key: string, value: number): EffectLayer =>
  ({ ...layer, params: { ...layer.params, [key]: value } } as EffectLayer)

export function ValueHandleNumbers({ layer, disabled, onChange }: {
  layer: EffectLayer; disabled: boolean; onChange: (next: EffectLayer, reason: string) => void
}): React.JSX.Element {
  return <fieldset className="d4-handle-numbers" disabled={disabled} aria-label="레이어 수치">
    {PARAM_SPECS[layer.style].filter(({ key }) => handles.includes(key) || key === 'speed' || key === 'count').map((spec) => <ValueNumber key={spec.key} label={spec.label} unit={spec.unit} step={spec.step} {...parameterBounds(layer, spec)}
      value={parameter(layer, spec.key)} slider={false}
      onValue={(value) => onChange(withParam(layer, spec.key, value), `${spec.label} 바꾸기`)} />)}
    {numbers.map(({ key, min, max, ...spec }) => <ValueNumber key={key} {...spec} value={layer[key]} slider={false}
      min={Math.min(min, layer[key])} max={Math.max(max, layer[key])}
      onValue={(value) => onChange({ ...layer, [key]: value }, `${spec.label} 바꾸기`)} />)}
  </fieldset>
}

export function ValueHandles({ place, layer, disabled, onPreview, onChange }: {
  place: Place; layer: EffectLayer; disabled: boolean; onPreview: (next: EffectLayer | null) => void
  onChange: (next: EffectLayer, reason: string) => void
}): React.JSX.Element {
  const drag = useRef<{ id: number; start: { x: number; y: number }; basis: EffectLayer } | null>(null)
  const facing = place.facing === 'left' ? -1 : 1
  const scale = place.scale * layer.scale
  const x = place.x + facing * layer.offsetX * place.scale
  const y = place.y + layer.offsetY * place.scale
  const radius = layer.style === 'slash' ? layer.params.radius : 14
  const scalePoint = (event: PointerEvent<HTMLButtonElement>): { x: number; y: number } => {
    const rect = event.currentTarget.parentElement!.getBoundingClientRect()
    return { x: (event.clientX - rect.left) * STAGE_W / rect.width, y: (event.clientY - rect.top) * STAGE_H / rect.height }
  }
  const render = (key: string, label: string, dx: number, dy: number, project: (dx: number, dy: number) => EffectLayer) => {
    const next = (event: PointerEvent<HTMLButtonElement>): EffectLayer | null => {
      const active = drag.current
      if (active?.id !== event.pointerId) return null
      const point = scalePoint(event)
      const moved = { x: (point.x - active.start.x) * facing, y: point.y - active.start.y }
      if (moved.x === 0 && moved.y === 0) return active.basis
      return project(moved.x, moved.y)
    }
    return <button type="button" key={key} className="d4-handle" data-handle={key} title={label} aria-label={`${label} 손잡이`}
      style={{ left: `${(x + dx * facing) / STAGE_W * 100}%`, top: `${(y + dy) / STAGE_H * 100}%` }} disabled={disabled}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { id: event.pointerId, start: scalePoint(event), basis: layer }
      }}
      onPointerMove={(event) => { const preview = next(event); if (preview) onPreview(preview) }}
      onPointerUp={(event) => {
        const changed = next(event)
        const basis = drag.current?.basis
        drag.current = null
        onPreview(null)
        if (changed && JSON.stringify(changed) !== JSON.stringify(basis)) onChange(changed, `${label} 바꾸기`)
      }}
      onLostPointerCapture={() => { drag.current = null; onPreview(null) }} />
  }

  return <div className="d4-handles">
    {render('position', '위치', 0, 0, (dx, dy) => {
      const basis = drag.current!.basis
      return { ...basis, offsetX: bounded(basis.offsetX + dx / place.scale, -128, 128), offsetY: bounded(basis.offsetY + dy / place.scale, -128, 128) }
    })}
    {PARAM_SPECS[layer.style].filter(({ key }) => handles.includes(key) || key === 'speed' || key === 'count').map((spec) => {
      const { key, label, unit } = spec
      const angle = unit === '°'
      const thickness = key === 'thickness' || key === 'width'
      const size = parameter(layer, key)
      const start = key === 'startRadius' || key === 'fromDeg'
      const radians = (key === 'spreadDeg' ? size / 2 : size) * Math.PI / 180
      const dx = angle ? Math.cos(radians) * (radius * scale + 18) : thickness ? -28 : (size * scale + 12) * (start ? -1 : 1)
      const dy = angle ? Math.sin(radians) * (radius * scale + 18) : thickness ? -(size * scale + 12) : 0
      return render(key, label, dx, dy, (moveX, moveY) => {
        const basis = drag.current!.basis
        const initial = parameter(basis, key)
        const initialRadius = basis.style === 'slash' ? basis.params.radius : 14
        const initialAngle = (key === 'spreadDeg' ? initial / 2 : initial) * Math.PI / 180
        const reach = initialRadius * scale + 18
        const degrees = Math.atan2(Math.sin(initialAngle) * reach + moveY, Math.cos(initialAngle) * reach + moveX) * 180 / Math.PI
        const change = angle ? (key === 'spreadDeg' ? Math.abs(degrees) * 2 : degrees)
          : initial + (thickness ? -moveY : moveX * (start ? -1 : 1)) / scale
        const { min, max } = parameterBounds(basis, spec)
        return withParam(basis, key, bounded(change, min, max))
      })
    })}
  </div>
}
