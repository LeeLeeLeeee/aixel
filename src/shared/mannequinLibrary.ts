import type { MannequinFit, MannequinTemplateId } from './mannequin'
import type { MannequinLibraryDoc } from './mannequinMotion'

/** M10b: 자세 모음 (`poses`) or 모형 동작 (`motion`) in the library's `mannequin/` folder. */
export type MannequinDocKind = 'poses' | 'motion'

/** One row of the library's 「자세와 동작」 card. */
export interface MannequinLibraryItem {
  kind: MannequinDocKind
  id: string
  name: string
  template: MannequinTemplateId | null
  /** Poses in a set, or cuts in a motion. */
  count: number
  totalMs: number | null
  version: number | null
  /** Why the document cannot be read, or null. */
  problem: string | null
}

export interface MannequinDocView {
  kind: MannequinDocKind
  id: string
  document: MannequinLibraryDoc
  hash: string
  version: number | null
  undoReason: string | null
  redoReason: string | null
  /** Why 판 확정 is off, or null. */
  confirmWhy: string | null
}

export type MannequinDocAction =
  | { type: 'edit'; hash: string; reason: string; document: MannequinLibraryDoc }
  | { type: 'undo' | 'redo' | 'confirm'; hash: string }

/** A character whose 모형 can show a library motion (its newest confirmed 모형 판). */
export interface PreviewModel {
  assetId: string
  name: string
  version: number
  fit: MannequinFit
  /** The 04 canvas. */
  canvas: { width: number; height: number }
}

/** 「PNG로 저장」: the motion as played, from one direction. */
export interface SheetRequest {
  hash: string
  direction: string
  elevation: number
  zoom: 1 | 2 | 4
  joints: boolean
  /** A character's 모형 (its scale, ground and 04 canvas in every view); null for the template's own body. */
  preview: { assetId: string; version: number } | null
  /** The folder chosen after an earlier answer was a clash; absent to ask for one. */
  folder?: string
  /** With `folder`: replace the earlier sheet of the same name there, as one set. */
  replace?: boolean
}

/** The JSON written next to the sheet. Sizes and points are in the saved PNG's pixels. */
export interface SheetJson {
  motion: string
  direction: string
  elevation: number
  cuts: { id: string; label: string; ms: number }[]
  frameWidth: number
  frameHeight: number
  ground: { x: number; y: number }
  loop: boolean
  /** Pixels per 키 1. */
  scale: number
  zoom: number
}

export interface SheetSaved {
  kind: 'saved'
  folder: string
  files: string[]
  json: SheetJson
  /** Cut numbers (1-based) cut off at the character's 04 canvas. */
  outside: number[]
}

/** Nothing written: `folder` already holds a sheet of this name, and these files (relative to it) would be replaced. */
export interface SheetClash {
  kind: 'clash'
  folder: string
  files: string[]
}

type Reply<T> = { ok: true; value: T } | { ok: false; error: string }

export interface AixelMannequinLibraryApi {
  list(root: string): Promise<Reply<MannequinLibraryItem[]>>
  startMotion(root: string, defaultId: string): Promise<Reply<string>>
  open(root: string, kind: MannequinDocKind, id: string): Promise<Reply<MannequinDocView>>
  act(root: string, kind: MannequinDocKind, id: string, action: MannequinDocAction): Promise<Reply<MannequinDocView>>
  previews(root: string): Promise<Reply<PreviewModel[]>>
  /** Asks for a folder (unless `request.folder`); null value when the person closed the dialog. */
  saveSheet(root: string, id: string, request: SheetRequest): Promise<Reply<SheetSaved | SheetClash | null>>
}

export const MANNEQUIN_LIBRARY_IPC = {
  list: 'mannequin-library:list',
  startMotion: 'mannequin-library:start-motion',
  open: 'mannequin-library:open',
  act: 'mannequin-library:act',
  previews: 'mannequin-library:previews',
  saveSheet: 'mannequin-library:save-sheet'
} as const
