/** What the window can ask the main process for. Plain data only. */

export interface AssetRow {
  assetId: string
  name: string
  kindLabel: string
  methodLabel: string
  stageLabel: string
  stateText: string
  exportText: string
  exportDate: string | null
  /** data: URL of the preview PNG, or null. */
  preview: string | null
  previewSize: { width: number; height: number } | null
  problem: string | null
}

export interface LibraryView {
  root: string
  name: string
  libraryId: string
  assets: AssetRow[]
}

export type LibraryResult = { ok: true; library: LibraryView } | { ok: false; error: string } | { ok: false; error: null }

export interface AixelApi {
  /** The last library (or the one AIXEL_LIBRARY names). `error: null` means none has been opened yet. */
  currentLibrary(): Promise<LibraryResult>
  /** Shows a folder picker. A folder without library.json can be made into a new library. */
  openLibrary(): Promise<LibraryResult>
}

export const IPC = {
  currentLibrary: 'library:current',
  openLibrary: 'library:open'
} as const

// Pixel editor (M1). The window opens one asset's 04 손질 draft; every call answers with the draft as it is now.

import type { EditorAction, EditorResult, EditorTarget } from './editor'

export interface AixelEditorApi {
  openEditor(target: EditorTarget): Promise<EditorResult>
  editorAct(target: EditorTarget, action: EditorAction): Promise<EditorResult>
  editorUndo(target: EditorTarget): Promise<EditorResult>
  editorRedo(target: EditorTarget): Promise<EditorResult>
  /** Asks for a PNG and lays it at the bottom as a reference layer. */
  editorAddReference(target: EditorTarget): Promise<EditorResult>
  /** Asks the person, then locks the draft as the next version. */
  /** `docHash` is the draft the person looked at; a draft changed since is not confirmed. */
  editorCommit(target: EditorTarget, docHash: string): Promise<EditorResult>
  editorClose(): Promise<void>
  /** Called when another writer (AI, CLI) changed the open draft. Returns an unsubscribe function. */
  onEditorChanged(listener: (result: EditorResult) => void): () => void
}

export const EDITOR_IPC = {
  open: 'editor:open',
  act: 'editor:act',
  undo: 'editor:undo',
  redo: 'editor:redo',
  addReference: 'editor:add-reference',
  commit: 'editor:commit',
  close: 'editor:close',
  changed: 'editor:changed'
} as const

// AI runs (M2): the window's calls are `AixelRunsApi` in ./runs, exposed as `window.aixelRuns`.
export type { AixelRunsApi } from './runs'
