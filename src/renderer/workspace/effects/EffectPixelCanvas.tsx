import type { RefObject } from 'react'
import { DesignReferenceWindow, type ReferenceControl } from '../../common/DesignReference'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { linePoints } from '../../../core/methods/pixel/tools/line'
import type { ValueTouchPixel } from '../../../shared/effects/touches'

type Point = Pick<ValueTouchPixel, 'x' | 'y'>

export function EffectPixelCanvas({ reference, host, label, width, height, picture, fill, color, disabled, onPaint }: {
  reference: ReferenceControl; host: RefObject<HTMLDivElement | null>
  label: string; width: number; height: number; picture?: string; fill?: string
  color: string | null; disabled: boolean
  onPaint: (pixels: ValueTouchPixel[], png: string) => void
}): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  const stroke = useRef<{ id: number; last: Point; pixels: Map<number, ValueTouchPixel> } | null>(null)
  const original = useRef<ImageData | null>(null)
  const [loaded, setLoaded] = useState<string | undefined>(undefined)
  const source = picture ?? fill ?? 'empty'

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    let active = true
    stroke.current = null
    ctx.clearRect(0, 0, width, height)
    const ready = (): void => {
      original.current = ctx.getImageData(0, 0, width, height)
      setLoaded(source)
    }
    if (fill) { ctx.fillStyle = fill; ctx.fillRect(0, 0, width, height) }
    if (!picture) { ready(); return }
    const image = new Image()
    image.onload = () => { if (active) { ctx.drawImage(image, 0, 0); ready() } }
    image.src = picture
    return () => { active = false }
  }, [picture, fill, source, width, height])

  function point(event: PointerEvent<HTMLCanvasElement>): Point {
    const rect = event.currentTarget.getBoundingClientRect()
    return {
      x: Math.min(width - 1, Math.max(0, Math.floor((event.clientX - rect.left) * width / rect.width))),
      y: Math.min(height - 1, Math.max(0, Math.floor((event.clientY - rect.top) * height / rect.height)))
    }
  }

  function move(event: PointerEvent<HTMLCanvasElement>): void {
    const active = stroke.current
    if (active?.id !== event.pointerId) return
    const ctx = event.currentTarget.getContext('2d')
    if (!ctx) return
    const next = point(event)
    for (const { x, y } of linePoints(active.last, next)) {
      active.pixels.set(y * width + x, { x, y, color })
      ctx.clearRect(x, y, 1, 1)
      if (color) { ctx.fillStyle = color; ctx.fillRect(x, y, 1, 1) }
    }
    active.last = next
  }

  return <><canvas ref={canvas} className="d4-pixel-canvas" width={width} height={height}
    style={{ '--pixel-ratio': width / height } as React.CSSProperties}
    aria-label={label} aria-disabled={disabled || loaded !== source} onPointerDown={(event) => {
      if (event.button !== 0 || disabled || loaded !== source || stroke.current) return
      event.currentTarget.setPointerCapture(event.pointerId)
      stroke.current = { id: event.pointerId, last: point(event), pixels: new Map() }
      move(event)
    }} onPointerMove={move} onPointerUp={(event) => {
      const active = stroke.current
      if (active?.id !== event.pointerId) return
      move(event)
      stroke.current = null
      onPaint([...active.pixels.values()], event.currentTarget.toDataURL())
    }} onLostPointerCapture={() => {
      if (stroke.current && original.current) canvas.current?.getContext('2d')?.putImageData(original.current, 0, 0)
      stroke.current = null
    }} />
    <DesignReferenceWindow control={reference} host={host} viewport={host} art={canvas} />
  </>
}
