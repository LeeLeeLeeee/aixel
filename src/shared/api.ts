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
