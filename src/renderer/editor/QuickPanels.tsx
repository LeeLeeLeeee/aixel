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

const ROW_H = 30
const COL_W = 150
const GAP = 6

/**
 * M13a. The area actions near the selection, in picture pixels. It tries beside it (as a column) and below and above it
 * (as a row), then beside the whole picture and along the pane's top and bottom, and takes the first place that covers
 * the fewest painted cells; past the picture's edge it covers none. M14e: the row stays inside the part of the picture pane that is in view, and folds
 * onto two lines when the pane is narrower than one line, so no action ends up under the side panels.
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
  const [rowW, setRowW] = useState(740)
  const [rowH, setRowH] = useState(ROW_H)
  // The pane's visible span in picture pixels (the picture may be scrolled, or centred in a wider pane).
  const [seen, setSeen] = useState<{ left: number; right: number; top: number; bottom: number } | null>(null)
  // The widest scroll bar the pane has shown, always kept out of the span: a row that brings the bar and then fits
  // without it must not measure two widths in turn (M14e review: the pane flipped 649↔664 and React gave up).
  const scrollBar = useRef(0)
  const colH = actions.length * 26 + 8
  const artW = width * zoom
  const selLeft = (flip ? width - sel.x - sel.width : sel.x) * zoom
  const selTop = sel.y * zoom
  const selRight = selLeft + sel.width * zoom
  const selBottom = selTop + sel.height * zoom
  // A row may hang past the picture's left edge into the pane; the scroll box cuts off only what is left of its start.
  const lo = seen ? seen.left + GAP : 0
  const hi = seen ? seen.right - GAP : artW
  const rowLeft = Math.max(Math.min(lo, hi - rowW), Math.min(selLeft, Math.max(lo, hi - rowW)))
  const covered = (left: number, top: number, w: number, h: number): number => {
    let n = 0
    const y0 = Math.max(0, Math.floor(top / zoom))
    const y1 = Math.min(height, Math.ceil((top + h) / zoom))
    const x0 = Math.max(0, Math.floor(left / zoom))
    const x1 = Math.min(width, Math.ceil((left + w) / zoom))
    for (let y = y0; y < y1; y++) {
      for (let sx = x0; sx < x1; sx++) if (cells[y * width + (flip ? width - 1 - sx : sx)]) n++
    }
    return n
  }
  // A column is pulled up into the pane's visible span; one taller than the pane gives way to a row.
  const colFits = !seen || colH + 2 * GAP <= seen.bottom - seen.top
  const colTop = seen && colFits ? Math.max(seen.top + GAP, Math.min(selTop, seen.bottom - GAP - colH)) : selTop
  const places = [
    { col: true, left: selRight + GAP, top: colTop },
    { col: false, left: rowLeft, top: selBottom + GAP },
    { col: false, left: rowLeft, top: selTop - rowH - GAP },
    { col: true, left: selLeft - COL_W - GAP, top: colTop },
    { col: true, left: -COL_W - GAP, top: colTop },
    { col: true, left: artW + GAP, top: colTop },
    ...(seen ? [{ col: false, left: rowLeft, top: seen.top + GAP }, { col: false, left: rowLeft, top: seen.bottom - rowH - GAP }] : [])
  ]
    // Only what the pane shows (a row is already pulled into its width).
    .filter((p) => p.col ? colFits && p.left >= lo && p.left + COL_W <= hi : !seen || (p.top >= seen.top && p.top + rowH <= seen.bottom))
  const best = (places.length > 0 ? places : [{ col: true, left: selRight + GAP, top: selTop }])
    .map((p) => ({ ...p, n: covered(p.left, p.top, p.col ? COL_W : rowW, p.col ? colH : rowH) }))
    .reduce((a, b) => (b.n < a.n ? b : a))
  useLayoutEffect(() => {
    const el = box.current
    const art = el?.offsetParent
    const pane = art?.parentElement
    if (el && art instanceof HTMLElement && pane) {
      scrollBar.current = Math.max(scrollBar.current, pane.offsetWidth - pane.clientWidth)
      const left = pane.scrollLeft - art.offsetLeft
      const right = left + pane.offsetWidth - scrollBar.current
      const top = pane.scrollTop - art.offsetTop
      const bottom = top + pane.offsetHeight - scrollBar.current
      if (seen?.left !== left || seen.right !== right || seen.top !== top || seen.bottom !== bottom) setSeen({ left, right, top, bottom })
    }
    if (best.col || !el) return
    if (el.offsetWidth !== rowW) setRowW(el.offsetWidth)
    if (el.offsetHeight !== rowH) setRowH(el.offsetHeight)
  })
  return (
    <div
      ref={box}
      role="toolbar"
      aria-label="고른 영역"
      aria-orientation={best.col ? 'vertical' : 'horizontal'}
      className={best.col ? 'ed-region ed-region-col' : 'ed-region'}
      style={{ left: best.left, top: best.top, width: best.col ? COL_W : undefined, maxWidth: best.col || !seen ? undefined : Math.max(COL_W, seen.right - seen.left - 2 * GAP) }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {actions.map((a) => (
        <button key={a.id} type="button" className="ed-region-btn" disabled={a.why !== null} title={a.why ?? (a.keys ? `${a.label} (${a.keys})` : a.label)} onClick={a.run}>
          {a.label}
          {a.keys ? <span className="ed-region-key">{a.keys}</span> : null}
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
