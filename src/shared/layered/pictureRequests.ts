export type LayerPicturePart = 'picture' | 'pattern' | 'mask'

export interface LayerPictureRequest {
  runId?: string
  layerId: string
  part: LayerPicturePart
  /** A current frames-layer cut, e.g. cut-1. Omit to replace the whole layer. */
  cutId?: string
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
  | { ok: true; candidates: LayerPictureCandidate[]; problems: string[]; runId?: string }
  | { ok: false; error: string; runId?: string }

export interface LayerPictureRun {
  id: string
  assetId: string
  stageId: string
  documentHash: string
  revision: string
  layerId: string
  part: LayerPicturePart
  cutId?: string
  prompt: string
  startedAt: string
  finishedAt: string
  status?: 'success' | 'failed' | 'canceled'
  candidates: LayerPictureCandidate[]
  problems: string[]
}

export type LayerPictureHistory =
  | { ok: true; runs: (LayerPictureRun & { current: boolean })[] }
  | { ok: false; error: string }

/** A candidate can update all of a layer's cuts and its placement in one undoable edit. */
export interface LayerPictureSelection {
  part: LayerPicturePart
  cutId?: string
  cuts: string[]
  x: number
  y: number
  prompt: string
}

/** One PNG painted in the workspace. Candidate URLs always use LayerPictureSelection. */
export type LayerPicturePaint = Omit<LayerPictureSelection, 'cuts'> & { painted: string }

export interface LayerPictureResize {
  mode: 'canvas' | 'scale'
  width: number
  height: number
}
