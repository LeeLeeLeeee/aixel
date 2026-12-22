/**
 * M23 A: the 3D model view the 모형 editor and the 모형 동작 editor share, and the pieces both use around it. What a
 * drag does to the values (and which values it builds on) stays in each editor.
 */
import { useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction, type ReactNode } from 'react'
import type { Object3D } from 'three'
import type { PixelFrame } from './pixelFrame'
import { createMannequinView, type MannequinView, type Orbit, type RingTurn } from './mannequinView'

export const ROOT = 'root'
export const DIRECTION_WORDS: Record<string, string> = { s: '앞', sw: '왼앞', w: '왼옆', nw: '왼뒤', n: '뒤', ne: '오른뒤', e: '오른옆', se: '오른앞' }

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export interface Viewport {
  live: React.RefObject<HTMLCanvasElement | null>
  liveBox: React.RefObject<HTMLDivElement | null>
  viewer: React.RefObject<MannequinView | null>
  viewSize: { width: number; height: number }
}

/**
 * Makes the 3D view on the panel's canvas and keeps it the size of its box. The view is made again when `drag`
 * changes (each editor makes its `drag` once); `dragStart` and `dragEnd` are the ones given when it was made.
 */
export function useMannequinViewport(events: { dragStart: () => void; drag: (standIn: Object3D, turned: RingTurn) => void; dragEnd: () => void }): Viewport {
  const live = useRef<HTMLCanvasElement>(null)
  const liveBox = useRef<HTMLDivElement>(null)
  const viewer = useRef<MannequinView | null>(null)
  const [viewSize, setViewSize] = useState({ width: 0, height: 0 })
  const { drag } = events
  useLayoutEffect(() => {
    const canvas = live.current
    const box = liveBox.current
    if (!canvas || !box) return
    const created = createMannequinView(canvas, { dragStart: events.dragStart, drag: (standIn, turned) => drag(standIn, turned), dragEnd: events.dragEnd })
    viewer.current = created
    const resize = (): void => {
      created.resize(box.clientWidth, box.clientHeight)
      setViewSize({ width: box.clientWidth, height: box.clientHeight })
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(box)
    return () => {
      observer.disconnect()
      created.dispose()
      viewer.current = null
    }
    // The view is made again only for a new drag, as before the hook (see above).
  }, [drag])
  return { live, liveBox, viewer, viewSize }
}

/**
 * The 3D view panel: dragging an empty spot turns the view, a click picks the part under it, the wheel zooms. The
 * chosen angle's value sits beside its ring. Each editor can supply more context under the view.
 */
export function MannequinViewport({ viewport, setOrbit, onPick, onEmptyPick, ring, label, note, tabIndex, children }: {
  viewport: Viewport
  setOrbit: Dispatch<SetStateAction<Orbit>>
  onPick: (part: string) => void
  onEmptyPick?: () => void
  /** Where the ring's words go (the ring's point on screen), and the words; null shows none. */
  ring: { at: { x: number; y: number }; text: string } | null
  label?: string
  note?: string
  tabIndex?: number
  children?: ReactNode
}): React.JSX.Element {
  const { live, liveBox, viewer, viewSize } = viewport
  const turn = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  return (
    <div className="sc-live" ref={liveBox}>
      <canvas ref={live} className="sc-live-canvas" aria-label="3D 모형 보기" tabIndex={tabIndex}
        onPointerDown={(e) => {
          if (tabIndex !== undefined) e.currentTarget.focus({ preventScroll: true })
          if (viewer.current?.onHandle()) return
          turn.current = { x: e.clientX, y: e.clientY, moved: false }
        }}
        onPointerMove={(e) => {
          const t = turn.current
          if (!t) return
          const dx = e.clientX - t.x
          const dy = e.clientY - t.y
          if (!t.moved && Math.abs(dx) + Math.abs(dy) < 3) return
          if (!t.moved) e.currentTarget.setPointerCapture(e.pointerId)
          turn.current = { x: e.clientX, y: e.clientY, moved: true }
          setOrbit((o) => ({ ...o, azimuth: (o.azimuth - dx * 0.5 + 360) % 360, elevation: Math.max(-80, Math.min(89, o.elevation + dy * 0.5)) }))
        }}
        onPointerUp={(e) => {
          const t = turn.current
          turn.current = null
          if (t && !t.moved) {
            const hit = viewer.current?.pick(e.clientX, e.clientY)
            if (hit) onPick(hit)
            else onEmptyPick?.()
          }
        }}
        onPointerCancel={() => { turn.current = null }}
        onWheel={(e) => setOrbit((o) => ({ ...o, zoom: Math.max(0.3, Math.min(8, o.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1))) }))} />
      {ring ? <span className="mq-ring-label" style={{ left: Math.max(4, Math.min(viewSize.width - 150, ring.at.x + 18)), top: Math.max(4, Math.min(viewSize.height - 28, ring.at.y - 26)) }}>
        {ring.text}
      </span> : null}
      {label ? <span className="sc-view-label">{label}</span> : null}
      {note ? <span className="sc-view-note">{note}</span> : null}
      {children}
    </div>
  )
}

/** Draws a picture's cells on canvases, each `k` times the picture's size, with no smoothing (the 1x and zoomed boxes). */
export function drawScaled(cells: ImageData, canvases: readonly (readonly [HTMLCanvasElement | null, number, PixelFrame?])[]): void {
  const one = document.createElement('canvas')
  one.width = cells.width
  one.height = cells.height
  one.getContext('2d')?.putImageData(cells, 0, 0)
  for (const [canvas, k, frame] of canvases) {
    if (!canvas) continue
    const { x, y, width, height } = frame ?? { x: 0, y: 0, width: cells.width, height: cells.height }
    canvas.width = width * k
    canvas.height = height * k
    const context = canvas.getContext('2d')
    if (!context) continue
    context.imageSmoothingEnabled = false
    context.drawImage(one, x, y, width, height, 0, 0, canvas.width, canvas.height)
  }
}
