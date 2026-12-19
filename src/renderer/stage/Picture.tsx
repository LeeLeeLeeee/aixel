import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DIRECTION_WORDS, type DirectionPicture } from '../../shared/rig'
import type { CleanCellSpan } from '../../shared/runs'
import type { CellPoint } from '../../shared/stages'
import { fitScale, loadImage, pixels, useImageSize } from '../common/images'
import { OpacityControl } from '../common/OpacityControl'
import type { CanvasBackground } from '../editor/canvasDisplay'
import { useDesignPlacement, type Box } from './designPlacement'

export type Backdrop = 'dark' | 'light' | CanvasBackground

/**
 * W75real-26: the cells a 부위 run changed, as bare squares (none past `max`, the slider shows them). A name tag would
 * cover the few cells of a small part; the line under the picture says what the squares are.
 */
export function partRunMarks(cells: readonly CellPoint[], max: number): Mark[] {
  return cells.length > max ? [] : cells.map((cell, i) => ({ key: `r${i}`, cell, label: null, strong: true }))
}

export interface Mark {
  key: string
  cell: CellPoint
  width?: number
  height?: number
  spans?: CleanCellSpan[]
  outline?: boolean
  location?: boolean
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
function Layer({ src, size, box, marks, children, style, oneToOne, sharedScale, placement, upper }: {
  src: string | null
  size: { width: number; height: number } | null
  box: { width: number; height: number }
  marks?: Mark[]
  children?: (scale: number) => React.ReactNode
  style?: React.CSSProperties
  /** Show the picture at 1×, one screen pixel per picture pixel, instead of zooming it to fit. */
  oneToOne?: boolean
  sharedScale?: number
  placement?: { source: Box; placed: Box; width: number; height: number }
  upper?: boolean
}): React.JSX.Element {
  if (!size || box.width === 0) return <div className="pic-layer" style={style} />
  const scale = sharedScale ?? (oneToOne ? 1 : fitScale(size, { width: Math.max(1, box.width - PAD * 2), height: Math.max(1, box.height - PAD * 2) }))
  const w = (placement?.width ?? size.width) * scale
  const h = (placement?.height ?? size.height) * scale
  const { source, placed } = placement ?? {}
  return (
    <div className={upper ? 'pic-layer pic-upper' : 'pic-layer'} style={style}>
      <div className="pic-frame" style={{ width: w, height: h }}>
        {src && source && placed ? (
          <div className="pic-crop" style={{ left: placed.x * scale, top: placed.y * scale, width: placed.width * scale, height: placed.height * scale }}>
            <img className="px" src={src} alt="" draggable={false} style={{
              left: -source.x * placed.width * scale / source.width,
              top: -source.y * placed.height * scale / source.height,
              width: size.width * placed.width * scale / source.width,
              height: size.height * placed.height * scale / source.height
            }} />
          </div>
        ) : src ? <img className="px" src={src} alt="" width={w} height={h} draggable={false} /> : null}
        {children?.(scale)}
        {(marks ?? []).map((m) => (
          <MarkBox key={m.key} mark={m} size={size} scale={scale} />
        ))}
      </div>
    </div>
  )
}

type PictureSize = { width: number; height: number }

export function useCleanupColorSpans(src: string | null, color: string | null): CleanCellSpan[] {
  const [marked, setMarked] = useState<{ src: string; color: string; spans: CleanCellSpan[] } | null>(null)
  useEffect(() => {
    if (!src || !color) return
    let live = true
    void loadImage(src).then((image) => {
      if (!live) return
      const { data, width, height } = pixels(image)
      const rgb = Number.parseInt(color.slice(1), 16)
      const spans: CleanCellSpan[] = []
      for (let y = 0; y < height; y++) {
        let start = -1
        for (let x = 0; x <= width; x++) {
          const i = (y * width + x) * 4
          const match = x < width && data[i + 3] > 0 && ((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]) === rgb
          if (match && start === -1) start = x
          if (!match && start !== -1) {
            spans.push({ x: start, y, width: x - start })
            start = -1
          }
        }
      }
      setMarked({ src, color, spans })
    }).catch(() => { if (live) setMarked(null) })
    return () => { live = false }
  }, [src, color])
  return marked && marked.src === src && marked.color === color ? marked.spans : []
}

export function drawCellMarks(context: CanvasRenderingContext2D, size: PictureSize, spans: CleanCellSpan[], scale: number, outline = false, location = false): void {
  const { width, height } = context.canvas
  const dark = 'rgba(0, 0, 0, 0.8)'
  const light = location ? '#fbbf24' : 'rgba(255, 255, 255, 0.8)'
  context.clearRect(0, 0, width, height)
  if (scale > 2) {
    if (outline) {
      context.lineWidth = 1
      for (const span of spans) {
        const x = span.x * scale + 0.5
        const y = span.y * scale + 0.5
        context.strokeStyle = dark
        context.strokeRect(x, y, span.width * scale - 1, scale - 1)
        context.fillStyle = light
        context.fillRect(x + 0.5, y + scale - 1.5, span.width * scale - 2, 1)
      }
      return
    }
    const edge = scale >= 4 ? 2 : 1
    for (const [offset, color] of [[0, dark], [scale - edge, light]] as const) {
      context.fillStyle = color
      context.beginPath()
      for (const span of spans) context.rect(span.x * scale, span.y * scale + offset, span.width * scale, edge)
      context.fill()
    }
    return
  }

  // Repeat a two-tone pattern across all marked pixels, with a gap showing the picture or paint below.
  const tile = context.canvas.ownerDocument.createElement('canvas')
  tile.width = tile.height = 2
  const tileContext = tile.getContext('2d')
  if (!tileContext) return
  tileContext.fillStyle = dark
  tileContext.fillRect(0, 0, 1, 1)
  tileContext.fillStyle = light
  tileContext.fillRect(1, 0, 1, 1)
  tileContext.fillRect(0, 1, 1, 1)
  const pattern = context.createPattern(tile, 'repeat')
  if (!pattern) return

  const minSize = scale < 2 ? 3 : 2
  context.fillStyle = pattern
  context.beginPath()
  for (const span of spans) {
    if (span.x >= size.width || span.y >= size.height) continue
    const left = Math.floor(span.x * scale)
    const right = Math.ceil(Math.min(size.width, span.x + span.width) * scale)
    const markWidth = Math.min(width, Math.max(minSize, right - left))
    const x = Math.max(0, Math.min(width - markWidth, Math.floor((left + right - markWidth) / 2)))
    const y = Math.max(0, Math.min(height - minSize, Math.floor(span.y * scale) - (scale < 2 ? 1 : 0)))
    context.rect(x, y, markWidth, minSize)
  }
  context.fill()
}

function CellMarks({ spans, size: { width, height }, scale, outline, location }: {
  spans: CleanCellSpan[]; size: PictureSize; scale: number; outline?: boolean; location?: boolean
}): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  const minSize = scale < 2 ? 3 : 2
  const displayWidth = Math.max(minSize, Math.round(width * scale))
  const displayHeight = Math.max(minSize, Math.round(height * scale))
  useEffect(() => {
    const context = ref.current?.getContext('2d')
    if (context) drawCellMarks(context, { width, height }, spans, scale, outline, location)
  }, [width, height, scale, spans, outline, location])
  return <canvas ref={ref} className="pic-cell-marks px" width={displayWidth} height={displayHeight} aria-hidden="true" />
}

