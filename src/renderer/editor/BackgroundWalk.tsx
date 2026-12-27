import { useEffect, useRef, useState, type PointerEvent } from 'react'
import type { PaintLayer } from '../../shared/paint'
import { context } from './paintRaster'
import walkUrl from './tol-walk.png'

const hero = new Image()
hero.src = walkUrl

export function dragSpeed(speed: number, dx: number, x: number, front: boolean) {
  return Math.min(front ? 2.5 : 1, Math.max(front ? 1 : 0, Math.round((speed - dx / x) * 20) / 20))
}

type Props = {
  layers: PaintLayer[]
  pictures: HTMLCanvasElement[]
  screen: number
  speeds: number[]
  disabled: boolean
  change(index: number, speed: number): void
  commit(): void
}

export function BackgroundWalk({ layers, pictures, screen, speeds, disabled, change, commit }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ i: number; start: number; scale: number; speed: number; x: number } | null>(null)
  const { width, height } = pictures[0]
  const [x, seek] = useState(0)
  const [play, walk] = useState(false)
  const [held, hold] = useState<number | null>(null)
  const end = Math.max(screen, width - screen)
  useEffect(() => {
    if (!play) return
    const start = performance.now()
    let frame = 0
    const origin = x
    function tick(now: number) {
      const next = origin + screen * (now - start) / 5000
      seek(Math.round(Math.min(end, next)))
      if (next >= end) return walk(false)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [play, end, screen])
  const offset = (i: number) => Math.round(x * speeds[i])
  useEffect(() => {
    const ctx = context(ref.current!)
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, screen, height)
    const draw = (i: number) => {
      const left = -offset(i)
      ctx.drawImage(pictures[i], left, 0)
      if (!layers[i].depth!.repeat) return
      for (let tx = left + width; tx < screen; tx += width) ctx.drawImage(pictures[i], tx, 0)
    }
    layers.forEach((l, i) => { if (!l.depth!.front) draw(i) })
    const side = Math.round(height * 64 / 270)
    const cut = Math.floor(x * 48 / screen) % 6
    if (hero.naturalWidth) ctx.drawImage(hero, cut * 64, 0, 64, 64, Math.floor((screen - side) / 2), Math.round(height * .81) - side, side, side)
    layers.forEach((l, i) => { if (l.depth!.front) draw(i) })
  }, [layers, pictures, x, speeds, screen, height, width])

  function start(e: PointerEvent<HTMLCanvasElement>) {
    if (disabled) return
    const rect = e.currentTarget.getBoundingClientRect()
    const scale = Math.min(rect.width / screen, rect.height / height)
    const u = Math.floor((e.clientX - rect.left - rect.width / 2) / scale + screen / 2)
    const v = Math.floor((e.clientY - rect.top - rect.height / 2) / scale + height / 2)
    if (u < 0 || u >= screen || v < 0 || v >= height) return
    for (let i = layers.length - 1; i >= 0; i--) {
      const at = u + offset(i)
      if (!layers[i].depth!.repeat && at >= width) continue
      if (!context(pictures[i]).getImageData(at % width, v, 1, 1).data[3]) continue
      const camera = x < screen / 4 ? Math.round(end / 2) : x
      walk(false)
      seek(camera)
      hold(i)
      change(i, speeds[i])
      drag.current = { i, speed: speeds[i], x: camera, start: e.clientX, scale }
      e.currentTarget.setPointerCapture(e.pointerId)
      break
    }
  }
  function move(e: PointerEvent<HTMLCanvasElement>) {
    if (!drag.current) return
    const { i, speed, x, start, scale } = drag.current
    change(i, dragSpeed(speed, (e.clientX - start) / scale, x, layers[i].depth!.front))
  }
  function stop() {
    if (!drag.current) return
    drag.current = null
    hold(null)
    commit()
  }
  return <>
    <div className="bg-stage bg-walk">
      <canvas ref={ref} width={screen} height={height} onPointerDown={start} onPointerMove={move} onLostPointerCapture={stop} />
      {held !== null && <strong>{layers[held].name} · 화면이 1칸 갈 때 {speeds[held]}칸</strong>}
    </div>
    <div className="bg-foot">
      <button className="btn" onClick={() => { if (x >= end) seek(0); walk(!play) }}>{play ? 'Ⅱ 멈춤' : '▶ 걷기'}</button>
      <input aria-label="화면 위치" type="range" min={0} max={end} value={x} onChange={e => { walk(false); seek(Number(e.target.value)) }} />
      <span>{x}칸</span>
    </div>
  </>
}
