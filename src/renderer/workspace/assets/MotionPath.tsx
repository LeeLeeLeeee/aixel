/** W233: the way the middle of the body goes, over the model sheet: as the motion has it (line) and as one throw would take it (dots). */
import { useRef } from 'react'
import { Vector3 } from 'three'
import type { MannequinFit } from '../../../shared/mannequin'
import { cameraFor, toScreen } from '../../../shared/mannequinModel'
import type { PhysicsResult } from '../../../shared/motionPhysics'
import type { SheetPlace } from '../../../shared/motionPose'

interface Props {
  result: PhysicsResult
  /** The way as saved: the sheet shows that one while the top is dragged. */
  saved: PhysicsResult['path']
  sheet: SheetPlace
  view: MannequinFit['view']
  index: number
  flip: boolean
  disabled: boolean
  /** Cuts off the throw's height or place. */
  off: ReadonlySet<number>
  /** Reasons by cut; a cut without any is in order. */
  wrong: ReadonlyMap<number, string[]>
  onCut: (index: number) => void
  /** `top`: the height (키) the top of the leap was dragged to. */
  onLift: (cuts: number[], top: number, commit: boolean) => void
  onCancel: () => void
}

const STEP = 0.02

export function MotionPath({ result, saved, sheet, view, index, flip, disabled, off, wrong, onCut, onLift, onCancel }: Props) {
  const grab = useRef<{ y: number; top: number; to: number; per: number } | null>(null)
  const svg = useRef<SVGSVGElement>(null)
  const camera = cameraFor(view)
  const here = saved[index]
  const from = toScreen({ scale: sheet.scale, ground: { x: 0, y: 0 } }, camera, new Vector3(here.x, here.y, here.here))
  // The sheet moves each cut into its cell on its own, so the whole way goes along with the cut shown.
  const ground = { x: sheet.middles[index].x - from.x, y: sheet.middles[index].y - from.y }
  const at = ({ x, y, z }: { x: number; y: number; z: number }) => toScreen({ scale: sheet.scale, ground }, camera, new Vector3(x, y, z))
  const line = (points: { x: number; y: number }[]): string => points.map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ')
  const cuts = result.path.map(({ x, y, here }) => at({ x, y, z: here }))
  // A leap that already goes as one throw is drawn once, as that throw; the dots are for one that does not.
  const fits = ({ cuts: air }: PhysicsResult['throws'][number]): boolean => ![...air, air.at(-1)! + 1, air[0] - 1].some((i) => off.has(i))
  const right = result.throws.filter((leap) => !fits(leap))
  const flown = new Set(result.throws.filter(fits).flatMap(({ cuts: air }) => air))
  const lines = [...cuts.slice(1).flatMap((to, i) => flown.has(i) ? [] : [line([cuts[i], to])]), ...result.throws.filter(fits).map(({ points }) => line(points.map(at)))]
  const place = ({ x, y }: { x: number; y: number }): React.CSSProperties =>
    ({ left: `${100 * (flip ? 1 - x / sheet.width : x / sheet.width)}%`, top: `${100 * y / sheet.height}%` })
  return <div className="mp-path" role="group" aria-label="몸 중심이 지나는 길">
    <svg ref={svg} viewBox={`0 0 ${sheet.width} ${sheet.height}`} style={{ transform: flip ? 'scaleX(-1)' : '' }}>
      {[...lines.map((points) => ({ kind: 'now', points })), ...right.map(({ points }) => ({ kind: 'right', points: line(points.map(at)) }))].map(({ kind, points }, i) =>
        <g key={i}><polyline className="mp-path-edge" points={points} /><polyline className={`mp-path-${kind}`} points={points} /></g>)}
    </svg>
    {cuts.map((point, i) => {
      const reasons = wrong.get(i)
      return <button key={i} type="button" className="mp-path-cut" data-wrong={!!reasons} aria-pressed={i === index} style={place(point)}
        aria-label={`${i + 1}번 컷 ${reasons ? '어긋남' : '몸 중심'}`} onClick={() => onCut(i)} />
    })}
    {/* Beside the sheet, at the height of the top. */}
    {!disabled && result.throws.map(({ cuts: air, points }, n) => {
      const high = points.reduce((a, b) => b.y > a.y ? b : a)
      const up = camera.u.y * sheet.scale
      if (up <= 0) return null
      return <button key={air[0]} type="button" className="mp-path-top" aria-label="뛰는 높이" title="끌면 뛰는 높이와 떠 있는 시간이 함께 바뀝니다" style={{ top: `${Math.min(100, Math.max(0, 100 * at(high).y / sheet.height))}%`, left: n % 2 ? 'calc(100% + 16px)' : -16 }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          // The stage may change its size under the drag: a dot of the screen stays worth what it was at the start.
          grab.current = { y: e.clientY, top: high.y, to: high.y, per: sheet.height / svg.current!.clientHeight / up }
        }}
        onPointerMove={(e) => {
          const from = grab.current
          if (!from) return
          from.to = from.top - (e.clientY - from.y) * from.per
          onLift(air, from.to, false)
        }}
        onPointerCancel={() => { grab.current = null; onCancel() }}
        onPointerUp={() => {
          const from = grab.current
          grab.current = null
          if (from && Math.abs(from.to - from.top) > 0.005) onLift(air, from.to, true)
          else onCancel()
        }}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
          e.preventDefault()
          onLift(air, high.y + (e.key === 'ArrowUp' ? STEP : -STEP), true)
        }}>↕</button>
    })}
  </div>
}
