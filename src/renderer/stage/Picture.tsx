import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DIRECTION_WORDS, type DirectionPicture } from '../../shared/rig'
import type { CellPoint } from '../../shared/stages'
import { fitScale, useImageSize } from '../common/images'

export type Backdrop = 'dark' | 'light'

export interface Mark {
  key: string
  cell: CellPoint
  width?: number
  height?: number
  /** Short words beside the square (`1 살펴볼 곳`, `A 눈`), or null for a bare square. */
  label: string | null
  strong: boolean
}

function useBoxSize(ref: React.RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = (): void => setSize({ width: el.clientWidth, height: el.clientHeight })
    read()
    const observer = new ResizeObserver(read)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return size
}

const PAD = 32

/** A picture centred in its layer at a whole-number zoom, with marks on its cells. */
function Layer({ src, size, box, marks, children, style, oneToOne }: {
  src: string | null
  size: { width: number; height: number } | null
  box: { width: number; height: number }
  marks?: Mark[]
  children?: (scale: number) => React.ReactNode
  style?: React.CSSProperties
  /** Show the picture at 1×, one screen pixel per picture pixel, instead of zooming it to fit. */
  oneToOne?: boolean
}): React.JSX.Element {
  if (!size || box.width === 0) return <div className="pic-layer" style={style} />
  const scale = oneToOne ? 1 : fitScale(size, { width: Math.max(1, box.width - PAD * 2), height: Math.max(1, box.height - PAD * 2) })
  const w = size.width * scale
  const h = size.height * scale
  return (
    <div className="pic-layer" style={style}>
      <div className="pic-frame" style={{ width: w, height: h }}>
        {src ? <img className="px" src={src} alt="" width={w} height={h} draggable={false} /> : null}
        {children?.(scale)}
        {(marks ?? []).map((m) => (
          <MarkBox key={m.key} mark={m} scale={scale} />
        ))}
      </div>
    </div>
  )
}

function MarkBox({ mark, scale }: { mark: Mark; scale: number }): React.JSX.Element {
  const width = Math.max(6, (mark.width ?? 1) * scale)
  const height = Math.max(6, (mark.height ?? 1) * scale)
  const left = (mark.cell.x + (mark.width ?? 1) / 2) * scale - width / 2
  const top = (mark.cell.y + (mark.height ?? 1) / 2) * scale - height / 2
  return (
    <>
      <span className={mark.strong ? 'pic-mark pic-mark-strong' : 'pic-mark'} style={{ left: left - 2, top: top - 2, width: width + 4, height: height + 4 }} />
      {mark.label ? (
        <span className="pic-mark-label" style={{ left: left - 2, top: top + height + 6 }}>
          {mark.label}
        </span>
      ) : null}
    </>
  )
}

function Tag({ side, text }: { side: 'left' | 'right'; text: string }): React.JSX.Element {
  return <span className={`pic-tag pic-tag-${side}`}>{text}</span>
}

/** Before/after: the after picture is uncovered from the centre line; drag the line or use the arrow keys. */
export function Slider({ before, after, beforeLabel, afterLabel, marks, backdrop, beforeOverlay, afterOverlay }: {
  before: string | null
  after: string | null
  beforeLabel: string
  afterLabel: string
  marks: Mark[]
  backdrop: Backdrop
  /** Drawn over each picture at its zoom (U2: the joints of a 관절 run). */
  beforeOverlay?: (scale: number) => React.ReactNode
  afterOverlay?: (scale: number) => React.ReactNode
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const box = useBoxSize(ref)
  const beforeSize = useImageSize(before)
  const afterSize = useImageSize(after)
  const [pos, setPos] = useState(50)
  const drag = useRef(false)
  const move = (clientX: number): void => {
    const rect = ref.current?.getBoundingClientRect()
    if (!rect) return
    setPos(Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100)))
  }
  return (
    <div
      ref={ref}
      className={`pic pic-${backdrop}`}
      onPointerDown={(e) => {
        drag.current = true
        e.currentTarget.setPointerCapture(e.pointerId)
        move(e.clientX)
      }}
      onPointerMove={(e) => drag.current && move(e.clientX)}
      onPointerUp={() => {
        drag.current = false
      }}
    >
      <Layer src={before} size={beforeSize} box={box}>{beforeOverlay}</Layer>
      <Layer src={after} size={afterSize} box={box} marks={marks} style={{ clipPath: `inset(0 0 0 ${pos}%)` }}>{afterOverlay}</Layer>
      <div className="pic-line" style={{ left: `${pos}%` }}>
        <button
          type="button"
          className="pic-grip"
          aria-label="전후 비교 선"
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') setPos((p) => Math.max(0, p - 2))
            if (e.key === 'ArrowRight') setPos((p) => Math.min(100, p + 2))
          }}
        >
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14">
            <path d="M5 3 L1 7 L5 11 M9 3 L13 7 L9 11" />
          </svg>
        </button>
      </div>
      <Tag side="left" text={beforeLabel} />
      <Tag side="right" text={afterLabel} />
    </div>
  )
}

