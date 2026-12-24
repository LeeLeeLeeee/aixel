import { useEffect, useMemo, useRef } from 'react'
import { filledStrides, slips, SLIP_LIMIT, strideCycle, unevenCuts, withCycle } from '../../../shared/stride'
import { useStrides, type StrideWork } from './useStrideWork'
import './stride.css'

const [GOOD, BAD, UNEVEN, STEP] = ['#5fd48a', '#ff5a4d', '#ffb347', '#8fd0ff']
/** The room under the feet: ground, a handle for each cut, a handle for the whole turn. */
export const STRIDE_ROOM = 140
const [BAND, CUTS_AT, CYCLE_AT] = [40, 64, 118]
const MOST_CYCLE = 1000
const FONT = '12px Inter, "Noto Sans KR", system-ui'

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0)
const mod = (a: number, b: number): number => ((a % b) + b) % b

function label(g: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
  g.font = `600 ${FONT}`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  const width = g.measureText(text).width + 12
  g.fillStyle = 'rgba(0, 0, 0, 0.87)'
  g.beginPath()
  g.roundRect(x - width / 2, y - 10, width, 20, 5)
  g.fill()
  g.fillStyle = color
  g.fillText(text, x, y + 1)
  g.textBaseline = 'alphabetic'
}

/**
 * W201 발 맞추기 over the canvas: the body stays and the ground goes by. A print stays where a foot was put; when the
 * next cut's foot lands elsewhere the gap is red. `anchor` marks the picture's top left corner, wherever it is scrolled.
 */
