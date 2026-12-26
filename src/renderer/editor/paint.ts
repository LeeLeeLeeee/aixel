import { withEdits, type CellEdit, type Grid } from '../../core/methods/pixel/tools'
import type { EditorLayer, EditorRigPart, EditorView } from '../../shared/editor'
import { defaultLayerOpacity } from './layerOpacity'

/** Drawing the document's cells onto canvases at 1×. The window scales them up with smoothing off. */

function rgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]
}

const layerCanvases = new WeakMap<(string | null)[], HTMLCanvasElement>()

/** A 1× canvas of one grid's cells. Cached per cells array, so unchanged layers are not redrawn. */
export function cellsCanvas(width: number, height: number, cells: (string | null)[]): HTMLCanvasElement {
  const cached = layerCanvases.get(cells)
  if (cached) return cached
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return canvas
  const image = ctx.createImageData(width, height)
  cells.forEach((hex, i) => {
    if (hex === null) return
    const [r, g, b] = rgb(hex)
    image.data.set([r, g, b, 255], i * 4)
  })
  ctx.putImageData(image, 0, 0)
  layerCanvases.set(cells, canvas)
  return canvas
}

export interface CompositeOptions {
  /** Draw reference layers (half see-through, as in the design) — the canvas does, the 1× preview does not. */
  references: boolean
  /** "가려진 곳 보기": layers drawn after this one are faded so what they cover shows. */
  fadeAbove: string | null
  underlayView: boolean
  underlayOpacity?: number
  /** W70b 레이어 투명도: each layer's view opacity, 0–100; without it every layer is drawn at its default. */
  opacity?: (layer: EditorLayer) => number
}

/** Draws the visible layers of the shown frame in drawing order. */
function overdrawAt(view: EditorView, id: string) {
  return view.overdraw && Object.hasOwn(view.overdraw, id) ? view.overdraw[id] : []
}

export function drawComposite(ctx: CanvasRenderingContext2D, view: EditorView, layers: Map<string, EditorLayer>, opts: CompositeOptions): void {
  ctx.clearRect(0, 0, view.width, view.height)
  if (opts.underlayView) {
    for (const id of view.drawOrder) {
      const layer = layers.get(id)
      if (layer?.kind === 'reference' && layer.visible) ctx.drawImage(cellsCanvas(view.width, view.height, layer.cells), 0, 0)
    }
    ctx.globalAlpha = (opts.underlayOpacity ?? 50) / 100
    ctx.drawImage(cellsCanvas(view.width, view.height, compositeCells(view, layers)), 0, 0)
    ctx.globalAlpha = 1
    return
  }
  let above = false
  const alphas = new Map<string, number>()
  for (const id of view.drawOrder) {
    const layer = layers.get(id)
    if (!layer) continue
    const faded = above
    if (id === opts.fadeAbove) above = true
    if (!layer.visible) continue
    if (layer.kind === 'reference' && !opts.references) continue
    // 가려진 곳 보기 fades the layers in front to a quarter of their own view opacity; references keep theirs.
    const own = (opts.opacity?.(layer) ?? defaultLayerOpacity(layer.kind)) / 100
    ctx.globalAlpha = faded && layer.kind !== 'reference' ? own * 0.25 : own
    ctx.drawImage(cellsCanvas(view.width, view.height, layer.cells), 0, 0)
    if (view.overdraw) alphas.set(id, ctx.globalAlpha)
    for (const { source, cells } of overdrawAt(view, id)) {
      const original = layers.get(source)
      const alpha = alphas.get(source)
      if (!original || !alpha) continue
      ctx.globalAlpha = alpha
      for (const cell of cells) {
        const hex = original.cells[cell]
        if (hex === null) continue
        ctx.fillStyle = hex
        ctx.fillRect(cell % view.width, Math.floor(cell / view.width), 1, 1)
      }
    }
  }
  ctx.globalAlpha = 1
}

/**
 * The colour seen at a cell: the front-most visible layer that has one there (reference layers included). W70b 리뷰 7:
 * a layer at 0% view opacity is not seen, so it is skipped; any opacity above 0 still gives that layer's colour.
 */