/** Two pictures next to each other, each fitted to its half. */
export function SideBySide({ left, right, leftLabel, rightLabel, leftMarks, rightMarks, backdrop, caption, oneToOne, leftOverlay, rightOverlay }: {
  left: string | null
  right: string | null
  leftLabel: string
  rightLabel: string
  leftMarks: Mark[]
  rightMarks: Mark[]
  backdrop: Backdrop
  caption: string | null
  oneToOne?: boolean
  leftOverlay?: (scale: number) => React.ReactNode
  rightOverlay?: (scale: number) => React.ReactNode
}): React.JSX.Element {
  return (
    <div className={`pic pic-${backdrop} pic-split`}>
      <Half src={left} label={leftLabel} marks={leftMarks} side="left" oneToOne={oneToOne} overlay={leftOverlay} />
      <Half src={right} label={rightLabel} marks={rightMarks} side="left" oneToOne={oneToOne} overlay={rightOverlay} />
      {caption ? <p className="pic-caption">{caption}</p> : null}
    </div>
  )
}

function Half({ src, label, marks, side, oneToOne, overlay }: {
  src: string | null; label: string; marks: Mark[]; side: 'left' | 'right'; oneToOne?: boolean; overlay?: (scale: number) => React.ReactNode
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const box = useBoxSize(ref)
  const size = useImageSize(src)
  return (
    <div ref={ref} className="pic-half">
      <Layer src={src} size={size} box={box} marks={marks} oneToOne={oneToOne}>{overlay}</Layer>
      <Tag side={side} text={label} />
    </div>
  )
}

/** One picture with marks; while `paint` is set the person paints cells to redo on it. */
export function Single({ src, label, marks, backdrop, paint, oneToOne }: {
  src: string | null
  label: string
  marks: Mark[]
  backdrop: Backdrop
  paint: { cells: CellPoint[]; onCell: PaintHandler } | null
  oneToOne?: boolean
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const box = useBoxSize(ref)
  const size = useImageSize(src)
  return (
    <div ref={ref} className={`pic pic-${backdrop}`}>
      <Layer src={src} size={size} box={box} marks={marks} oneToOne={oneToOne}>
        {(scale) => (paint && size ? <PaintLayer size={size} scale={scale} cells={paint.cells} onCell={paint.onCell} /> : null)}
      </Layer>
      <Tag side="left" text={label} />
      {!src ? <p className="pic-empty">아직 보여 줄 그림이 없습니다.</p> : null}
    </div>
  )
}

/** A cell pressed or dragged over; `corner` is the cell corner nearest the pointer (edge points, 0–width). */
export type PaintHandler = (cell: CellPoint, first: boolean, corner: CellPoint) => void

function PaintLayer({ size, scale, cells, onCell }: {
  size: { width: number; height: number }
  scale: number
  cells: CellPoint[]
  onCell: PaintHandler
}): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  const down = useRef(false)
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, size.width, size.height)
    ctx.fillStyle = 'rgba(249, 115, 22, 0.55)'
    for (const c of cells) ctx.fillRect(c.x, c.y, 1, 1)
  }, [cells, size])
  const at = (e: React.PointerEvent<HTMLCanvasElement>): CellPoint | null => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = Math.floor((e.clientX - rect.left) / scale)
    const y = Math.floor((e.clientY - rect.top) / scale)
    if (x < 0 || y < 0 || x >= size.width || y >= size.height) return null
    return { x, y }
  }
  const corner = (e: React.PointerEvent<HTMLCanvasElement>): CellPoint => {
    const rect = e.currentTarget.getBoundingClientRect()
    const clamp = (n: number, max: number): number => Math.min(max, Math.max(0, Math.round(n)))
    return { x: clamp((e.clientX - rect.left) / scale, size.width), y: clamp((e.clientY - rect.top) / scale, size.height) }
  }
  return (
    <canvas
      ref={canvas}
      className="pic-paint px"
      width={size.width}
      height={size.height}
      style={{ width: size.width * scale, height: size.height * scale }}
      onPointerDown={(e) => {
        down.current = true
        e.currentTarget.setPointerCapture(e.pointerId)
        const cell = at(e)
        if (cell) onCell(cell, true, corner(e))
      }}
      onPointerMove={(e) => {
        if (!down.current) return
        const cell = at(e)
        if (cell) onCell(cell, false, corner(e))
      }}
      onPointerUp={() => {
        down.current = false
      }}
    />
  )
}

