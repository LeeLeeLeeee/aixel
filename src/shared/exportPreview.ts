import type { Direction } from './rig'

export const EXPORT_PLAN_CHANGED = '보내려던 사이 '
/** B13: a character that started from a T pose and has no confirmed base-direction 대기 (서 있기) yet. */
export const STAND_MISSING = '서 있기 없음: T자로 시작한 캐릭터는 기준 방향 「서 있기」를 확정해야 보낼 수 있습니다.'
/** B13: followed by each picture (`기준그림`, `기준그림-e`, motion names) whose 바닥 그림자 cannot be baked, with why. */
export const SHADOW_MISSING = '그림자 없는 그림: 바닥 그림자를 켜면 모든 동작 시트와 기준 그림에 굽는데, 그림자를 만들 수 없는 그림이 있습니다. 까닭을 해결하거나 바닥 그림자를 꺼 주세요. '
export const EXPORT_MARKS_RECOVERY_FAILED = '묶음은 보관함에 있지만 보낸 판 기록을 정리하지 못했습니다.'

/** The send selection and the versions used to decide its warnings. The base number is passed separately. */
export interface ExpectedExportVersions {
  baseStageId: string
  stages: Record<string, number>
  sources: Record<string, number | null>
  settingsHash: string
}

export type ExportPreviewExclusion = {
  kind: 'unconfirmed' | 'missing-original' | 'missing-direction'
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
  exportVersion: number
  at: string | null
  stages: { stageId: string; version: number }[]
}

export interface ExportPreview {
  baseStageId: string
  baseVersion: number | null
  sideView: boolean
  sendShadow?: boolean
  baseDirection?: Direction
  gameDirections?: readonly Direction[]
  expectedVersions: ExpectedExportVersions
  rows: ExportPreviewRow[]
  blockers: string[]
  olderSourceMotions: string[]
  lastExport: { exportVersion: number; at: string } | null
  history: ExportHistoryEntry[]
  historyNote: string
}

export type ExportPreviewResult = { ok: true; preview: ExportPreview } | { ok: false; error: string }
