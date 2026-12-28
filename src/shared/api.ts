/** What the window can ask the main process for. Plain data only. */

import type { ColorVariantAction, ColorVariantResult } from './colorVariant'
import type { EffectSetSummary } from './effectSets'
import type { PartListReply, PartReply } from './partDrawer'
import type { ExpectedExportVersions, ExportPreviewResult, SendParts, PaletteFixAction, PaletteFixResult, PaletteFixTarget } from './exportPreview'
import type { LayeredSendPreview } from './layered/types'
import type { MigrationHold } from './migration'

export interface AssetRow {
  revision?: number
  assetId: string
  createdAt: string | null
  name: string
  kindLabel: string
  method?: string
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
  /**
   * The game profile the asset was made with, in words; `changed` when the library's copy is not that version.
   * `remake` (W90 토리 ②): a pixel character 「지금 기준으로 새로 만들기」 can make again on the profile as it is now.
   */
  profile?: { text: string; changed: boolean; issue?: 'missing' | 'unreadable'; remake?: true } | null
  /** M26. A warning when the library palette the asset was made with has moved on or is gone; null otherwise. */
  palette?: string | null
  roomWarning?: string
  /** M6a. The kind id (`character`, `item`…), for lists that pick assets of one kind (들 캐릭터). */
  kind?: string
  colorVariant?: "create" | "continue" | "remake" | "unconfirmed"
  colorVariantSource?: { assetId: string; name: string; available: boolean }
  pngOnly?: true
  /** W60m. Confirmed motions built on an older 기준 그림 than the newest (their names); absent when none. */
  oldMotions?: string[]
  pendingMotions?: string[]
  /** W148. Every motion is drawn whole from a pose: 관절 and 부위 not made yet are not the person's turn. */
  wholeMotions?: true
  /** W65. The tilesets and effect sets a material or effect goes out in; absent when none. They are not sent on their own. */
  includedIn?: string[]
  /** W65 리뷰 1. The versions those tilesets and sets hold: only these are left out of 「안 보낸 판 보내기」. */
  includedVersions?: number[]
}

export interface LibraryView {
  revision?: number
  root: string
  name: string
  libraryId: string
  assets: AssetRow[]
  effectSets: EffectSetSummary[]
}

export type LibraryResult = { ok: true; library: LibraryView } | { ok: false; error: string } | { ok: false; error: null }

export interface AixelApi {
  /** The last library (or the one AIXEL_LIBRARY names). `error: null` means none has been opened yet. */
  currentLibrary(onChecking?: (ids: string[]) => void): Promise<LibraryResult>
  /** Shows a folder picker. A folder without library.json can be made into a new library. */
  openLibrary(): Promise<LibraryResult>
}

export const IPC = {
  currentLibrary: 'library:current',
  libraryChecking: 'library:checking',
  openLibrary: 'library:open'
} as const

// Pixel editor (M1). The window opens one asset's 04 손질 draft; every call answers with the draft as it is now.

import type { PendingPaint, EditorAction, EditorChanged, EditorFindResult, EditorInputRecord, EditorResult, EditorTarget, EditorTurnResult } from './editor'
import type { LayerPaintPart } from './layered/paint'
import type { StageTarget } from './stages'

