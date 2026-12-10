export type LayerPicturePart = 'picture' | 'pattern' | 'mask'

export interface LayerPictureRequest {
  layerId: string
  part: LayerPicturePart
  prompt: string
  /** Used by a frames layer. */
  count: number
  placement?: { x: number; y: number }
  /** Marks on the full canvas. A selected candidate is kept as the refinement reference. */
  guide?: string
  source?: string[]
}

export interface LayerPictureCandidate {
  number: number
  cuts: string[]
}

export type LayerPictureResult =
  | { ok: true; candidates: LayerPictureCandidate[]; problems: string[] }
  | { ok: false; error: string }

/** A candidate can update all of a layer's cuts and its placement in one undoable edit. */
export interface LayerPictureSelection {
  part: LayerPicturePart
  cuts: string[]
  x: number
  y: number
  prompt: string
}

export interface LayerPictureResize {
  mode: 'canvas' | 'scale'
  width: number
  height: number
}
