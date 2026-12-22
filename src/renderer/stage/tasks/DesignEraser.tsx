import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'

/** What the 시안 screen's bar and next button need from the eraser. */
export interface EraserState {
  /** Some cell was erased since it opened. */
  changed: boolean
  /** The last stroke can be taken back (one step). */
  canUndo: boolean
}

export interface EraserHandle {
  undo: () => void
  /** One byte per cell of the 시안 (row-major), 1 = erased. */
  erased: () => Uint8Array
}

/** One brush size for every 시안: about a 48th of its longer side, at least 2 cells. */
export function eraserRadius(width: number, height: number): number {
  return Math.max(2, Math.round(Math.max(width, height) / 48))
}

/**
 * W90 토리 ①: a round eraser over a 시안, in the canvas area. Cells under the brush become fully transparent, also
 * half-transparent ones (a floor shadow). The picture shown is only a preview: the cells erased are sent, and the app
 * clears them in the 시안's own PNG.
 */
export const DesignEraser = forwardRef<EraserHandle, { src: string; name: string; paint?: boolean; onState: (state: EraserState) => void }>(
  function DesignEraser({ src, name, paint, onState }, ref) {
    const canvas = useRef<HTMLCanvasElement>(null)
    const work = useRef<{ image: ImageData; mask: Uint8Array; before: { image: ImageData; mask: Uint8Array } | null; radius: number } | null>(null)
    const active = useRef<{ pointer: number; previous: NonNullable<typeof work.current>['before'] } | null>(null)
    const last = useRef<{ x: number; y: number } | null>(null)
    const [ring, setRing] = useState<{ x: number; y: number; size: number } | null>(null)
    const [ready, setReady] = useState(false)

    useEffect(() => {
      let live = true
      const picture = new Image()
      picture.onload = () => {
        const el = canvas.current
        const ctx = el?.getContext('2d', { willReadFrequently: true })
        if (!live || !el || !ctx) return
        el.width = picture.naturalWidth
        el.height = picture.naturalHeight
        ctx.drawImage(picture, 0, 0)
        work.current = { image: ctx.getImageData(0, 0, el.width, el.height), mask: new Uint8Array(el.width * el.height), before: null,
          radius: eraserRadius(el.width, el.height) }
        setReady(true)
        onState({ changed: false, canUndo: false })
      }
      picture.src = src
      return () => { live = false }
    }, [src])

    const draw = (): void => {
      const ctx = canvas.current?.getContext('2d')
      if (ctx && work.current) ctx.putImageData(work.current.image, 0, 0)
    }

    useImperativeHandle(ref, () => ({
      undo: () => {
        const w = work.current
        if (!w?.before) return
        w.image = w.before.image
        w.mask = w.before.mask
        w.before = null
        draw()
        onState({ changed: w.mask.some(Boolean), canUndo: false })
      },
      erased: () => work.current?.mask.slice() ?? new Uint8Array()
    }), [onState])

    const cell = (event: React.PointerEvent<HTMLCanvasElement>) => {
      const el = event.currentTarget
      const box = el.getBoundingClientRect()
      return { x: (event.clientX - box.left) * el.width / box.width, y: (event.clientY - box.top) * el.height / box.height }
    }
    const eraseDot = (cx: number, cy: number): void => {
      const w = work.current
      if (!w) return
      const { width, height, data } = w.image
      const r = w.radius
      for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(height - 1, Math.ceil(cy + r)); y++) {
        for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(width - 1, Math.ceil(cx + r)); x++) {
          if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > r * r) continue
          const index = y * width + x
          if (w.mask[index]) continue
          w.mask[index] = 1
          if (paint) {
            data[index * 4] = (data[index * 4] + 255) / 2
            data[index * 4 + 1] /= 2
            data[index * 4 + 2] = (data[index * 4 + 2] + 200) / 2
            data[index * 4 + 3] = 255
          } else data.fill(0, index * 4, index * 4 + 4)
        }
      }
    }
    const eraseTo = (to: { x: number; y: number }): void => {
      const from = last.current ?? to
      const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / Math.max(1, (work.current?.radius ?? 2) / 2)))
      for (let i = 1; i <= steps; i++) eraseDot(from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps)
      last.current = to
      draw()
    }
    const showRing = (event: React.PointerEvent<HTMLCanvasElement>): void => {
      const el = event.currentTarget
      const box = el.getBoundingClientRect()
      const parent = el.parentElement?.getBoundingClientRect()
      if (!parent || !work.current) return
      setRing({ x: event.clientX - parent.left, y: event.clientY - parent.top, size: work.current.radius * 2 * box.width / el.width })
    }

    const cancel = (): void => {
      const w = work.current
      if (!active.current || !w?.before) return
      w.image = w.before.image
      w.mask = w.before.mask
      w.before = active.current.previous
      active.current = null
      last.current = null
      draw()
    }

    return (
      <div className="dw-eraser">
        <canvas ref={canvas} aria-label={`${name} ${paint ? '고칠 곳 칠하기' : '지우개'}`} className="dw-eraser-canvas"
          tabIndex={0} onKeyDown={(event) => { if (event.key === 'Escape') cancel() }}
          onPointerCancel={cancel}
          onPointerDown={(event) => {
            const w = work.current
            if (!w || active.current || event.button !== 0) return
            event.currentTarget.focus()
            active.current = { pointer: event.pointerId, previous: w.before }
            event.currentTarget.setPointerCapture(event.pointerId)
            w.before = { image: new ImageData(new Uint8ClampedArray(w.image.data), w.image.width, w.image.height), mask: w.mask.slice() }
            last.current = null
            eraseTo(cell(event))
          }}
          onPointerMove={(event) => {
            showRing(event)
            if (active.current?.pointer === event.pointerId && last.current) eraseTo(cell(event))
          }}
          onPointerUp={(event) => {
            if (active.current?.pointer !== event.pointerId) return
            active.current = null
            last.current = null
            onState({ changed: !!work.current?.mask.some(Boolean), canUndo: true })
          }}
          onPointerLeave={() => setRing(null)} />
        {ready && ring ? <span className="dw-eraser-ring" aria-hidden="true"
          style={{ left: ring.x - ring.size / 2, top: ring.y - ring.size / 2, width: ring.size, height: ring.size }} /> : null}
      </div>
    )
  }
)