export interface AixelEditorApi {
  openEditor(target: EditorTarget): Promise<EditorResult>
  editorAct(target: EditorTarget, action: EditorAction): Promise<EditorResult>
  editorUndo(target: EditorTarget): Promise<EditorResult>
  editorRedo(target: EditorTarget): Promise<EditorResult>
  editorRestoreVersion(target: EditorTarget, version: number, draftHash: string): Promise<EditorResult>
  editorInputRecords(target: EditorTarget, version: number | null): Promise<EditorInputRecord[]>
  /** Asks for a PNG and lays it at the bottom as a reference layer. */
  editorAddReference(target: EditorTarget): Promise<EditorResult>
  /**
   * Asks the person, then locks the draft as the next version. `docHash` is the draft the person looked at; a draft
   * changed since is not confirmed. `reason`: why a motion the picture review said 「아니요」 to is confirmed anyway.
   */
  editorCommit(target: EditorTarget, docHash: string, reason?: string): Promise<EditorResult>
  editorClose(): Promise<void>
  /** M5: 「±15° 돌려 보기」 of one part in the shown cut (Python; nothing is saved). */
  editorTurnPreview(target: EditorTarget, partId: string): Promise<EditorTurnResult>
  /** The library's part drawer. */
  editorParts(target: EditorTarget): Promise<PartListReply>
  editorSavePart(target: EditorTarget, layerIds: string[], name: string): Promise<PartReply>
  editorRemovePart(target: EditorTarget, partId: string): Promise<PartReply>
  /** The shape chosen in one cut, looked for in others. Nothing is saved. */
  editorFindShape(target: EditorTarget, layerId: string, frameId: string, cells: number[], frameIds: string[]): Promise<EditorFindResult>
  /** Called when another writer (AI, CLI) changed the open draft. Returns an unsubscribe function. */
  onEditorChanged(listener: (change: EditorChanged) => void): () => void
  /** M37f 「직접 그리기」: opens this window's scratch draft and answers its stage id for the editor. */
  openLayerPaint(target: StageTarget, seenHash: string, layerId: string, part: LayerPaintPart): Promise<{ ok: true; stageId: string } | { ok: false; error: string }>
  keepLayerPaint(target: EditorTarget, waiting: PendingPaint[]): Promise<void>
  discardLayerPaint(target: EditorTarget): Promise<{ ok: true } | { ok: false; error: string }>
  /** M37f 「레이어에 넣기」: puts the scratch draft's picture into the 04-layers layer document as one undoable edit. */
  applyLayerPaint(target: EditorTarget, retryHash?: string): Promise<{ ok: true; message: string } | { ok: false; error: string; retryHash?: string | null }>
}

export const EDITOR_IPC = {
  open: 'editor:open',
  act: 'editor:act',
  undo: 'editor:undo',
  redo: 'editor:redo',
  restoreVersion: 'editor:restore-version',
  inputRecords: 'editor:input-records',
  addReference: 'editor:add-reference',
  turnPreview: 'editor:turn-preview',
  findShape: 'editor:find-shape',
  parts: 'editor:parts',
  savePart: 'editor:save-part',
  removePart: 'editor:remove-part',
  commit: 'editor:commit',
  close: 'editor:close',
  changed: 'editor:changed',
  openLayerPaint: 'editor:open-layer-paint',
  keepLayerPaint: 'editor:keep-layer-paint',
  discardLayerPaint: 'editor:discard-layer-paint',
  applyLayerPaint: 'editor:apply-layer-paint'
} as const

// AI runs (M2): the window's calls are `AixelRunsApi` in ./runs, exposed as `window.aixelRuns`.
export type { AixelRunsApi } from './runs'

// 게임에 보내기 (M3): an asset's newest confirmed version goes to `exports/<assetId>/` as the next bundle version.

export interface AssetGameInfo {
  bundle?: { blocker: string } | { cuts: { name: string; count: number }[] }
  gameId?: string
  /** The game profile the asset was made with, in words, or null when made without one. */
  profile: { text: string; changed: boolean } | null
  /** M26: the palette warning when the asset's library palette lost a colour or is gone, or null. */
  palette: string | null
  roomWarning?: string
  /** The bundle last sent, or null. */
  exported: {
    exportVersion: number
    at: string
    /** W65: a character's last bundle, part by part (기준 그림, then each motion) with the 판 it carried. */
    parts?: { label: string; version: number }[]
    /** W65: motions with a confirmed 판 the last bundle does not carry (confirmed after it, or never sent). */
    newer?: string[]
  } | null
  /** W65. The tilesets and effect sets the asset goes out in (material and effect only); absent when none. */
  includedIn?: string[]
  /** The other games that already have the newest confirmed version; absent when none. */
  sentTo?: string[]
}

