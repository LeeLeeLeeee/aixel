import { useEffect, useRef, useState, type ReactNode } from 'react'
import { drawLayerAt, type Rgba, type SampleSources } from '../../shared/layered/sample'
import type { LayeredDoc, PropLayeredStageView } from '../../shared/layered/types'
import { stageBox } from './layerModel'
import type { LayerMove } from './useLayerMove'

export type LayerFloor = 'tile' | 'black'

/** Where the canvas's cell (0, 0) is drawn on the stage, in px of the stage (`width` × `height`). */
export interface StagePlace { width: number; height: number; x: number; y: number; scale: number }

/** One picture set drawn on the stage: a document and its decoded pictures. */
export interface StageSide {
  doc: LayeredDoc
  sources: SampleSources
}

export interface StageCompareView {
  other: StageSide
  mode: 'slide' | 'overlay'
  /** slide: where the line is, 0–100 % of the width (left = this, right = other). overlay: the other's opacity, 0–100. */
  value: number
}

function toCanvas(image: Rgba): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  const ctx = canvas.getContext('2d')
  if (ctx) ctx.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0)
  return canvas
}

/** Map floor under the prop: quarter view diamonds around the footprint, or square tiles for side and top-down. */
function drawFloor(ctx: CanvasRenderingContext2D, view: Pick<PropLayeredStageView, 'tileSize' | 'view' | 'footprint'>, canvas: { width: number; height: number },
  box: ReturnType<typeof stageBox>, scale: number): void {
  const ts = view.tileSize
  const { cols, rows } = view.footprint
  ctx.save()
  ctx.scale(scale, scale)
  ctx.translate(box.left, box.top)
  if (view.view === 'quarter') {
    const ox = (rows * ts) / 2
    const oy = canvas.height - ((cols + rows) * ts) / 4
    for (let r = -6; r < rows + 6; r++) {
      for (let c = -6; c < cols + 6; c++) {
        const x = ox + ((c - r) * ts) / 2
        const y = oy + ((c + r) * ts) / 4
        const inside = c >= 0 && c < cols && r >= 0 && r < rows
        ctx.fillStyle = inside ? '#5b5650' : (c + r) % 2 ? '#3b3733' : '#423e39'
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.lineTo(x + ts / 2, y + ts / 4)
        ctx.lineTo(x, y + ts / 2)
        ctx.lineTo(x - ts / 2, y + ts / 4)
        ctx.closePath()
        ctx.fill()
      }
    }
  } else {
    const groundTop = view.view === 'side' ? canvas.height : canvas.height - rows * ts
    for (let y = groundTop - Math.ceil(box.top / ts) * ts; y < box.height; y += ts) {
      for (let x = -box.left - (box.left % ts); x < box.width; x += ts) {
        if (view.view === 'side' && y < groundTop) continue
        const inside = x >= 0 && x < cols * ts && y >= groundTop && y < groundTop + rows * ts
        ctx.fillStyle = inside ? '#5b5650' : ((x + y) / ts) % 2 ? '#3b3733' : '#423e39'
        ctx.fillRect(x, y, ts, ts)
      }
    }
  }
  ctx.restore()
}

function drawSide(ctx: CanvasRenderingContext2D, side: StageSide, t: number, solo: string | null, box: ReturnType<typeof stageBox>, scale: number): void {
  for (const layer of [...side.doc.layers].reverse()) {
    if (solo ? layer.id !== solo : layer.hidden) continue
    const placed = drawLayerAt(layer, t, side.sources)
    if (!placed) continue
    ctx.save()
    ctx.globalCompositeOperation = layer.blend === 'add' ? 'lighter' : 'source-over'
    ctx.drawImage(toCanvas(placed.image), (box.left + placed.x) * scale, (box.top + placed.y) * scale, placed.image.width * scale, placed.image.height * scale)
    ctx.restore()
  }
}

/**
 * M37 합친 미리 보기: the layered prop on a map floor at play time t. The stage keeps one size for a document (the canvas
 * plus room around it), so playing, picking, solo or comparing never move anything. Layers outside the canvas show too.
 */
export function LayerStage({ side, view, t, solo = null, floor, maxHeight, compare = null, label, move = null, handles }: {
  side: StageSide
  view: Pick<PropLayeredStageView, 'tileSize' | 'view' | 'footprint'>
  t: number
  solo?: string | null
  floor: LayerFloor
  maxHeight: number
  compare?: StageCompareView | null
  label: string
  /** M49: drag the picked layer and ←→↑↓ while the stage has focus. */
  move?: LayerMove | null
  /** W232: what is dragged on the picture. */
  handles?: (place: StagePlace) => ReactNode
}): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  const holder = useRef<HTMLDivElement>(null)
  const [maxWidth, setMaxWidth] = useState(320)
  // The stage follows its column width (window resize) only, never playing or picking, so nothing moves while working.
  useEffect(() => {
    const element = holder.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setMaxWidth(Math.max(120, Math.floor(entry.contentRect.width))))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const box = stageBox(side.doc.canvas)
  const scale = Math.max(1, Math.floor(Math.min(maxWidth / box.width, maxHeight / box.height)))
  const width = box.width * scale
  const height = box.height * scale
  useEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, width, height)
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, width, height)
    if (floor === 'tile') drawFloor(ctx, view, side.doc.canvas, box, scale)
    drawSide(ctx, side, t, solo, box, scale)
    if (!compare) return
    ctx.save()
    if (compare.mode === 'slide') {
      const split = Math.round((width * compare.value) / 100)
      ctx.beginPath()
      ctx.rect(split, 0, width - split, height)
      ctx.clip()
      ctx.fillStyle = '#000000'
      ctx.fillRect(split, 0, width - split, height)
      if (floor === 'tile') drawFloor(ctx, view, side.doc.canvas, box, scale)
      drawSide(ctx, compare.other, t, solo, box, scale)
      ctx.restore()
      ctx.fillStyle = '#f08a5d'
      ctx.fillRect(split, 0, 1, height)
      return
    }
    ctx.globalAlpha = compare.value / 100
    drawSide(ctx, compare.other, t, solo, box, scale)
    ctx.restore()
  })
  return (
    <div className={`layer-stage${move?.movable ? ' layer-movable' : ''}${move?.dragging ? ' layer-dragging' : ''}`} ref={holder} style={{ height: maxHeight }}
      {...(move ? {
        tabIndex: 0, 'aria-label': '끌어서 위치 바꾸기',
        onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
          const canvas = ref.current
          if (canvas) move.pointerDown(event, (canvas.getBoundingClientRect().width / canvas.width) * scale, false)
        },
        onPointerMove: move.pointerMove, onPointerUp: move.pointerUp, onLostPointerCapture: move.pointerUp,
        onKeyDown: move.keyDown, onKeyUp: move.keyUp, onBlur: move.flush
      } : {})}>
      <canvas ref={ref} width={width} height={height} role="img" aria-label={label} data-testid="layer-stage" data-scale={scale} />
      {handles?.({ width: maxWidth, height: maxHeight, x: (maxWidth - width) / 2 + box.left * scale, y: (maxHeight - height) / 2 + box.top * scale, scale })}
    </div>
  )
}