export function StrideGround({ work, anchor, clock, playing, at, width, zoom, flip }: {
  work: StrideWork
  anchor: React.RefObject<HTMLElement | null>
  /** The timeline's own time while it plays. */
  clock: React.RefObject<number>
  playing: boolean
  /** The cut on screen while it does not. */
  at: number
  width: number
  zoom: number
  flip: boolean
}): React.JSX.Element {
  const { view, hand, cuts, lockedWhy } = work
  const saved = useStrides(work)
  const count = view.frameIds.length
  const strides = useMemo(() => saved ?? Array.from({ length: count }, () => 0), [saved, count])
  const { steps, feet, floor } = view
  const uneven = useMemo(() => new Set(unevenCuts(filledStrides(steps) ?? [])), [steps])
  const canvas = useRef<HTMLCanvasElement>(null)
  const cycleGrip = useRef<HTMLButtonElement>(null)
  const chip = useRef<HTMLLabelElement>(null)
  const grips = useRef<(HTMLButtonElement | null)[]>([])
  const sources = cuts.map(({ src }) => src).join('\n')
  const pictures = useMemo(() => sources.split('\n').map((src) => Object.assign(new Image(), { src })), [sources])
  // Which way the body goes on the screen; front and back views are read along the handles only.
  const way = (view.forward || 1) * (flip ? -1 : 1)
  const cycle = strideCycle(strides)

  const loops = useRef({ turns: 2, ms: 0 })
  useEffect(() => {
    let frame = 0
    let drawn = ''
    const draw = (): void => {
      frame = requestAnimationFrame(draw)
      const el = canvas.current
      const corner = anchor.current?.getBoundingClientRect()
      const g = el?.getContext('2d')
      if (!el || !corner || !g) return
      const box = el.getBoundingClientRect()
      const [w, h] = [box.width, box.height]
      const left = corner.left - box.left
      const ground = corner.top - box.top + (floor + 1) * zoom
      let [k, into] = [Math.max(0, at), 0]
      if (playing) {
        if (clock.current < loops.current.ms) loops.current.turns++
        loops.current.ms = clock.current
        k = 0
        into = clock.current
        while (k < count - 1 && into >= cuts[k].ms) into -= cuts[k++].ms
        into = Math.min(1, into / (cuts[k].ms || 1))
      }
      const loaded = pictures.filter((picture) => picture.complete).length
      const key = [w, h, left, ground, k, into, loops.current.turns, loaded].join()
      if (key === drawn) return
      drawn = key

      const ratio = window.devicePixelRatio || 1
      if (el.width !== Math.round(w * ratio) || el.height !== Math.round(h * ratio)) {
        el.width = Math.round(w * ratio)
        el.height = Math.round(h * ratio)
      }
      g.setTransform(ratio, 0, 0, ratio, 0, 0)
      g.clearRect(0, 0, w, h)
      g.imageSmoothingEnabled = false

      // A cell of the picture, and a place on the ground (px from where the walk began), on the screen.
      const cellX = (x: number): number => left + (flip ? width - x : x) * zoom
      const gone = (n: number): number => Math.floor(n / count) * cycle + sum(strides.slice(0, mod(n, count)))
      const facing = view.forward || 1
      const n = loops.current.turns * count + k
      const here = gone(n) + strides[k] * into
      const groundX = (place: number): number => cellX(facing * (place - here))
      const picture = (image: HTMLImageElement | undefined, shift: number): void => {
        if (!image?.naturalWidth) return
        g.save()
        g.translate(left + shift + (flip ? width * zoom : 0), corner.top - box.top)
        if (flip) g.scale(-1, 1)
        g.drawImage(image, 0, 0, width * zoom, image.naturalHeight * zoom)
        g.restore()
      }

      if (view.forward && cycle) {
        g.globalAlpha = 0.2
        picture(pictures[0], way * cycle * zoom)
        g.globalAlpha = 1
      }
      g.fillStyle = '#17191d'
      g.fillRect(0, ground, w, BAND)
      g.fillStyle = '#ffffff'
      g.fillRect(0, ground, w, 1)
      const [a, b] = [here + facing * (flip ? width + left / zoom : -left / zoom), here + facing * (flip ? width - (w - left) / zoom : (w - left) / zoom)]
      for (let place = Math.floor(Math.min(a, b) / 4) * 4; place <= Math.max(a, b); place += 4) {
        const long = mod(place, 16) === 0
        g.fillStyle = long ? '#8a8f98' : '#454a52'
        g.fillRect(Math.round(groundX(view.forward ? place : place + here)), ground + 1, 1, long ? 12 : 6)
      }
      // The body on the canvas stays in front of the ground and of its own next turn.
      g.globalCompositeOperation = 'destination-out'
      picture(pictures[k], 0)
      g.globalCompositeOperation = 'source-over'

      const middle = (cut: number, id: string): number => (feet[mod(cut, count)][id].left + feet[mod(cut, count)][id].right + 1) / 2
      const stands = (cut: number, id: string): boolean => !!feet[mod(cut, count)][id]
      const told: { text: string; x: number }[] = []
      for (let from = Math.max(1, n - 2 * count); view.forward && from <= n; from++) {
        for (const [id, sole] of Object.entries(feet[mod(from, count)])) {
          if (stands(from - 1, id)) continue
          const long = sole.right - sole.left + 1
          const put = (cut: number): number => gone(cut) + facing * middle(cut, id)
          const print = (place: number): [number, number, number, number] => [groundX(place) - long * zoom / 2, ground + 15, long * zoom, 7]
          const gaps: [number, number][] = []
          let place = put(from)
          for (let next = from + 1; next <= n && next < from + count && stands(next, id); next++) {
            const there = put(next)
            if (Math.abs(there - place) > SLIP_LIMIT) gaps.push([place, there])
            place = there
          }
          g.fillStyle = gaps.length ? '#d6d9de' : GOOD
          g.beginPath()
          g.roundRect(...print(put(from)), 3)
          g.fill()
          for (const [before, after] of gaps) {
            g.strokeStyle = BAD
            g.lineWidth = 2
            g.beginPath()
            g.roundRect(...print(after), 3)
            g.stroke()
            const [x, off] = [Math.min(groundX(before), groundX(after)), Math.abs(after - before)]
            g.fillStyle = BAD
            g.fillRect(x, ground + 2, off * zoom, 11)
            told.push({ text: `${Math.round(off * 10) / 10}px`, x: x + off * zoom / 2 })
          }
        }
      }

      // The latest first; an older one that would lie under it is left out.
      const spots: number[] = []
      for (const { text, x } of told.reverse()) {
        if (spots.some((spot) => Math.abs(spot - x) < 44)) continue
        spots.push(x)
        label(g, text, x, ground + 30, '#ff9a8f')
      }

      // How far the standing foot goes back in the picture itself, over the cuts it stands in.
      const id = Object.keys(feet[k]).find((foot) => steps[k] !== null && stands(k + 1, foot)) ?? Object.keys(feet[k])[0]
      if (id && view.forward) {
        let first = k
        while (first > k - count + 1 && stands(first - 1, id)) first--
        const y = ground - 15 * zoom
        const mark = (x: number): void => { g.fillStyle = STEP; g.fillRect(x - 1, y - 8, 2, ground - y + 8) }
        for (let cut = first; cut < first + count - 1 && stands(cut + 1, id); cut++) {
          const [x0, x1] = [cellX(middle(cut, id)), cellX(middle(cut + 1, id))]
          const odd = uneven.has(mod(cut, count))
          if (cut === first) mark(x0)
          mark(x1)
          g.fillStyle = odd ? UNEVEN : STEP
          g.fillRect(Math.min(x0, x1), y - 1, Math.abs(x1 - x0), 3)
          label(g, `${steps[mod(cut, count)] ?? ''}`, (x0 + x1) / 2, y - ((cut - first) % 2 ? 38 : 18), odd ? '#ffc56b' : STEP)
        }
      }

      // The handles, from the heel of the foot in front.
      const base = Math.min(ground, h - STRIDE_ROOM + 10)
      const ahead = Object.values(feet[0]).sort((p, q) => facing * (q.left - p.left))[0]
      const start = cellX(ahead ? facing > 0 ? ahead.left : ahead.right + 1 : width / 2)
      let x = start
      // Too narrow for its numbers side by side: they take turns up and down.
      const tight = strides.some((stride) => stride * zoom < 18)
      if (cycle) strides.forEach((stride, i) => {
        const next = x + way * stride * zoom
        g.fillStyle = uneven.has(i) ? UNEVEN : i % 2 ? '#7d8794' : '#aab3bf'
        g.fillRect(Math.min(x, next), base + CUTS_AT - 3, Math.max(1, Math.abs(next - x) - 1), 6)
        g.fillStyle = uneven.has(i) ? '#ffc56b' : '#e5e5e5'
        g.font = `600 ${FONT}`
        g.textAlign = 'center'
        g.fillText(`${Math.round(stride * 10) / 10}`, (x + next) / 2, base + CUTS_AT + (tight ? i % 2 ? 39 : 28 : 32))
        x = next
        const grip = grips.current[i]
        if (grip) Object.assign(grip.style, { left: `${x}px`, top: `${base + CUTS_AT + (i % 2 ? 10 : -10)}px` })
      })
      g.fillStyle = '#ec7a55'
      g.fillRect(Math.min(start, x), base + CYCLE_AT - 1, Math.abs(x - start), 3)
      g.fillRect(start - 1, base + CYCLE_AT - 9, 3, 19)
      g.fillStyle = '#c9ccd1'
      g.font = `600 ${FONT}`
      g.textAlign = way > 0 ? 'right' : 'left'
      if (cycle) g.fillText('컷마다', start - way * 14, base + CUTS_AT + 4)
      g.fillText('한 바퀴', start - way * 14, base + CYCLE_AT + 4)
      if (cycleGrip.current) Object.assign(cycleGrip.current.style, { left: `${x}px`, top: `${base + CYCLE_AT}px` })
      if (chip.current) {
        const room = chip.current.offsetWidth
        const beside = way > 0 ? x + 24 : x - 24 - room
        Object.assign(chip.current.style, { left: `${Math.max(8, Math.min(w - room - 8, beside))}px`, top: `${base + CYCLE_AT - 14}px` })
      }
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [anchor, at, clock, count, cuts, cycle, feet, flip, floor, pictures, playing, steps, strides, uneven, view.forward, way, width, zoom])

  // One drag, or one run of arrow keys, is one step of the undo.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const commit = (): void => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    const held = hand.get()
    if (held) work.save(held)
  }
  const latest = useRef(commit)
  useEffect(() => { latest.current = commit })
  useEffect(() => () => { if (timer.current) latest.current() }, [])
  const setCut = (i: number) => (from: readonly number[], value: number): number[] =>
    from.map((stride, k) => k === i ? Math.max(1, Math.min(MOST_CYCLE / count, value)) : Math.max(1, stride))
  const setCycle = (from: readonly number[], value: number): number[] => withCycle(from, Math.min(MOST_CYCLE, value))
  const slider = (name: string, value: number, change: (from: readonly number[], value: number) => number[]): React.ComponentProps<'button'> => ({
    type: 'button', role: 'slider', 'aria-label': name, 'aria-valuemin': 1, 'aria-valuemax': MOST_CYCLE, 'aria-valuenow': Math.round(value * 10) / 10,
    'aria-valuetext': `${Math.round(value * 10) / 10}px`, disabled: !!lockedWhy, title: lockedWhy ?? undefined,
    onPointerDown: (event) => {
      if (event.button) return
      const el = event.currentTarget
      const [x, from] = [event.clientX, strides]
      el.setPointerCapture(event.pointerId)
      el.onpointermove = (move) => hand.set(change(from, Math.round(value + way * (move.clientX - x) / zoom)))
      const end = (): void => { el.onpointermove = el.onpointerup = el.onpointercancel = null }
      el.onpointerup = () => { end(); latest.current() }
      el.onpointercancel = () => { end(); hand.set(null) }
    },
    onKeyDown: (event) => {
      const by = { ArrowRight: way, ArrowLeft: -way, ArrowUp: 1, ArrowDown: -1 }[event.key]
      if (!by || event.metaKey || event.ctrlKey || event.altKey) return
      event.preventDefault()
      event.stopPropagation()
      hand.set(change(strides, Math.round(value) + by))
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => latest.current(), 600)
    },
    onBlur: () => { if (timer.current) commit() }
  })

  const off = slips(strides, steps).reduce<number>((worst, slip) => slip !== null && Math.abs(slip) > Math.abs(worst) ? slip : worst, 0)
  const measured = steps.some((step) => step !== null)
  return <div className="st-ground">
    <canvas ref={canvas} aria-hidden="true" />
    <div className="st-says" role="status">
      {measured ? <span className={Math.abs(off) > SLIP_LIMIT ? 'st-bad' : 'st-good'}>{Math.abs(off) > SLIP_LIMIT
        ? `컷이 바뀔 때 발이 최대 ${Math.abs(off)}px ${off < 0 ? '뒤로' : '앞으로'} 밀립니다` : `컷이 바뀔 때 발이 제자리에 있습니다 · 밀림 ${Math.abs(off)}px`}</span>
        : view.own ? null : <span className="st-warn">{!view.source ? '거리가 없습니다 · 한 바퀴 손잡이를 끌어 정해 주세요'
          : view.source === 'side' ? '옆모습과 같은 한 바퀴 거리입니다'
          : view.forward ? '발을 재지 못했습니다 · 모형 값. 눈금에 맞춰 주세요' : '앞뒤로 걷는 그림이라 발로 재지 못합니다 · 모형 값'}</span>}
      {uneven.size ? <span className="st-warn">발 간격이 고르지 않습니다 · 컷 {[...uneven].map((i) => i + 1).join(', ')}. 발을 손질한 뒤 다시 재는 편이 좋습니다</span> : null}
      {view.earlier ? <span className="st-warn">그림이 바뀌었습니다 · 전에 맞춘 한 바퀴 {Math.round(strideCycle(view.earlier))}px
        <button type="button" className="ws-btn" disabled={!!lockedWhy} onClick={() => work.save(view.earlier!)}>그대로 쓰기</button>
        <button type="button" className="ws-btn" disabled={!!lockedWhy} onClick={() => work.save(null)}>앱이 잰 거리 쓰기</button></span>
        : view.own ? <span>직접 맞춘 거리{view.source ? <button type="button" className="ws-btn" disabled={!!lockedWhy} onClick={() => work.save(null)}>앱이 잰 거리로</button> : null}</span> : null}
    </div>
    {/* Without any distance yet, the whole turn is set first. */}
    {saved?.map((stride, i) => <button key={view.frameIds[i]} ref={(el) => { grips.current[i] = el }} className="st-grip st-grip-cut"
      {...slider(`컷 ${i + 1}에서 나아가는 거리`, stride, setCut(i))} />)}
    <button ref={cycleGrip} className="st-grip st-grip-cycle" {...slider('한 바퀴에 나아가는 거리', cycle, setCycle)} />
    <label ref={chip} className="st-chip">한 바퀴 <input key={Math.round(cycle)} type="number" min={count} max={MOST_CYCLE} defaultValue={Math.round(cycle) || ''} disabled={!!lockedWhy}
      onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }}
      onBlur={({ currentTarget }) => {
        const value = currentTarget.valueAsNumber
        if (!(value >= count && value <= MOST_CYCLE)) { currentTarget.value = `${Math.round(cycle) || ''}`; return }
        if (Math.round(value) !== Math.round(cycle)) work.save(setCycle(strides, value))
      }} />px</label>
  </div>
}
