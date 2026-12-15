/**
 * W81 공통 작업 화면 규약 (~/agent-lab/_lead/w81/contract-workspace.md).
 * One asset opens one work screen. The frame (`WorkspaceFrame`) owns the fixed zones and their sizes; each kind fills
 * the zones with its own tools, canvas, palette and timeline rows, and gives the frame its commands and state as data.
 */

/** Fixed sizes in px for the 1280×720 content of a 1280×760 window (the window's title bar is 40). */
export const WORKSPACE_SIZE = {
  /** 첫째 줄: 경로와 편집·보기·실행 목록·설정 메뉴. */
  top: 40,
  /** 둘째 줄: 하는 일 ▾, 도구 값과 보기, 지금 상태, 다음 행동 하나. */
  bar: 48,
  /** 왼쪽 도구 칸. */
  tools: 64,
  /** 오른쪽 팔레트 칸; 칠하지 않는 일에서는 접는다(0). */
  palette: 112,
  /** 시간표: 머리 줄 + 행 셋. */
  timeline: 180,
  timelineHead: 40,
  row: 40,
  /** 시간표 왼쪽 이름 칸(레이어 이름은 여기 한 곳). */
  names: 240,
  status: 40,
  /** 단추와 입력 칸의 높이. */
  control: 36,
  /** 둘째 줄 지금 상태 글자와 다음 행동 단추의 폭. */
  state: 180,
  next: 150
} as const

/** A thing a person can do from a menu, the status bar or the second line. */
export interface WorkspaceCommand {
  id: string
  label: string
  run: () => void
  /** Shortcut shown beside the label, e.g. "⌘Z". */
  key?: string
  /** Set: the command stays in its place, off, with this reason on hover. */
  disabledWhy?: string | null
  /** A toggle: shown with 「✓」 when on. */
  on?: boolean
}

/** One row of 「하는 일 ▾」. `status` is the text on the right: 「끝 · 시안 1」, 「지금」, 「남음」. */
export interface WorkspaceTask {
  id: string
  label: string
  status: string
  current?: boolean
  /** Left out: the row is shown but cannot be opened from here. */
  open?: () => void
  disabledWhy?: string | null
}

export interface WorkspaceTaskGroup {
  /** 「앞선 판」 and the like; the first group has none. */
  title?: string
  tasks: WorkspaceTask[]
}

/** Where a check points: the frame calls `onCheck`, and the kind selects that cut and layer and brings the cells in view. */
export interface WorkspaceSpot {
  frameId?: string
  layerId?: string
  cells?: { x: number; y: number }[]
}

/** One 막힘 or 알림 of the status bar's check list. */
export interface WorkspaceCheck {
  id: string
  /** 막힘 stops 받기·확정·보내기; 알림 does not. */
  level: 'block' | 'warn'
  label: string
  /** 「컷 4 · 2픽셀」. */
  where: string
  spot?: WorkspaceSpot
}

/**
 * 진입과 복귀: what a work screen opens on, and what it remembers to come back to.
 * The ids are the stored ones (asset, stage, version, motion, frame, layer); the view part is the person's own place.
 */
export interface WorkspacePlace {
  assetId: string
  stageId: string | null
  /** A confirmed 판; null or left out: the 작업본. */
  versionId?: string | null
  /** For a motion: its id and direction (F). */
  motionId?: string
  direction?: string
  frameId?: string
  layerId?: string
  /** Alignment mark on the item canvas. The item's grip is part of its document. */
  itemAnchor?: { x: number; y: number }
  /** Previous alignment marks and the finishing edit that was newest when each mark moved. */
  itemAnchorUndo?: { point: { x: number; y: number }; finishEditId: string | null }[]
  view?: WorkspaceView
}

export interface WorkspaceView {
  zoom: number
  scrollLeft: number
  scrollTop: number
  /** Kept in the session only (not across a restart). */
  selection?: { x: number; y: number; w: number; h: number } | null
}

/** A row of the timeline's long row list. Its name cell is 240 wide; `cells` fill the rest. */
export interface WorkspaceRow {
  id: string
  name: React.ReactNode
  cells?: React.ReactNode
}

/** F: a choice in the path (「걷기 ▾」): its current label and the menu it opens. */
export interface WorkspaceCrumbMenu {
  id: string
  label: string
  /** The menu's accessible name (「동작」, 「방향」). */
  menuLabel: string
  items: WorkspaceCommand[]
  disabledWhy?: string | null
}
