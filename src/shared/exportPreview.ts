import type { Direction } from './rig'
import type { TrailSend } from './trail'

export const EXPORT_PLAN_CHANGED = '보내려던 사이 '
export const PALETTE_OUTSIDE = '받는 게임의 팔레트 밖 색'

/** B13: a character that started from a T pose and has no confirmed base-direction 대기 (서 있기) yet. */
export const STAND_MISSING = '서 있기 그림 확정 전: T자로 시작한 캐릭터는 기준 방향 「서 있기」의 그림까지 확정해야 보낼 수 있습니다.'
export const EXPORT_MARKS_RECOVERY_FAILED = '묶음은 보관함에 있지만 보낸 판 기록을 정리하지 못했습니다.'

/** The send selection and the versions used to decide its warnings. The base number is passed separately. */
export interface ExpectedExportVersions {
  baseStageId: string
  stages: Record<string, number>
  sources: Record<string, number | null>
  settingsHash: string
  targetProfile?: { gameId: string; version: number }
  sourceCamera?: 'side' | 'top-down' | 'quarter'
  targetCamera?: 'side' | 'top-down' | 'quarter'
  creationHeight?: number
}

export type ExportPreviewExclusion = {
  /** `mirrored`: not in the bundle, and the game plays the other side mirrored, so nothing is missing. */
  kind: 'unconfirmed' | 'missing-original' | 'missing-direction' | 'mirrored'
  reason: string
}

export interface ExportPreviewComparison {
  status: 'ready' | 'new' | 'record-missing' | 'picture-missing'
  current: string | null
  previous: string | null
  previousVersion: number | null
  changedCells: number | null
  movedPoints: number | null
  reason?: string
  movedPointsReason?: string
}

export interface ExportPreviewRow {
  id: string
  stageId: string
  kind: 'base' | 'direction' | 'motion'
  name: string
  label: string
  version: number | null
  frameCount: number
  direction?: Direction
  reflectedFrom?: Direction
  originalMotion?: string
  source?: { stageId: string; version: number }
  latestSource?: { stageId: string; version: number }
  olderSource?: boolean
  sideUnknown?: boolean
  exclusion?: ExportPreviewExclusion
  comparison?: ExportPreviewComparison
}

export interface ExportHistoryEntry {
  rigConfiguration?: number
  targetProfile?: { gameId: string; version: number }
  exportVersion: number
  at: string | null
  stages: { stageId: string; version: number }[]
}

export type WeaponFills = Record<string, Record<number, string>>
export interface WeaponCut {
  id: string
  key: string
  picture: string
  width: number
  height: number
  holes: Record<number, string>
  colors: string[]
  fills: Record<number, string>
}

export interface ExportPreview {
  weaponless?: { name: string; cuts: WeaponCut[] }[]
  baseStageId: string
  baseVersion: number | null
  sideView: boolean
  baseDirection?: Direction
  gameDirections?: readonly Direction[]
  expectedVersions: ExpectedExportVersions
  rows: ExportPreviewRow[]
  blockers: string[]
  paletteIssues?: PaletteIssue[]
  olderSourceMotions: string[]
  omittedPriorMotions?: string[]
  lastExport: { exportVersion: number; at: string } | null
  history: ExportHistoryEntry[]
  historyNote: string
  viewpointNote?: string
  scaleNote?: string
  /** W132: drawn directions a character that started with its arms out stands in with them out. */
  standNote?: string
  /** W219: the snake's parts, for a character that has them. */
  trail?: TrailSend
}

export type ExportPreviewResult = { ok: true; preview: ExportPreview } | { ok: false; error: string }

export interface PaletteIssue {
  path: string
  label: string
  color: string
  cuts: { number: number; pixels: number }[]
  pixels: number
  canEdit: boolean
}

export interface PaletteFixTarget {
  root: string
  assetId: string
  gameId: string
  path: string
  color: string
}

export interface PaletteFixView {
  revision: string
  draftHash: string
  width: number
  height: number
  palette: string[]
  cuts: { number: number; picture: string; cells: number[]; after?: string }[]
  /** What confirming this picture leaves for other stages. */
  note?: string
}

export type PaletteFixAction =
  | { kind: 'open' }
  | { kind: 'preview' | 'apply'; revision: string; draftHash: string; cuts: number[]; replacement: string }
  | { kind: 'undo' | 'redo'; revision: string; editId: string; draftHash: string }
  | { kind: 'confirm'; revision: string; editId: string; draftHash: string; reason?: string }

/** Why this picture cannot be confirmed from the palette window, and the stage where the person finishes it. */
export interface PaletteFixBlock {
  stageId: string
  text: string
  /** Work the person left unconfirmed there. */
  remaining?: string[]
  /** A motion drawn on an older 기준 판 can stay on it (옛 기준 그대로 쓰기). */
  keepSource?: true
}

export type PaletteFixResult =
  | { ok: true; view: PaletteFixView; editId?: string }
  | { ok: true; version: number; message?: string }
  | { ok: true; blocked: PaletteFixBlock }
  | { ok: true; reasonFor: string }
  | { ok: true; reviewNeeded: { stageId: string; producer: 'claude' | 'codex' | null } }
  | { ok: false; error: string }
