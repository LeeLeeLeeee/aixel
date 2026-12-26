import { useLayoutEffect, useRef, type RefObject } from 'react'
import { cutStarts, motionLength, MS_LIMIT, type MotionCut } from '../../shared/mannequinMotion'
import { clamp, DragHandle } from '../scene/DragHandle'
import './cutTiming.css'

export type TimeDrag = { id: string; ms: number; scale?: number[] }
type EditTime = {
  preview: (drag: TimeDrag | null) => void
  save: (id: string, ms: number) => void
}

export function timedCuts(cuts: MotionCut[], drag: TimeDrag | null): MotionCut[] {
  return drag ? cuts.map(c => c.id === drag.id ? { ...c, ms: drag.ms } : c) : cuts
}

export function dragTime(cut: MotionCut, { preview, save }: EditTime, scale?: number[], index = 0) {
  return (dx: number, dy: number, commit: boolean, keyboard: boolean) => {
    const delta = keyboard ? (dx - dy) * 10 : Math.round(dx * (scale?.[index] ?? 1))
    const ms = clamp(cut.ms + delta, MS_LIMIT.min, MS_LIMIT.max)
    preview(commit ? null : { id: cut.id, ms, scale })
    if (commit && ms !== cut.ms) save(cut.id, ms)
  }
}

type Props = EditTime & {
  cuts: MotionCut[]
  scale?: number[]
  index: number
  cards: RefObject<HTMLDivElement | null>
  playing: boolean
  disabled: boolean
  pick: (index: number) => void
}

function reveal(viewport: HTMLElement | null, item?: Element) {
  if (!item || !viewport) return
  const { left, right } = item.getBoundingClientRect()
  const bounds = viewport.getBoundingClientRect()
  if (left < bounds.left) viewport.scrollLeft += left - bounds.left
  else if (right > bounds.right) viewport.scrollLeft += right - bounds.right
}

export function CutTiming({ cuts, scale, index, cards, playing, disabled, pick, preview, save }: Props): React.JSX.Element {
  const track = useRef<HTMLDivElement>(null)
  const total = motionLength(cuts)
  const starts = cutStarts(cuts)
  const mean = total / cuts.length
  const fast = cuts.map(c => c.ms <= mean * 0.8)
  // A long hold between two quick cuts has no clear direction.
  const tone = (i: number) => {
    if (fast[i]) return 'fast'
    if (cuts[i].ms < mean * 1.2 || !!fast[i - 1] === !!fast[i + 1]) return
    return fast[i + 1] ? 'before' : 'after'
  }
  useLayoutEffect(() => {
    if (scale) return
    reveal(track.current?.parentElement ?? null, track.current?.children[index])
    reveal(cards.current, cards.current?.children[index])
  }, [index, cards, scale, total])

  const head = useRef<HTMLSpanElement>(null)
  const clock = useRef<HTMLSpanElement>(null)
  const start = starts[index], duration = cuts[index].ms
  useLayoutEffect(() => {
    const line = head.current, readout = clock.current
    if (!line || !readout) return
    const begin = performance.now()
    let frame = 0
    const tick = (now: number) => {
      const passed = Math.max(0, now - begin)
      const ms = cuts.length === 1 ? passed % duration : Math.min(duration, passed)
      line.style.left = `${100 * ms / duration}%`
      readout.textContent = String(start + Math.floor(ms))
      if (playing && ms < duration) frame = requestAnimationFrame(tick)
    }
    tick(begin)
    return () => cancelAnimationFrame(frame)
  }, [start, duration, playing, cuts.length])

  // Freeze the time scale until release so the dragged boundary stays under the pointer.
  const startDrag = (index: number) => {
    const slices = track.current!.children
    const ratios = cuts.map((cut, i) => cut.ms / slices[i].getBoundingClientRect().width)
    return dragTime(cuts[index], { preview, save }, ratios, index)
  }
  return <div className="cut-timing" role="group" aria-label="재생 시간">
    <div className="ct-caption"><strong>재생 시간</strong> 경계를 끌거나 방향키로 시간을 바꿉니다.
      <span><span ref={clock} /> / {total} ms</span>
    </div>
    <div className="ct-scroll">
      <div className="ct-track" ref={track} style={scale ? { width: 'max-content' } : undefined}>
        {cuts.map((c, i) => {
          const name = c.label || '이름 없음'
          const label = `${i + 1} ${name}`
          const size = scale ? { width: c.ms / scale[i] } : { flex: c.ms, minWidth: 28 }
          return <div className="ct-slice" key={c.id} data-tone={tone(i)} style={size}>
            <button type="button" className="ct-pick" aria-label={label} aria-pressed={i === index} title={`${label} · ${c.ms}ms`}
              onClick={() => pick(i)}>{i + 1}<span> {name}</span></button>
            <DragHandle className="ct-grip" aria-label={`${i + 1}번 끝 경계`} disabled={disabled} title={`${c.ms}ms · 방향키 10ms`}
              start={() => startDrag(i)} cancel={() => preview(null)} />
            <span className="ct-tick">{starts[i]}</span>
            {i === index && <span ref={head} className="ct-head" />}
          </div>
        })}
        <span className="ct-end">{total}</span>
      </div>
    </div>
  </div>
}
