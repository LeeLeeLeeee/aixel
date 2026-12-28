import type { EditorTarget } from './editor'
import type { PaintChange, PaintCuts, PaintDocument, PaintPutTilesRequest, PaintPutTilesResult, PaintRect } from './paint'

export const PAINT_EDITOR_STAGE = '02-refine'

export type PaintEditorTarget = EditorTarget & { stageId: typeof PAINT_EDITOR_STAGE }

export interface PaintEditorView {
  name: string
  background?: true
  sideBackground?: boolean
  pixel?: boolean
  design?: boolean
  document: PaintDocument
  /** The grid of a multi-cut effect. */
  cuts: PaintCuts | null
  hash: string
  version: number | null
  undoId: string | null
  redoId: string | null
  lastEdit: { reason: string; author: string } | null
  checks: { id?: string; level?: string; text: string; marks: PaintRect[] }[]
}

export type PaintEditorAction =
  | { type: 'edit'; hash: string; reason: string; changes: PaintChange[] }
  | { type: 'undo' | 'redo'; hash: string; id: string }

export interface PaintComparison {
  before: { label: string; png: string }[]
  after: string
}

type Reply<T> = { ok: true; value: T } | { ok: false; error: string }

export type PaintEditorTileUpload = Omit<PaintPutTilesRequest, 'target' | 'tiles'> & {
  target: PaintEditorTarget
  layerId?: string
  tiles: (PaintPutTilesRequest['tiles'][number] & { changed?: Uint8Array })[]
}

export interface AixelPaintEditorApi {
  open(target: PaintEditorTarget): Promise<Reply<PaintEditorView>>
  readTiles(target: PaintEditorTarget, hash: string, refs: string[]): Promise<Reply<Record<string, Uint8Array<ArrayBuffer>>>>
  putTiles(request: PaintEditorTileUpload): Promise<Reply<PaintPutTilesResult>>
  act(target: PaintEditorTarget, action: PaintEditorAction): Promise<Reply<PaintEditorView>>
  compare(target: PaintEditorTarget, hash: string): Promise<Reply<PaintComparison>>
}

export const PAINT_EDITOR_IPC = {
  open: 'paint-editor:open',
  readTiles: 'paint-editor:read-tiles',
  putTiles: 'paint-editor:put-tiles',
  act: 'paint-editor:act',
  compare: 'paint-editor:compare'
} as const
