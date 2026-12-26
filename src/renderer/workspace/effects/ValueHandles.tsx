import { useState } from 'react'
import { PARAM_SPECS, parameterBounds } from '../../../shared/effects/params'
import type { EffectLayer } from '../../../shared/effects/types'
import { STAGE_H, STAGE_W } from '../../effects/EffectStage'
import { StrokeTimes, ValueNumber } from '../../effects/ValueFields'
import { DragHandle, type HandleDrag } from './DragHandle'
import { useShown, type Draft } from './draft'
import { HandleTags } from './HandleTags'
import type { TagNumber } from './placeTags'
import { parameter, sparkPath, valueHandles, valueReach, withParam } from './valueHandleModel'

const SPOT = [{ key: 'offsetX', name: 'X' }, { key: 'offsetY', name: 'Y' }] as const
const DELAY = { min: 0, max: 6000 }
/** 그림에도 시간줄에도 자리가 없는 값. */
const PLACELESS = ['alpha', 'tintAmount', 'pulse', 'fade']
const TIMES = ['lifeMs', 'sweep', 'pulseMs', 'gapMs', 'tailMs']
/** 적은 값이 들어가도록 넓힌 범위. */
const around = (value: number, min: number, max: number): { min: number; max: number } => ({ min: Math.min(min, value), max: Math.max(max, value) })
type Place = { x: number; y: number; scale: number; facing: 'left' | 'right' }

/** 손잡이가 없는 값의 칸. `times`: 이 레이어에는 시간줄 막대가 없어 시간도 여기서 적습니다. */
export function ValueHandleNumbers({ draft, layer: saved, times, disabled, onChange }: {
  draft: Draft<EffectLayer>; layer: EffectLayer; times?: boolean; disabled: boolean; onChange: (next: EffectLayer, reason: string) => void
}): React.JSX.Element | null {
  const layer = useShown(draft, saved)
  const specs = PARAM_SPECS[layer.style].filter(({ key }) => PLACELESS.includes(key) || times && TIMES.includes(key))
  if (!specs.length && !times) return null
  return <fieldset className="d4-handle-numbers" disabled={disabled} aria-label="레이어 수치">
    {specs.map((spec) => <ValueNumber key={spec.key} label={spec.label} unit={spec.unit} step={spec.step} {...parameterBounds(layer, spec)}
      value={parameter(layer, spec.key)} slider={false}
      onValue={(value) => onChange(withParam(layer, spec.key, value), `${spec.label} 바꾸기`)} />)}
    {times && layer.style === 'stroke' ? <StrokeTimes layer={layer} slider={false} onChange={onChange} /> : null}
    {times ? <ValueNumber label="지연" unit="ms" value={layer.delayMs} step={1} slider={false} {...around(layer.delayMs, DELAY.min, DELAY.max)}
      onValue={(delayMs) => onChange({ ...layer, delayMs }, '지연 바꾸기')} /> : null}
  </fieldset>
}

const inside = (value: number, size: number): number => Math.min(size - 10, Math.max(10, value))

/** 그림 위 손잡이. 값 이펙트와, 레이어 이펙트 안의 값 레이어가 함께 씁니다. */
export function ValueHandles({ place, draft, layer: saved, disabled, stage = { width: STAGE_W, height: STAGE_H } }: {
  place: Place; draft: Draft<EffectLayer>; layer: EffectLayer; disabled: boolean; stage?: { width: number; height: number }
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
      move: (dx, dy, { alt }) => draft.show(handle.project(dx * stage.width / box.width * facing, dy * stage.height / box.height, alt)),
      end: () => { setHeld(null); draft.drop(`${label} 바꾸기`) },
      cancel: () => { setHeld(null); draft.cancel() }
    }
  }
  function nudge(key: string, dx: number, dy: number, big: boolean): void {
    const from = draft.from(saved)
    const next = from && valueHandles(from, place.scale).find((item) => item.key === key)?.nudge(key === 'position' ? dx * facing : dx, dy, big)
    if (next) draft.show(next)
  }

  const save = (label: string, change: (from: EffectLayer) => EffectLayer) => {
    const from = draft.from(saved)
    if (!from) return
    draft.show(change(from))
    draft.drop(`${label} 바꾸기`)
  }
  const numbersOf = (key: string, label: string): TagNumber[] => {
    if (key === 'position') return SPOT.map(({ key, name }) => ({ name, unit: 'px', value: layer[key], ...around(layer[key], -128, 128),
      save: (value) => save(`${label} ${name}`, (from) => ({ ...from, [key]: value })) }))
    if (key === 'scale') return [{ unit: '배', value: layer.scale, ...around(layer.scale, 0.05, 4), step: 0.05, save: (scale) => save(label, (from) => ({ ...from, scale })) }]
    const spec = PARAM_SPECS[layer.style].find((item) => item.key === key)
    return spec ? [{ unit: spec.unit, value: parameter(layer, key), ...parameterBounds(layer, spec), step: spec.step, save: (value) => save(label, (from) => withParam(from, key, value)) }] : []
  }
  const reach = valueReach(layer) * scale
  const box = handles.find(({ key }) => key === 'scale')
  // 개수와 겹치지 않게 속도는 위, 퍼짐은 아래로 비킵니다.
  const spot = (handle: { key: string; x: number; y: number }) => ({ x: inside(x + handle.x * facing, stage.width),
    y: inside(y + handle.y + (handle.key === 'speed' ? -16 : handle.key === 'spread' ? 16 : 0), stage.height) })
  const far = box ? handles.filter((handle) => Math.abs(handle.x) > box.x + 20) : []
  return <div className="d4-handles">
    <svg className="d4-guides" viewBox={`0 0 ${stage.width} ${stage.height}`} aria-hidden="true">
      {box ? <rect data-picture x={x - box.x} y={y + box.y} width={box.x * 2} height={-box.y * 2} /> : null}
      {far.map((handle) => <line key={handle.key} className="d4-far" x1={x} y1={y} x2={spot(handle).x} y2={spot(handle).y} />)}
      {layer.style === 'ring' || layer.style === 'slash' ? <ellipse cx={x} cy={y} rx={reach} ry={reach * layer.params.squash / 100} /> : null}
      {layer.style === 'sparks' ? <polyline points={Array.from({ length: 13 }, (_, i) => {
        const at = sparkPath(layer, i / 12)
        return `${x + at.x * scale * facing},${y + at.y * scale}`
      }).join(' ')} /> : null}
    </svg>
    {handles.map((handle) => {
      const at = spot(handle)
      return <DragHandle key={handle.key} name={handle.key} label={`${handle.label} 손잡이`} value={handle.text} disabled={disabled}
        style={{ left: `${at.x / stage.width * 100}%`, top: `${at.y / stage.height * 100}%`, cursor: handle.cursor }}
        start={(event) => start(handle.key, handle.label, event.currentTarget.parentElement!.getBoundingClientRect())}
        nudge={(dx, dy, big) => nudge(handle.key, dx, dy, big)} settle={() => draft.drop(`${handle.label} 바꾸기`)} />
    })}
    <HandleTags of={layer.id} tags={handles.map(({ key, label }) => ({ key, label, numbers: numbersOf(key, label) }))} first={['position', 'scale']} held={held} disabled={disabled} />
  </div>
}
