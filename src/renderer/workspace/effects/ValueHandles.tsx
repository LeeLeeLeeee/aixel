import { useState } from 'react'
import { PARAM_SPECS, parameterBounds } from '../../../shared/effects/params'
import type { EffectLayer } from '../../../shared/effects/types'
import { STAGE_H, STAGE_W } from '../../effects/EffectStage'
import { StrokeTimes, ValueNumber } from '../../effects/ValueFields'
import { DragHandle, type HandleDrag } from './DragHandle'
import { useShown, type Draft } from './draft'
import { parameter, sparkPath, valueHandles, valueReach, withParam } from './valueHandleModel'

const numbers = [
  { key: 'offsetX', label: '위치 X', unit: 'px', min: -128, max: 128, step: 1 },
  { key: 'offsetY', label: '위치 Y', unit: 'px', min: -128, max: 128, step: 1 },
  { key: 'scale', label: '배율', unit: '배', min: 0.05, max: 4, step: 0.05 },
  { key: 'delayMs', label: '지연', unit: 'ms', min: 0, max: 6000, step: 1 }
] as const
type Place = { x: number; y: number; scale: number; facing: 'left' | 'right' }

export function ValueHandleNumbers({ draft, layer: saved, disabled, onChange }: {
  draft: Draft<EffectLayer>; layer: EffectLayer; disabled: boolean; onChange: (next: EffectLayer, reason: string) => void
}): React.JSX.Element {
  const layer = useShown(draft, saved)
  return <fieldset className="d4-handle-numbers" disabled={disabled} aria-label="레이어 수치">
    {PARAM_SPECS[layer.style].map((spec) => <ValueNumber key={spec.key} label={spec.label} unit={spec.unit} step={spec.step} {...parameterBounds(layer, spec)}
      value={parameter(layer, spec.key)} slider={false}
      onValue={(value) => onChange(withParam(layer, spec.key, value), `${spec.label} 바꾸기`)} />)}
    {layer.style === 'stroke' ? <StrokeTimes layer={layer} slider={false} onChange={onChange} /> : null}
    {numbers.map(({ key, min, max, ...spec }) => <ValueNumber key={key} {...spec} value={layer[key]} slider={false}
      min={Math.min(min, layer[key])} max={Math.max(max, layer[key])}
      onValue={(value) => onChange({ ...layer, [key]: value }, `${spec.label} 바꾸기`)} />)}
  </fieldset>
}

const inside = (value: number, size: number): number => Math.min(size - 10, Math.max(10, value))

/** 그림 위 손잡이. 값 이펙트와, 레이어 이펙트 안의 값 레이어가 함께 씁니다. */
export function ValueHandles({ place, draft, layer: saved, disabled }: {
  place: Place; draft: Draft<EffectLayer>; layer: EffectLayer; disabled: boolean
}): React.JSX.Element {
  const layer = useShown(draft, saved)
  const [held, setHeld] = useState<string | null>(null)
  const facing = place.facing === 'left' ? -1 : 1
  const x = place.x + facing * layer.offsetX * place.scale
  const y = place.y + layer.offsetY * place.scale
  const scale = place.scale * layer.scale
  const handles = valueHandles(layer, place.scale)

  function start(key: string, label: string, box: DOMRect): HandleDrag | null {
    const from = draft.from(saved)
    const handle = from && valueHandles(from, place.scale).find((item) => item.key === key)
    if (!handle) return null
    setHeld(key)
    return {
      move: (dx, dy, { alt }) => draft.show(handle.project(dx * STAGE_W / box.width * facing, dy * STAGE_H / box.height, alt)),
      end: () => { setHeld(null); draft.drop(`${label} 바꾸기`) },
      cancel: () => { setHeld(null); draft.cancel() }
    }
  }
  function nudge(key: string, dx: number, dy: number, big: boolean): void {
    const from = draft.from(saved)
    const next = from && valueHandles(from, place.scale).find((item) => item.key === key)?.nudge(key === 'position' ? dx * facing : dx, dy, big)
    if (next) draft.show(next)
  }

  const reach = valueReach(layer) * scale
  const box = handles.find(({ key }) => key === 'scale')
  const tag = handles.find(({ key }) => key === held)
  const spot = (handle: { x: number; y: number }) => ({ x: inside(x + handle.x * facing, STAGE_W), y: inside(y + handle.y, STAGE_H) })
  return <div className="d4-handles">
    <svg className="d4-guides" viewBox={`0 0 ${STAGE_W} ${STAGE_H}`} aria-hidden="true">
      {box ? <rect x={x - box.x} y={y + box.y} width={box.x * 2} height={-box.y * 2} /> : null}
      {layer.style === 'ring' || layer.style === 'slash' ? <ellipse cx={x} cy={y} rx={reach} ry={reach * layer.params.squash / 100} /> : null}
      {layer.style === 'sparks' ? <polyline points={Array.from({ length: 13 }, (_, i) => {
        const at = sparkPath(layer, i / 12)
        return `${x + at.x * scale * facing},${y + at.y * scale}`
      }).join(' ')} /> : null}
    </svg>
    {handles.map((handle) => {
      const at = spot(handle)
      return <DragHandle key={handle.key} name={handle.key} label={`${handle.label} 손잡이`} value={handle.text} disabled={disabled}
        style={{ left: `${at.x / STAGE_W * 100}%`, top: `${at.y / STAGE_H * 100}%`, cursor: handle.cursor }}
        start={(event) => start(handle.key, handle.label, event.currentTarget.parentElement!.getBoundingClientRect())}
        nudge={(dx, dy, big) => nudge(handle.key, dx, dy, big)} settle={() => draft.drop(`${handle.label} 바꾸기`)} />
    })}
    {tag ? <span className="d4-drag-tag" style={{ left: `${spot(tag).x / STAGE_W * 100}%`, top: `${spot(tag).y / STAGE_H * 100}%` }}>
      {tag.label} {tag.text}</span> : null}
  </div>
}
