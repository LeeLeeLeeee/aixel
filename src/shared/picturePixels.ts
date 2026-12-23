import type { PixelizationDraftMethod, StylePixelization } from './styles'

// All PNG paths are absolute, local to this run. Boxes are fractions of one
// source picture (or one uncropped sheet cell), measured from its top left.
export interface PictureBox { x: number; y: number; width: number; height: number }
export type PictureRegion = {
  id: string
  part: 'feature'
  name: string
} & (
  | { visibility: 'hidden' | 'uncertain' }
  | { visibility: 'visible'; mode: 'tone' | 'detail'; sample: PictureBox; outline: [number, number][] }
) | {
  id: string
  box: PictureBox
  outline?: [number, number][] // inner contour in the same coordinates as box, required for editing
  part: 'face' | 'hand' | 'color' | 'foot'
}
/** What the cuts beside a redrawn one say of its size: a walk's height and floor, or a pose's painted area (its square root, W145). */
export type RedrawTarget = { height: number; floor?: number; area?: undefined } | { area: number; height?: undefined; floor?: undefined }
export type RedrawFit = RedrawTarget & {
  step: number
  groundY: number | null // actual placement floor, including the fallback on a deferred fit
  warning?: string
}
export interface PictureCut {
  redrawFit?: RedrawTarget | RedrawFit
  cutId: string
  cell: number // 1-based, row major; independent of the stable cutId
  grounded: boolean
  poseText: string
  supportFoot?: string
  /** A grounded model cut has body contact without a supporting foot. */
  bodyContact?: boolean
  before?: string
  after?: string
  regions?: PictureRegion[]
  /** `steady`: where the head should be in the sheet cell; left out for a body without one or a head turned over. */
  head?: PictureBox
}
export interface PicturePixelsInput {
  kind: 'character' | 'motion'
  source: { path: string; hash: string }
  aiReference?: { path: string; scale: number }
  style?: StylePixelization
  features?: { id: string; name: string; note: string; sample?: PictureBox & { erase?: PictureBox[] } }[]
  width: number
  height: number
  /** W137: the canvas width the sheet was drawn for, when the motion's canvas was widened after it. */
  sheetWidth?: number
  characterHeight: number
  groundY: number | null
  palette: { colors: string[]; revision?: string } | { maxColors: number }
  draftMethod: PixelizationDraftMethod
  /** W126: a sheet drawn from the model. `first`: the motion's first cut when it is not in this sheet. */
  steady?: { first?: { path: string; head: PictureBox } }
  rows: number
  columns: number
  loop: boolean
  cuts: PictureCut[]
  /** Restore the full sheet, but only touch up these empty cuts. */
  editCuts?: string[]
  previousScale?: { step: number; cellStep: number }
  featureColors?: Record<string, number[]>
  rulesVersion?: string
}
export interface PictureCutResult {
  redrawFit?: RedrawFit
  cutId: string
  cell: number
  drawn: boolean
  regions?: PictureRegion[]
  draft?: string
  result?: string
  x?: number
  y?: number
  grid?: { step: number; offset: [number, number]; contrast: number; method: 'grid' | 'area' }
  fit?: { source: PictureBox; result: PictureBox } // pixel bounds on the large picture and draft
  clipped: number
  /** W137: how many cells wider and taller than the canvas a clipped cut is. */
  over?: [number, number]
  /** W137: cells to add on each side for the cut to stay where it was drawn, and how far it was moved to fit without them. */
  lack?: number
  pulled?: number
  touches: boolean
  /** W137: drawn into another cut's body on the sheet, so the two could not be told apart. */
  joined?: boolean
  sizeOff: boolean
  belowFloor?: number
  feet?: { x: number; y: number }[] // horizontal centre and sole row of each detected foot
  hands?: { x: number; y: number }[] // `motion`: the middle of each hand found, in canvas cells (fractions kept)
  footY?: number // canvas row of the lowest foot pixel, when the cut's feet were found (`part: 'foot'`)
  changed: number
  reverted: number
  warnings: string[]
}
export interface PicturePixelsResult {
  inputHash: string
  picture: { path: string; hash: string }
  palette: string[]
  featureColors: Record<string, number[]>
  step: number // source pixels per output pixel
  cellStep: number // sheet cell width / longest canvas side
  cuts: PictureCutResult[] // input order, including empty cells
}
export interface PicturePixelsServices {
  folder: string
  resourceRoot: string
  pythonPath: string
  picture: (signal: AbortSignal) => Promise<string>
  progress?: (text: string) => void
}
export type PicturePixels = (input: PicturePixelsInput, services: PicturePixelsServices, signal: AbortSignal) => Promise<PicturePixelsResult>

// Main supplies the AI services. Bind src/main/picturePixels.runPicturePixels
// (asset, stageId, choice, input, services, signal) to obtain a PicturePixels.
export const picturePixelsExample: { input: PicturePixelsInput; result: PicturePixelsResult } = {
  input: {
    kind: 'motion', source: { path: '/run/base.png', hash: 'base' },
    width: 64, height: 64, characterHeight: 48, groundY: 62,
    palette: { colors: ['#223344', '#eccbaa'] }, draftMethod: 'area',
    rows: 1, columns: 2, loop: true,
    cuts: [
      { cutId: 'f7', cell: 1, grounded: true, poseText: '왼발 디딤' },
      { cutId: 'f2', cell: 2, grounded: false, poseText: '뛰어오름' }
    ]
  },
  result: {
    inputHash: 'input', picture: { path: '/run/out/candidate-1.png', hash: 'sheet' },
    palette: ['#223344', '#eccbaa'], featureColors: {}, step: 6, cellStep: 6,
    cuts: [
      { cutId: 'f7', cell: 1, drawn: true, draft: '/run/draft-1.png', result: '/run/result-1.png',
        x: 0, y: 1, grid: { step: 6, offset: [0, 2], contrast: 0.18, method: 'grid' },
        clipped: 0, touches: false, sizeOff: false, changed: 1, reverted: 0, warnings: [] },
      { cutId: 'f2', cell: 2, drawn: false, clipped: 0, touches: false, sizeOff: false,
        changed: 0, reverted: 0, warnings: ['빈 칸입니다.'] }
    ]
  }
}