/** W65: 「마지막 보냄: 기준 그림 1판 · 뛰기 1판」, the same words on the stage screen and the motion screen; '' without parts. */
export function lastSentText(exported: AssetGameInfo['exported']): string {
  return exported?.parts?.length ? `마지막 보냄: ${exported.parts.map(({ label, version }) => `${label} ${version}판`).join(' · ')}` : ''
}

export type SendResult = { ok: true; version: number; exportVersion: number; message: string; olderSourceMotions?: string[] } | { ok: false; error: string }

/**
 * 판단 2: the bundle number is said as how many times the asset went out (「2번째 보냄」); 「v」 is only a stage's
 * version.
 */
export function sendCount(exportVersion: number): string {
  return `${exportVersion}번째 보냄`
}

const SENT_SUCCESS = '보냈습니다. game-workbench의 「aixel에서 가져오기」에서 설치하세요'

export function sentSuccess(backgrounds: number, others: number): string {
  if (!backgrounds) return SENT_SUCCESS
  if (!others) return '보냈습니다. 게임 작업실에서 방을 열고 「방 그림」에서 놓으세요'
  return `게임 작업실에서 방을 열고 「방 그림」에서 배경 ${backgrounds}개를 놓으세요. 「aixel에서 가져오기」에서 나머지 ${others}개를 설치하세요.`
}

export function sentText(sent: { version: number; exportVersion: number; background?: boolean; olderSourceMotions?: string[] }, motion?: { name: string; version: number }): string {
  const older = sent.olderSourceMotions?.length ? ` 옛 기준 그림으로 확정한 동작도 함께 보냈습니다 (${sent.olderSourceMotions.join(', ')}).` : ''
  const message = motion
    ? `${motion.name} ${motion.version}판을 기준 그림 ${sent.version}판과 함께 게임에 보냈습니다 (${sendCount(sent.exportVersion)}). 내보내기 폴더에 썼습니다.`
    : sentSuccess(sent.background ? 1 : 0, 0)
  return older && !motion ? `${message}.${older}` : message + older
}

/** 사용성 16: after a send, the step that puts it in the game. */
export const SENT_NEXT = '게임에 넣으려면 game-workbench에서 「aixel에서 가져오기」를 누르세요.'

import type { GifScale, MotionGifPreviewResult, MotionGifSaveResult, MotionGifSource } from './motionGif'

import type { AiAssetRecord, AiRecordGame } from './aiAssetRecord'