export function colorSeenAt(view: EditorView, layers: Map<string, EditorLayer>, x: number, y: number, opacity?: (layer: EditorLayer) => number): string | null {
  if (x < 0 || y < 0 || x >= view.width || y >= view.height) return null
  const cell = y * view.width + x
  for (const id of [...view.drawOrder].reverse()) {
    const layer = layers.get(id)
    if (!layer?.visible) continue
    for (const { source, cells } of [...(overdrawAt(view, id))].reverse()) {
      const original = layers.get(source)
      if (original?.visible && opacity?.(original) !== 0 && cells.includes(cell) && original.cells[cell]) return original.cells[cell]
    }
    if (opacity?.(layer) === 0) continue
    const hex = layer.cells[cell]
    if (hex) return hex
  }
  return null
}

/**
 * W70b 리뷰2 6: the colour the eyedropper takes and the cursor readout says, by what is drawn there: a hidden cell of
 * the chosen part drawn out over the part in front gives its own colour, then the chosen part drawn whole, then the
 * layers (`opacity` skips 0 % layers; left out under 밑바탕 보기, which draws every visible layer whole). With the
 * rig layer at 0 % (`focusOpacity` 0) the part drawn over is not seen either.
 */
export function colorShownAt(view: EditorView, layers: Map<string, EditorLayer>, x: number, y: number, over: {
  focus?: { cells: (string | null)[] } | null
  pulled?: { own: (string | null)[] } | null
  focusOpacity?: number
  opacity?: (layer: EditorLayer) => number
}): string | null {
  if (x < 0 || y < 0 || x >= view.width || y >= view.height) return null
  const i = y * view.width + x
  const drawn = over.focusOpacity === 0 ? null : over.pulled?.own[i] ?? over.focus?.cells[i] ?? null
  return drawn ?? colorSeenAt(view, layers, x, y, over.opacity)
}

/** The body picture (no reference layers), as the 1× preview and the before/after count see it. */
export function compositeCells(view: EditorView, layers: Map<string, EditorLayer>): (string | null)[] {
  const out = new Array<string | null>(view.width * view.height).fill(null)
  for (const id of view.drawOrder) {
    const layer = layers.get(id)
    if (!layer?.visible || layer.kind === 'reference') continue
    layer.cells.forEach((hex, i) => {
      if (hex !== null) out[i] = hex
    })
    for (const { source, cells } of overdrawAt(view, id)) {
      const original = layers.get(source)
      if (!original?.visible) continue
      for (const cell of cells) if (original.cells[cell] !== null) out[cell] = original.cells[cell]
    }
  }
  return out
}

/** The layer whose colour the picture shows at a cell (no reference layers), or null. */
export function layerAtCell(view: EditorView, layers: Map<string, EditorLayer>, cell: number): string | null {
  const shown = (id: string): boolean => !!layers.get(id)?.visible && layers.get(id)?.kind !== 'reference' && !!layers.get(id)?.cells[cell]
  for (const id of [...view.drawOrder].reverse()) {
    if (!layers.get(id)?.visible) continue
    const over = [...overdrawAt(view, id)].reverse().find(({ source, cells }) => cells.includes(cell) && shown(source))
    if (over) return over.source
    if (shown(id)) return id
  }
  return null
}

export function gridOf(view: EditorView, layer: EditorLayer): Grid {
  return { width: view.width, height: view.height, cells: layer.cells }
}

/** Effects can add or recolor a rig part's pixels. The flattened layer already has the parts drawn above it. */
export function effectLayerCells(view: EditorView, layer: EditorLayer, part: EditorRigPart | null, edits: readonly CellEdit[]): EditorLayer['cells'] {
  if (!part || !view.rig) return withEdits(gridOf(view, layer), edits).cells
  const { owners } = view.rig
  const cells = layer.cells.slice()
  for (const { x, y, after } of edits) {
    const at = y * view.width + x
    if (owners[at] !== null && owners[at] !== part.id) continue
    cells[at] = after === null ? null : part.placed?.swap?.[after] ?? after
  }
  return cells
}
