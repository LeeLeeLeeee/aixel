import type { ReactNode } from 'react'

export interface TimelineColumn {
  id: string
  label: string
  durationMs?: number
  keyCut?: boolean
  candidate?: boolean
  blocked?: boolean
  /** A short warning in the cut itself, in the warning colour; `note` explains it. */
  warn?: string
  note?: string
  durationEdit?: { minMs: number; maxMs: number; gestureMinMs?: number }
}

export type TimelineIntervalHandle = 'move' | 'start' | 'end'

export interface TimelineIntervalTime {
  startMs: number
  durationMs: number
  /** The value to save when a resize is displayed in whole loops. */
  requestedDurationMs?: number
  /** Letting go here saves something even though the times shown are the same (정한 시간 → 시전 동안). */
  changed?: boolean
}

export interface TimelineInterval extends TimelineIntervalTime {
  id: string
  label?: string
  edit?: {
    move?: boolean
    start?: boolean
    end?: boolean
    minDurationMs?: number
    /** Supply this when the interval must fit inside a fixed amount of time. */
    endLimitMs?: number
    project?: (handle: TimelineIntervalHandle, deltaMs: number) => TimelineIntervalTime
    endKeyStepMs?: number
  }
}

export interface TimelineRow {
  id: string
  name: string
  visible?: boolean
  locked?: boolean
  /** A group's own row: whether its layers' rows show. */
  open?: boolean
  inGroup?: boolean
  note?: string
  /** W87: the row's own setting in the name cell (프레임 이펙트 「바닥」), for a row that is not picked or hidden. */
  control?: ReactNode
  cells?: Readonly<Record<string, ReactNode>>
  intervals?: readonly TimelineInterval[]
  /** W116: the row's own things on a time track, over its intervals (손질 컷, 막대 안의 점, 한 바퀴). */
  track?: ReactNode
}

export type TimelineAxis =
  | { kind: 'columns'; columns: readonly TimelineColumn[]; columnWidth?: number; canCheck?: boolean }
  /** `playMs`: where playback really ends, when the ruler is drawn longer than that. */
  | { kind: 'time'; durationMs: number; playMs?: number; pxPerMs?: number; tickMs?: number }

export interface TimelineSelection {
  rowId: string | null
  cutId: string | null
  checkedIds?: readonly string[]
  /** The cells the next edit changes, when that is more than the one shown. */
  editing?: { rowIds: readonly string[]; cutIds: readonly string[] }
}

export type TimelineCommand =
  | { type: 'selectRow'; rowId: string }
  | { type: 'selectCut'; cutId: string }
  | { type: 'selectCell'; rowId: string; cutId: string }
  | { type: 'checkCut'; cutId: string; checked: boolean }
  | { type: 'setRowVisible'; rowId: string; visible: boolean }
  | { type: 'setRowLocked'; rowId: string; locked: boolean }
  | { type: 'openRow'; rowId: string; open: boolean }
  | { type: 'setCutDuration'; cutId: string; durationMs: number; expectedHash: string; typed?: true; checkedIds?: readonly string[] }
  | ({ type: 'setInterval'; rowId: string; intervalId: string; expectedHash: string } & TimelineIntervalTime)

export type TimelineSpeed = 0.25 | 0.5 | 1 | 2

export interface TimelinePlayback {
  playing: boolean
  sceneMs: number
  speed: TimelineSpeed
  repeat: boolean
  canPlay: boolean
  toggle(): void
  setSpeed(speed: TimelineSpeed): void
  setRepeat?(repeat: boolean): void
}