export function MarkBox({ mark, size, scale }: { mark: Mark; size: PictureSize; scale: number }): React.JSX.Element {
  const width = Math.max(6, (mark.width ?? 1) * scale)
  const height = Math.max(6, (mark.height ?? 1) * scale)
  const left = (mark.cell.x + (mark.width ?? 1) / 2) * scale - width / 2
  const top = (mark.cell.y + (mark.height ?? 1) / 2) * scale - height / 2
  return (
    <>
      {mark.spans ? <CellMarks spans={mark.spans} size={size} scale={scale} outline={mark.outline} location={mark.location} /> : (
        <span className={mark.strong ? 'pic-mark pic-mark-strong' : 'pic-mark'} style={{ left: left - 2, top: top - 2, width: width + 4, height: height + 4 }} />
      )}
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

type Pair = {
  before: string | null
  after: string | null
  beforeLabel: string
  afterLabel: string
  marks: Mark[]
  marksAboveCompare?: boolean
  locations?: Mark
  backdrop: Backdrop
  /** Drawn over each picture at its zoom (U2: the joints of a 관절 run). */
  beforeOverlay?: (scale: number) => React.ReactNode
  afterOverlay?: (scale: number) => React.ReactNode
  /** The unmodified 02 result supplies the placed body, even when its finished preview is shown. */
  pixelPlacement?: string | null
}

/** A wipe or an opacity overlay, using a common frame scale and origin. */
export function Slider({ before, after, beforeLabel, afterLabel, marks, marksAboveCompare, locations, backdrop, beforeOverlay, afterOverlay,
  pixelPlacement, opacity, oneToOne, side }: Pair & {
  opacity?: number
  oneToOne?: boolean
  side?: number
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const box = useBoxSize(ref)
  const beforeSize = useImageSize(before)
  const afterSize = useImageSize(after)
  const design = useDesignPlacement(pixelPlacement ? before : null, pixelPlacement ?? null)
  const sharedSize = design && afterSize ? afterSize : {
    width: Math.max(beforeSize?.width ?? 1, afterSize?.width ?? 1),
    height: Math.max(beforeSize?.height ?? 1, afterSize?.height ?? 1)
  }
  const pad = side === undefined ? PAD : 0
  const scale = oneToOne ? 1 : fitScale(sharedSize, { width: Math.max(1, box.width - 2 * pad), height: Math.max(1, box.height - 2 * pad) })
  const overlay = opacity !== undefined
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
      className={`pic pic-${backdrop}${overlay ? ' pic-overlay' : ''}`}
      style={side === undefined ? undefined : { width: side, height: side }}
      onPointerDown={overlay ? undefined : (e) => {
        drag.current = true
        e.currentTarget.setPointerCapture(e.pointerId)
        move(e.clientX)
      }}
      onPointerMove={overlay ? undefined : (e) => drag.current && move(e.clientX)}
      onLostPointerCapture={() => {
        drag.current = false
      }}
    >
      <Layer src={before} size={beforeSize} box={box} sharedScale={scale} placement={design && afterSize ? { ...design, ...afterSize } : undefined}
        style={overlay ? undefined : { clipPath: `inset(0 ${100 - pos}% 0 0)` }}>{beforeOverlay}</Layer>
      <Layer src={after} size={afterSize} box={box} marks={marksAboveCompare ? undefined : marks} sharedScale={scale} upper
        style={overlay ? { opacity: opacity / 100 } : { clipPath: `inset(0 0 0 ${pos}%)` }}>{afterOverlay}</Layer>
      {marksAboveCompare || locations ? (
        <Layer src={null} size={afterSize} box={box} marks={[...(marksAboveCompare ? marks : []), ...(locations ? [locations] : [])]}
          sharedScale={scale} style={{ pointerEvents: 'none' }} />
      ) : null}
      {overlay ? null : <div className="pic-line" style={{ left: `${pos}%` }}>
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
      </div>}
      {beforeLabel ? <Tag side="left" text={beforeLabel} /> : null}
      {afterLabel ? <Tag side="right" text={afterLabel} /> : null}
    </div>
  )
}

export type CompareMode = 'wipe' | 'split' | '1x' | 'overlay'

export function PicturePair({ mode, opacity, caption = null, changes, ...pair }: Pair & {
  mode: CompareMode
  opacity: number
  caption?: string | null
  changes?: Mark
}): React.JSX.Element {
  const rightMarks = changes ? [...pair.marks, changes] : pair.marks
  if (mode === 'wipe' || mode === 'overlay') return <Slider {...pair} marks={rightMarks} opacity={mode === 'overlay' ? opacity : undefined} />
  const oneToOne = mode === '1x'
  return <SideBySide left={pair.before} right={pair.after}
    leftLabel={`${pair.beforeLabel}${oneToOne ? ' · 1배' : ''}`} rightLabel={`${pair.afterLabel}${oneToOne ? ' · 1배' : ''}`}
    leftMarks={[...(changes ? [changes] : []), ...(pair.locations ? [pair.locations] : [])]}
    rightMarks={pair.locations ? [...rightMarks, pair.locations] : rightMarks} leftOverlay={pair.beforeOverlay} rightOverlay={pair.afterOverlay}
    backdrop={pair.backdrop} caption={caption} oneToOne={oneToOne} />
}

export function CompareView({ pair, mode, setMode, opacity, setOpacity, separate = '밀어 보기', wipe = false, opacityLabel }: {
  pair: boolean
  mode: CompareMode | null
  setMode: (mode: CompareMode) => void
  opacity: number
  setOpacity: (opacity: number) => void
  separate?: string
  /** 2판 2-10: a third button 「밀어 보기」 beside 「나란히」 and 「겹쳐 보기」. */
  wipe?: boolean
  opacityLabel?: string
}): React.JSX.Element {
  const third = wipe && separate !== '밀어 보기'
  return (
    <div className="compare-view" style={pair ? undefined : { visibility: 'hidden' }}>
      <div className="seg">
        <button type="button" aria-pressed={third ? mode === 'split' || mode === '1x' : mode !== null && mode !== 'overlay'} onClick={() => setMode(separate === '밀어 보기' ? 'wipe' : 'split')}>{separate}</button>
        {third ? <button type="button" aria-pressed={mode === 'wipe'} onClick={() => setMode('wipe')}>밀어 보기</button> : null}
        <button type="button" aria-pressed={mode === 'overlay'} onClick={() => setMode('overlay')}>겹쳐 보기</button>
      </div>
      <OpacityControl visible={pair && mode === 'overlay'} value={opacity} onChange={setOpacity} label={opacityLabel} />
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
export function Single({ src, label, marks, backdrop, paint, oneToOne, overlay }: {
  src: string | null
  label: string
  marks: Mark[]
  backdrop: Backdrop
  paint: { cells: CellPoint[]; onCell: PaintHandler } | null
  oneToOne?: boolean
  /** W66 리뷰 10: drawn over the picture at its scale (05 관절: the joints). */
  overlay?: (scale: number) => React.ReactNode
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const box = useBoxSize(ref)
  const size = useImageSize(src)
  return (
    <div ref={ref} className={`pic pic-${backdrop}`}>
      <Layer src={src} size={size} box={box} marks={marks} oneToOne={oneToOne}>
        {(scale) => (paint && size ? <PaintLayer size={size} scale={scale} cells={paint.cells} onCell={paint.onCell} /> : overlay?.(scale) ?? null)}
      </Layer>
      <Tag side="left" text={label} />
      {!src ? <p className="pic-empty">그림 없음</p> : null}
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
    ctx.fillStyle = 'rgba(14, 165, 233, 0.65)'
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
          {marks.map((m) => <MarkBox key={m.key} mark={m} size={size} scale={scale} />)}
        </span>
      ) : img}
    </span>
  )
}

/**
 * Enlarged crop around one cell (고른 곳 확대). W66 U13 `whole`: a check with no cell shows the whole picture small in
 * the same box, so the card keeps its size.
 */
export function Crop({ src, cell, cells = 16, px = 80, whole = false }: { src: string | null; cell: CellPoint | null; cells?: number; px?: number; whole?: boolean }): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, px, px)
    if (!src || (!cell && !whole)) return
    const img = new Image()
    img.onload = () => {
      ctx.imageSmoothingEnabled = false
      ctx.clearRect(0, 0, px, px)
      if (!cell) {
        const fit = px / Math.max(img.naturalWidth, img.naturalHeight)
        const w = img.naturalWidth * fit, h = img.naturalHeight * fit
        ctx.drawImage(img, (px - w) / 2, (px - h) / 2, w, h)
        return
      }
      const scale = px / cells
      const sx = Math.max(0, Math.min(img.naturalWidth - cells, cell.x - Math.floor(cells / 2)))
      const sy = Math.max(0, Math.min(img.naturalHeight - cells, cell.y - Math.floor(cells / 2)))
      ctx.drawImage(img, sx, sy, cells, cells, 0, 0, px, px)
      ctx.strokeStyle = '#f97316'
      ctx.lineWidth = 2
      ctx.strokeRect((cell.x - sx) * scale - 1, (cell.y - sy) * scale - 1, scale + 2, scale + 2)
    }
    img.src = src
  }, [src, cell, cells, px, whole])
  return <canvas ref={canvas} className="crop" width={px} height={px} />
}

