/** What the window can ask the main process for. Plain data only. */

import type { MigrationHold } from './migration'

export interface AssetRow {
  assetId: string
  name: string
  kindLabel: string
  methodLabel: string
  stageLabel: string
  migrationState: MigrationHold['state'] | null
  stateText: string
  exportText: string
  exportDate: string | null
  /** data: URL of the preview PNG, or null. */
  preview: string | null
  previewSize: { width: number; height: number } | null
  problem: string | null
  /** The bundle version last sent to the game (게임에 보낸 판 vN), or null. Added in M3. */
  exportVersion?: number | null
  /** The game profile the asset was made with, in words; `changed` when the library's copy is not that version. */
  profile?: { text: string; changed: boolean } | null
  /** M6a. The kind id (`character`, `item`…), for lists that pick assets of one kind (들 캐릭터). */
  kind?: string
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

import type { EditorAction, EditorResult, EditorTarget, EditorTurnResult } from './editor'
import { josa, ro } from './korean'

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
  /** M5: 「±15° 돌려 보기」 of one part in the shown cut (Python; nothing is saved). */
  editorTurnPreview(target: EditorTarget, partId: string): Promise<EditorTurnResult>
  /** Called when another writer (AI, CLI) changed the open draft. Returns an unsubscribe function. */
  onEditorChanged(listener: (result: EditorResult) => void): () => void
}

export const EDITOR_IPC = {
  open: 'editor:open',
  act: 'editor:act',
  undo: 'editor:undo',
  redo: 'editor:redo',
  addReference: 'editor:add-reference',
  turnPreview: 'editor:turn-preview',
  commit: 'editor:commit',
  close: 'editor:close',
  changed: 'editor:changed'
} as const

// AI runs (M2): the window's calls are `AixelRunsApi` in ./runs, exposed as `window.aixelRuns`.
export type { AixelRunsApi } from './runs'

// 게임에 보내기 (M3): an asset's newest confirmed version goes to `exports/<assetId>/` as the next bundle version.

export interface AssetGameInfo {
  /** The game profile the asset was made with, in words, or null when made without one. */
  profile: { text: string; changed: boolean } | null
  /** The bundle last sent, or null. */
  exported: { exportVersion: number; at: string } | null
}

export type SendResult = { ok: true; version: number; exportVersion: number; message: string; olderSourceMotions?: string[] } | { ok: false; error: string }

/**
 * What a send says: the 04 version, or from a motion screen that motion's version with the 04 version it goes
 * out beside, and the bundle version written.
 */
export function sentText(sent: { version: number; exportVersion: number; olderSourceMotions?: string[] }, motion?: { name: string; version: number }): string {
  const what = motion
    ? `${motion.name} v${motion.version}${josa(motion.version, '을', '를')} 기준 그림 v${sent.version}${josa(sent.version, '과', '와')} 함께`
    : `v${sent.version}${josa(sent.version, '을', '를')}`
  const older = sent.olderSourceMotions?.length ? ` 옛 04 기준으로 확정한 동작도 함께 보냈습니다 (${sent.olderSourceMotions.join(', ')}).` : ''
  return `${what} 게임에 보낸 판 v${sent.exportVersion}${ro(sent.exportVersion)} 내보내기 폴더에 썼습니다. game-workbench가 가져갈 수 있습니다.${older}`
}

export interface AixelExportApi {
  /** Sends the confirmed `version` the person saw; a newer one confirmed meanwhile, or one already sent, is refused. */
  sendToGame(target: { root: string; assetId: string }, version: number): Promise<SendResult>
  gameInfo(target: { root: string; assetId: string }): Promise<{ ok: true; info: AssetGameInfo } | { ok: false; error: string }>
}

export const EXPORT_IPC = {
  send: 'export:send',
  info: 'export:info'
} as const
