import { useRef, useState, type PointerEvent } from 'react'
import { DragHandle } from '../../scene/DragHandle'
import './finishDirect.css'

type Light = { at: { x: number; y: number }; radius: number }
/** Half the width of the band around the ring that takes the pointer. */
const BAND = 9
const EDGE = Array.from({ length: 65 }, (_, i) => [Math.cos(i * Math.PI / 32), Math.sin(i * Math.PI / 32)])
/** Only the band: the inside of the ring stays free for the picture's other marks. */
const ring = (inset: number): string[] => EDGE.map(([x, y]) =>
  `calc(50% + ${x.toFixed(4)} * (50% - ${inset}px)) calc(50% + ${y.toFixed(4)} * (50% - ${inset}px))`)
const BAND_SHAPE = `polygon(evenodd, ${[...ring(0), ...ring(BAND * 2)].join(', ')})`

/** The picture's width with the whole ring in view. */
export function ringFit({ at, radius }: Light, width: number, height: number): string {
  const x = Math.abs(at.x - width / 2) + radius
  const y = Math.abs(at.y - height / 2) + radius
  return `min(80cqw, ${78 * width / height}cqh, ${12 * width}px, ${45 * width / x}cqw, ${42 * width / y}cqh)`
}

/** 빛 반지름: the ring is dragged anywhere on its edge. It holds to every half tile; Option(Alt) lets go of that. */
export function LightRing({ light, width, height, tileSize, disabled, onRadius, onDrag }: {
  light: Light
  width: number
  height: number
  tileSize: number | null
  disabled: boolean
  onRadius: (radius: number, byKey: boolean) => void
  /** The radius being dragged, for the number beside the handle. */
  onDrag: (radius: number | null) => void
}): React.JSX.Element {
  const [drag, put] = useState<{ base: Light; radius: number } | null>(null)
  const setDrag = (next: typeof drag): void => { put(next); onDrag(next?.radius ?? null) }
  const pointer = useRef({ x: 0, y: 0, alt: false })
  const box = useRef<HTMLDivElement>(null)
  const radius = drag?.base === light ? drag.radius : light.radius
  const track = (event: PointerEvent): void => { pointer.current = { x: event.clientX, y: event.clientY, alt: event.altKey } }
  const start = () => {
    if (disabled) return null
    const bounds = box.current?.getBoundingClientRect()
    if (!bounds?.width) return null
    const scale = bounds.width / width
    const center = { x: bounds.left + light.at.x * scale, y: bounds.top + light.at.y * scale }
    const from = { ...pointer.current }
    const reach = (x: number, y: number): number => Math.hypot(x - center.x, y - center.y) / scale
    const grab = reach(from.x, from.y) - light.radius
    return (dx: number, dy: number, commit: boolean, keyboard: boolean): void => {
      let next = keyboard ? light.radius + dx - dy : dx || dy ? reach(from.x + dx, from.y + dy) - grab : light.radius
      const step = tileSize ? tileSize / 2 : 0
      const held = step ? Math.round(next / step) * step : 0
      if (!keyboard && (dx || dy)) next = held && !pointer.current.alt && Math.abs(held - next) * scale < 7 ? held : Math.round(next)
      next = Math.max(1, next)
      if (!commit) return setDrag({ base: light, radius: next })
      setDrag(null)
      if (next !== light.radius) onRadius(next, keyboard)
    }
  }
  const left = `${light.at.x * 100 / width}%`
  const top = `${light.at.y * 100 / height}%`
  const size = `${radius * 200 / width}%`
  const handle = { 'aria-disabled': disabled, start, cancel: () => setDrag(null) }
  return <div ref={box} className="fd-light" onPointerDownCapture={track} onPointerMoveCapture={track} onPointerUpCapture={track}>
    <div className="f3-light-radius" style={{ left, top, width: size, aspectRatio: 1, translate: '-50% -50%' }} />
    <DragHandle {...handle} className="fd-ring" aria-label="빛 둘레 끌기" title="빛 반지름" tabIndex={-1}
      style={{ left, top, width: `calc(${size} + ${BAND * 2}px)`, clipPath: BAND_SHAPE }} />
    <DragHandle {...handle} data-handle="radius" className="f3-handle f3-mark-light" aria-label="빛 반지름 끌기" title="빛 반지름"
      style={{ left: `${(light.at.x + radius) * 100 / width}%`, top }}>↔</DragHandle>
  </div>
}