const DIRECTION_KIND_WORDS: Record<DirectionPicture['kind'], string> = { base: ' · 기준 그림', drawn: '', flip: ' · 좌우 뒤집음' }

/** 07 방향: every direction side by side with its name, the base first (the slider shows only one cut). */
/**
 * The pictures per direction in a row. `compare`: another version's row above, for 판 비교 (both rows the same size).
 * `marks`: check cells drawn on the picture of that frame (07 checks name the direction's frame).
 */
export function DirectionStrip({ pictures, label, backdrop, compare = null, marks = null, opacity }: {
  pictures: DirectionPicture[]
  label: string
  backdrop: Backdrop
  compare?: { pictures: DirectionPicture[]; label: string } | null
  marks?: { frameId: string; marks: Mark[] } | null
  opacity?: number
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const box = useBoxSize(ref)
  const gap = 16
  const count = Math.max(1, pictures.length, compare?.pictures.length ?? 0)
  // Room above for the tag and below for the names; two rows share the height.
  const rowHeight = compare ? (box.height - 64) / 2 - 64 : box.height - 120
  const side = Math.floor(Math.max(48, Math.min((box.width - gap * (count + 1)) / count, rowHeight)))
  const overlaid = compare && opacity !== undefined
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
        {compare ? <p className="dir-strip-label">{overlaid ? `아래 그림 · ${compare.label}` : compare.label}</p> : null}
        {compare && !overlaid ? row(compare.pictures, false) : null}
        {compare ? <p className="dir-strip-label">{label}</p> : null}
        {overlaid ? <div className="dir-strip-row">
          {pictures.map((picture) => {
            const before = compare.pictures.find(({ direction }) => direction === picture.direction)
            const frameMarks = marks && picture.frameId === marks.frameId ? marks.marks : []
            return <figure key={picture.direction} className="dir-pic">
              {before ? <Slider before={before.preview} after={picture.preview} beforeLabel="" afterLabel=""
                backdrop={backdrop} marks={frameMarks} opacity={opacity} side={side} /> :
                <Mini src={picture.preview} width={side} height={side} marks={frameMarks} />}
              <figcaption>{DIRECTION_WORDS[picture.direction]}{DIRECTION_KIND_WORDS[picture.kind]}{before ? '' : ' · 앞 그림 없음'}</figcaption>
            </figure>
          })}
        </div> : row(pictures, true)}
      </div>
      {compare ? null : <Tag side="left" text={label} />}
      {!pictures.length ? <p className="pic-empty">방향 그림 없음</p> : null}
    </div>
  )
}