export interface AixelExportApi {
  aiRecordGames(): Promise<AiRecordGame[]>
  aiAssetRecords(root: string, gameId: string): Promise<AiAssetRecord[]>
  saveAiAssetRecords(rows: Omit<AiAssetRecord, 'image'>[]): Promise<boolean>
  colorVariant(target: { root: string; assetId: string }, action: ColorVariantAction): Promise<ColorVariantResult>
  previewMotionGif(source: MotionGifSource): Promise<MotionGifPreviewResult>
  saveMotionGif(source: MotionGifSource, frameIds: string[], scale: GifScale): Promise<MotionGifSaveResult>
  savePng(target: { root: string; assetId: string }, version: number): Promise<{ ok: true; saved: boolean } | { ok: false; error: string }>
  /** Sends the confirmed `version` the person saw; a newer one confirmed meanwhile, or one already sent, is refused. */
  saveWeaponFills(target: { root: string; assetId: string; gameId?: string | null }, hash: string, changes: import('./exportPreview').WeaponFills): Promise<void>
  sendToGame(target: { root: string; assetId: string }, version: number, gameId?: string | null, expectedVersions?: ExpectedExportVersions, allowOmittedPriorMotions?: boolean, expectedParts?: string): Promise<SendResult>
  openWorkbench(target: { root: string; assetId: string; gameId?: string | null }, exportVersion: number): Promise<{ ok: true } | { ok: false; error: string }>
  characterPaletteFix(target: PaletteFixTarget, action: PaletteFixAction): Promise<PaletteFixResult>
  inspectSendParts(target: { root: string; assetId: string }, version: number): Promise<SendParts>
  inspectCharacterSend(target: { root: string; assetId: string; gameId?: string | null }): Promise<ExportPreviewResult>
  inspectLayeredProp(target: { root: string; assetId: string }, version: number, gameId: string | null): Promise<LayeredSendPreview>
  inspectEffects(root: string, entries: EffectSendEntry[], gameId: string | null): Promise<EffectSendRow[]>
  sendEffectSet(root: string, setId: string, entries: EffectSendEntry[], gameId: string | null): Promise<EffectSendOutcome>
  sendEffect(root: string, entry: EffectSendEntry, gameId: string | null): Promise<EffectSendOutcome>
  gameInfo(target: { root: string; assetId: string; withBundle?: boolean }): Promise<{ ok: true; info: AssetGameInfo } | { ok: false; error: string }>
  /** Opens the asset's export folder, or the library's `exports/` without an asset, in the system's file window. */
  openFolder(target: { root: string; assetId?: string; gameId?: string | null; effectSet?: boolean }): Promise<{ ok: true } | { ok: false; error: string }>
}

export const EXPORT_IPC = {
  aiRecordGames: 'export:ai-record-games',
  aiAssetRecords: 'export:ai-asset-records',
  saveAiAssetRecords: 'export:save-ai-asset-records',
  colorVariant: 'export:color-variant',
  saveWeaponFills: 'export:save-weapon-fills',
  send: 'export:send',
  png: 'export:png',
  motionGifPreview: 'export:motion-gif-preview',
  motionGifSave: 'export:motion-gif-save',
  workbench: 'export:workbench',
  inspectLayeredProp: 'export:inspect-layered-prop',
  inspectSendParts: 'export:inspect-send-parts',
  inspectCharacterSend: 'export:inspect-character-send',
  characterPaletteFix: 'export:character-palette-fix',
  inspectEffects: 'export:inspect-effects',
  sendEffect: 'export:send-effect',
  sendEffectSet: 'export:send-effect-set',
  info: 'export:info',
  open: 'export:open'
} as const

export interface EffectSendEntry {
  assetId: string
  version: number
}

export interface EffectSendIssue {
  level: 'block' | 'warn'
  text: string
}

export interface EffectSendRow extends EffectSendEntry {
  name: string
  valueEffect: boolean
  latestVersion: number | null
  newerPublishedVersion: number | null
  alreadySent: boolean
  /** W60m: some 판 of this effect went to the game before (a skill may already have it attached). */
  sentBefore: boolean
  sheet: import('./kinds').EffectJson['sheet'] | null
  /** M38: what a layered effect sends and the check rows the send dialog shows (m38-effect-layers.md 4절). */
  layered?: LayeredEffectSendInfo | null
  issues: EffectSendIssue[]
}

/** M38 보내기 창: one layered effect, baked with the chosen game's palette. */
export interface LayeredEffectSendInfo {
  /** Sheet layers by name, with their cut count. */
  sheets: { name: string; frameCount: number }[]
  /** Names of the `once` value layers sent as value layers. */
  values: string[]
  /** 「통과」, 「바뀜」 (colours snapped while baking, with the marked sheets) and 「알림」 rows. */
  checks: { level: 'pass' | 'changed' | 'note'; text: string; pictures?: { name: string; picture: string }[] }[]
}

export type EffectSendOutcome =
  | { state: 'sent'; exportVersion: number }
  | { state: 'skipped' }
  | { state: 'failed'; error: string }
