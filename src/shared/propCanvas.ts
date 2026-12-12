// W61c (audit-w60k 상 5): 「그림판 크기 바꾸기」 of a prop's 손질. The picture stays on its feet: rows come and go at the
// top, columns at the side the person picks, and the finishing points move with the picture.
import { propCanvas, propSettingsProblem, type PropSettings, type PropView } from './kinds'

/** Where columns are added or taken away when the width changes. */
export type PropCanvasSide = 'both' | 'left' | 'right'

export interface PropCanvasSize {
  cols: number
  rows: number
  heightAllowance: number
}

export interface PxSize {
  width: number
  height: number
}

/** One 「그림판 크기 바꾸기」, kept in `kind-request.json` so 마무리 can move its points by the same amount. */
export interface PropCanvasChange {
  /** The 손질 version it made. */
  touchVersion: number
  from: PxSize
  to: PxSize
  /** How far the picture moved on the canvas, in pixels. */
  shift: { x: number; y: number }
}

/** `StageView.propCanvas`, on the 손질 of a one-picture prop. */
export interface PropCanvasView {
  size: PropCanvasSize
  tileSize: number
  view: PropView
  exitFrame: boolean
  width: number
  height: number
  /** Why it cannot be changed now (손질 not confirmed, or changed since), or null. */
  why: string | null
}

export type PropCanvasResult =
  /** Painted cells would be cut away: ask, then call again with `allowCut`. */
  | { kind: 'ask'; cut: number; to: PxSize }
  /** `finish`: 마무리 started again with its points moved (`moved`), needs its run (`again`), or was never started (`none`). */
  | { kind: 'done'; touchVersion: number; to: PxSize; finish: 'moved' | 'again' | 'none' }

export interface PropCanvasPlan {
  settings: PropSettings
  from: PxSize
  to: PxSize
  shift: { x: number; y: number }
}

/** The new settings, canvas and picture shift, or why the size cannot be used. */
export function propCanvasPlan(prop: PropSettings, size: PropCanvasSize, side: PropCanvasSide): PropCanvasPlan | string {
  const settings: PropSettings = { ...prop, footprint: { cols: size.cols, rows: size.rows }, heightAllowance: size.heightAllowance }
  const problem = propSettingsProblem(settings)
  if (problem) return problem
  const from = propCanvas(prop)
  const to = propCanvas(settings)
  const wider = to.width - from.width
  // The bottom row stays the bottom row: height changes at the top. Width at the side picked, or split (odd: right).
  const x = side === 'left' ? wider : side === 'right' ? 0 : Math.trunc(wider / 2)
  return { settings, from, to, shift: { x, y: to.height - from.height } }
}
