import { useLayoutEffect, useRef, useState } from 'react'
import type { Rect } from '../../core/methods/pixel/tools'

/** M13a. A small window by the mouse (팔레트, 도구). It floats over the screen, so nothing else moves while it is open. */
export function CursorPop({ at, label, onClose, children }: { at: { x: number; y: number }; label: string; onClose: () => void; children: React.ReactNode }): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  // Measured before paint: next to the pointer, pulled back inside the window at the edges.
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    const left = Math.max(8, Math.min(at.x + 14, window.innerWidth - w - 8))
    const top = Math.max(8, Math.min(at.y + 14, window.innerHeight - h - 8))
    setPos({ left, top })
  }, [at.x, at.y])
  return (
    <>
      {/* Clicking outside only closes: it never reaches the picture, and the wheel does not zoom while open. */}
      <div
        className="ed-pop-shade"
        onPointerDown={(e) => {
          e.preventDefault()
          onClose()
        }}
        onWheel={(e) => e.stopPropagation()}
      />
      <div ref={box} role="group" aria-label={label} className="ed-pop" style={{ left: pos?.left ?? at.x + 14, top: pos?.top ?? at.y + 14, visibility: pos ? 'visible' : 'hidden' }}>
        {children}
      </div>
    </>
  )
}

export function PalettePop({ palette, color, onPick }: { palette: string[]; color: string | null; onPick: (hex: string) => void }): React.JSX.Element {
  return (
    <>
      <p className="ed-pop-head">
        팔레트 · 칠할 색 <span className="mono">{color ?? '없음'}</span>
      </p>
      <div className="ed-pop-swatches">
        {palette.map((hex) => (
          <button key={hex} type="button" aria-label={hex} aria-pressed={hex === color} className="ed-pop-swatch" style={{ background: hex, color: textOn(hex) }} onClick={() => onPick(hex)}>
            {hex === color ? '고름' : ''}
          </button>
        ))}
      </div>
      <p className="ed-pop-foot">색을 누르면 닫힘 · Esc나 바깥을 눌러도 닫힘</p>
    </>
  )
}

export interface PopTool {
  id: string
  label: string
  d: string
  key?: string
}

export function ToolPop({ tools, tool, onPick }: { tools: PopTool[]; tool: string; onPick: (id: string) => void }): React.JSX.Element {
  return (
    <>
      <p className="ed-pop-head">도구</p>
      <div className="ed-pop-tools">
        {tools.map((t) => (
          <button key={t.id} type="button" aria-pressed={t.id === tool} className="ed-pop-tool" onClick={() => onPick(t.id)}>
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20">
              <path d={t.d} />
            </svg>
            <span>{t.label}</span>
            <span className="ed-pop-key">{t.id === tool ? '지금' : t.key ? t.key.toUpperCase() : ''}</span>
          </button>
        ))}
      </div>
    </>
  )
}

export interface RegionAction {
  id: string
  label: string
  keys: string
  /** Why it is off, or null. */
  why: string | null
  run: () => void
}

const BAR_H = 30
const GAP = 6

/**
 * M13a. The row of area actions next to the selection, in picture coordinates. It goes above or below the area,
 * whichever covers fewer painted cells (outside the picture covers none).
 */
export function RegionBar({ sel, zoom, flip, width, height, cells, actions }: {
  sel: Rect
  zoom: number
  flip: boolean
  width: number
  height: number
  cells: (string | null)[]
  actions: RegionAction[]
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const [barW, setBarW] = useState(560)
  useLayoutEffect(() => {
    if (box.current && box.current.offsetWidth !== barW) setBarW(box.current.offsetWidth)
  })
  const artW = width * zoom
  const selLeft = (flip ? width - sel.x - sel.width : sel.x) * zoom
  const left = Math.max(Math.min(0, artW - barW), Math.min(selLeft, Math.max(0, artW - barW)))
  const above = sel.y * zoom - BAR_H - GAP
  const below = (sel.y + sel.height) * zoom + GAP
  const covered = (top: number): number => {
    let n = 0
    const y0 = Math.max(0, Math.floor(top / zoom))
    const y1 = Math.min(height, Math.ceil((top + BAR_H) / zoom))
    const x0 = Math.max(0, Math.floor(left / zoom))
    const x1 = Math.min(width, Math.ceil((left + barW) / zoom))
    for (let y = y0; y < y1; y++) {
      for (let sx = x0; sx < x1; sx++) if (cells[y * width + (flip ? width - 1 - sx : sx)]) n++
    }
    return n
  }
  const top = covered(below) < covered(above) ? below : above
  return (
    <div ref={box} role="toolbar" aria-label="고른 영역" className="ed-region" style={{ left, top }} onPointerDown={(e) => e.stopPropagation()}>
      {actions.map((a) => (
        <button key={a.id} type="button" className="ed-region-btn" disabled={a.why !== null} title={a.why ?? `${a.label} (${a.keys})`} onClick={a.run}>
          {a.label}
          <span className="ed-region-key">{a.keys}</span>
        </button>
      ))}
    </div>
  )
}

/** Black or white text, whichever reads on the swatch. */
function textOn(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16)
  const lum = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)
  return lum > 140 ? '#000000' : '#ffffff'
}
