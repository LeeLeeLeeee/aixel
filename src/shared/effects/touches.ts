export interface ValueTouchCanvas {
  width: number
  height: number
  /** The top-left pixel relative to the effect anchor. */
  origin: { x: number; y: number }
}

export interface ValueTouchBasis extends ValueTouchCanvas {
  fingerprint: string
}

export interface ValueTouchPixel {
  x: number
  y: number
  /** RGB or RGBA hex. Null erases the pixel, including the underlying value. */
  color: string | null
}

export interface ValueTouchKey {
  layerId: string
  cutId: string
}

export interface ValueTouch extends ValueTouchKey {
  timeMs: number
  basis: ValueTouchBasis
  /** The old reference remains available when the touch becomes detached. */
  reference: { hash: string; ext: 'png' }
  pixels: ValueTouchPixel[]
}

export interface ValueSampleCut {
  id: string
  /** Time since the layer started, independent of its delay. */
  timeMs: number
}

export interface ValueLayerSampling {
  layerId: string
  cuts?: ValueSampleCut[]
  canvas?: ValueTouchCanvas
}

export interface ValueTouchStatus extends ValueTouchKey {
  state: 'attached' | 'detached'
}

export interface ValueTimeline {
  layerId: string
  cuts: (ValueSampleCut & { durationMs: number })[]
  problem?: string
}

export interface ValueTouchSample {
  cut: ValueSampleCut & { durationMs: number }
  basis: ValueTouchBasis
  baseline: string
  composite: string
  outside: { color: string; count: number; suggested: string }[]
}