/** A small picture fitted to a fixed box (cards, version strip). */
export function Mini({ src, width, height, marks }: { src: string | null; width: number; height: number; marks?: Mark[] }): React.JSX.Element {
  const size = useImageSize(src)
  if (!src || !size) return <span className="mini" style={{ width, height }} />
  const scale = fitScale(size, { width: width - 8, height: height - 8 })
  const img = <img className="px" src={src} alt="" width={size.width * scale} height={size.height * scale} draggable={false} />
  return (
    <span className="mini" style={{ width, height }}>
      {marks?.length ? (
        <span className="mini-frame" style={{ width: size.width * scale, height: size.height * scale }}>
          {img}
          {marks.map((m) => <MarkBox key={m.key} mark={m} scale={scale} />)}
        </span>
      ) : img}
    </span>
  )
}

/** Enlarged crop around one cell (고른 곳 확대). */
export function Crop({ src, cell, cells = 16, px = 80 }: { src: string | null; cell: CellPoint | null; cells?: number; px?: number }): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, px, px)
    if (!src || !cell) return
    const img = new Image()
    img.onload = () => {
      const scale = px / cells
      const sx = Math.max(0, Math.min(img.naturalWidth - cells, cell.x - Math.floor(cells / 2)))
      const sy = Math.max(0, Math.min(img.naturalHeight - cells, cell.y - Math.floor(cells / 2)))
      ctx.imageSmoothingEnabled = false
      ctx.clearRect(0, 0, px, px)
      ctx.drawImage(img, sx, sy, cells, cells, 0, 0, px, px)
      ctx.strokeStyle = '#f97316'
      ctx.lineWidth = 2
      ctx.strokeRect((cell.x - sx) * scale - 1, (cell.y - sy) * scale - 1, scale + 2, scale + 2)
    }
    img.src = src
  }, [src, cell, cells, px])
  return <canvas ref={canvas} className="crop" width={px} height={px} />
}

const DIRECTION_KIND_WORDS: Record<DirectionPicture['kind'], string> = { base: ' · 기준 그림', drawn: '', flip: ' · 좌우 뒤집음' }

/** 07 방향: every direction side by side with its name, the base first (the slider shows only one cut). */
/**
 * The pictures per direction in a row. `compare`: another version's row above, for 판 비교 (both rows the same size).
 * `marks`: check cells drawn on the picture of that frame (07 checks name the direction's frame).
 */
export function DirectionStrip({ pictures, label, backdrop, compare = null, marks = null }: {
  pictures: DirectionPicture[]
  label: string
  backdrop: Backdrop
  compare?: { pictures: DirectionPicture[]; label: string } | null
  marks?: { frameId: string; marks: Mark[] } | null
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const box = useBoxSize(ref)
  const gap = 16
  const count = Math.max(1, pictures.length, compare?.pictures.length ?? 0)
  // Room above for the tag and below for the names; two rows share the height.
  const rowHeight = compare ? (box.height - 64) / 2 - 64 : box.height - 120
  const side = Math.floor(Math.max(48, Math.min((box.width - gap * (count + 1)) / count, rowHeight)))
  const row = (list: DirectionPicture[], marked: boolean): React.JSX.Element => (
    <div className="dir-strip-row">
      {list.map((picture) => (
        <figure key={picture.direction} className="dir-pic">
          <Mini src={picture.preview} width={side} height={side}
            marks={marked && marks && picture.frameId === marks.frameId ? marks.marks : undefined} />
          <figcaption>{DIRECTION_WORDS[picture.direction]}{DIRECTION_KIND_WORDS[picture.kind]}</figcaption>
        </figure>
      ))}
    </div>
  )
  return (
    <div ref={ref} className={`pic pic-${backdrop}`}>
      <div className="dir-strip">
        {compare ? <p className="dir-strip-label">{compare.label}</p> : null}
        {compare ? row(compare.pictures, false) : null}
        {compare ? <p className="dir-strip-label">{label}</p> : null}
        {row(pictures, true)}
      </div>
      {compare ? null : <Tag side="left" text={label} />}
      {!pictures.length ? <p className="pic-empty">아직 보여 줄 방향 그림이 없습니다.</p> : null}
    </div>
  )
}
