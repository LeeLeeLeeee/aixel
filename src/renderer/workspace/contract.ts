import type { CharacterTodo } from '../../shared/characterTodos'
import type { CharacterTasksView } from '../../shared/characterTasks'
import type { AssetGameInfo } from '../../shared/api'
import type { PropState } from '../../shared/kinds'
/**
 * W81 공통 작업 화면 규약 (~/agent-lab/_lead/w81/contract-workspace.md).
 * One asset opens one work screen. The frame (`WorkspaceFrame`) owns the fixed zones and their sizes; each kind fills
 * the zones with its own tools, canvas, palette and timeline rows, and gives the frame its commands and state as data.
 */

import type { CharacterGoal } from '../../shared/characterTasks'
import type { RunView } from '../../shared/runs'
import type { useRunChoice } from '../common/RunChoice'
import type { CharacterStep } from '../../shared/characterSteps'

/** Fixed sizes in px for the 1280×720 content of a 1280×760 window (the window's title bar is 40). */
export const WORKSPACE_SIZE = {
  /** 첫째 줄: 경로와 편집·보기·실행 목록·설정 메뉴. */
  top: 40,
  /** 둘째 줄: 하는 일 ▾, 도구 값과 보기, 지금 상태, 다음 행동 하나. */
  bar: 48,
  /** W100 픽셀 캐릭터(한 장 시작 제외)는 bar 대신 지도와 지금 할 일 두 줄을 쓴다.
   * 1280×760 기준 그림 칸 400, 시간표가 없으면 580. 끝·지금·필요·추천·선택·해당 없음과 별도로 경고 점을 붙인다. */
  map: 48,
  todo: 44,
  characterStateMax: 270,
  /** 왼쪽 도구 칸: 아이콘 단추 36(W82). */
  tools: 48,
  /** 오른쪽 칸(결정 5): 팔레트 112, 목록과 속성 176, 긴 행 192. 고를 것이 없으면 접는다(0). */
  palette: 112,
  list: 176,
  wide: 192,
  /** 시간표: 머리 줄 + 행 46씩 셋. 시간이 있는 화면에만 둔다; 없으면 그 자리를 그림이 쓴다. */
  timeline: 180,
  timelineHead: 40,
  row: 46,
  /** 시간표 왼쪽 이름 칸(레이어 이름은 여기 한 곳). W82: 머리 줄 아이콘 다섯과 속도가 들어가는 264. */
  names: 264,
  status: 40,
  /** 단추와 입력 칸의 높이. */
  control: 36,
  /** 둘째 줄 지금 상태 글자와 다음 행동 단추의 폭. */
  state: 170,
  next: 150
} as const

export const RUN_HISTORY_SIZE = 5

export interface CharacterAsset {
  root: string
  assetId: string
  name: string
  view: CharacterTasksView
  stageId: string
  runs: RunView[]
  game: { info: AssetGameInfo | null; error: string | null; reload: () => void }
  checkFocus?: Extract<CharacterTodo['focus'], { kind: 'check' }>
  onTodo: (todo: CharacterTodo) => void
  inspect?: (stageId: string, fromTask: string) => void
  onBodyCopy: (id: string) => void
  onStage: (id: string) => void
  onSend: () => void
  reload: () => void
}

export interface CharacterNavigation {
  asset?: CharacterAsset
  tasks: WorkspaceTaskGroup[]
  /** 목표를 직접 고를 때만 meta.goal을 쓴다. 값이 없으면 모형·관절·부위 중 하나라도 확정했거나
   * 대기 외 동작을 확정했을 때만 움직임까지다. 작업본·기준그림은 제외한다. 대기 이름은
   * game-workbench/app/src/shared/motionNames.json의 idle(idle·대기·서 있기·서있기·stand)을 따른다.
   * 동작 이름과 방향 동작의 원래 이름(of)은 NFC로 맞추고 양끝 공백과 대소문자 차이를 무시한다. */
  goal?: { value: CharacterGoal; set: (goal: CharacterGoal) => Promise<void> }
  map?: (CharacterStep & { open?: () => void })[]
  basis?: { next: WorkspaceCommand; reason?: string; directionPack?: { omit: boolean; toggle: () => void }; send: WorkspaceCommand; confirmModel?: WorkspaceCommand; refit: () => void }
  todo?: {
    current: string
    name?: string
    /** Said in place of the step's own reason and end. */
    why?: string
    done?: string
    running?: boolean
    run?: RunView
    history?: RunView[]
    keyboardTarget: { current: string | null }
    recommendation?: { label: string; reason: string }
    /** Said right before the next action (함께 보낼 거리). */
    along?: React.ReactNode
    secondary?: [] | [WorkspaceCommand] | [WorkspaceCommand, WorkspaceCommand]
  }
}

/** A thing a person can do from a menu, the status bar or the second line. */
export interface WorkspaceCommand {
  ai?: ReturnType<typeof useRunChoice>
  openAiOptions?: boolean
  aiOptions?: React.ReactNode
  reasonField?: React.ReactNode
  generations?: number
  aiTask?: RunView['task']['kind']
  /** Keep a disabled action's caption and position instead of opening the check list. */
  pending?: boolean
  /** Replace the primary button if its action changes between pointer down and up. */
  pressKey?: string
  id: string
  label: string
  run: () => void
  title?: string
  /** Shortcut shown beside the label, e.g. "⌘Z". */
  key?: string
  /** Set: the command stays in its place, off, with this reason on hover. */
  disabledWhy?: string | null
  /** A toggle: shown with 「✓」 when on. */
  on?: boolean
}

/**
 * One 단계 탭 of the second line and one row of the 묶음 메뉴. `status` is said in the menu as given (「끝 · 2판」); the tab
 * says only its word under the name: 끝 · 지금 · 남음 · 건너뜀 (`tabStatus`).
 */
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
  /** The 묶음 단추's name when this group's tab is shown (「그림 만들기」), or a menu heading (「앞선 판」). */
  title?: string
  tasks: WorkspaceTask[]
  /** Only in the 묶음 메뉴 (앞선 판, 동작 목록): never tabs, never counted as 단계. */
  menuOnly?: boolean
}

/** 결정 4: 단계가 이만큼 이상인 종류만 묶음 단추를 둔다. */
export const GROUP_BUTTON_FROM = 7

/**
 * 둘째 줄 왼쪽에 무엇을 둘지: 단계가 7개 이상이면 묶음 단추와 그 묶음의 탭, 아니면 탭만(모든 단계). `menuOnly` groups never
 * become tabs and are not counted.
 */
export function stageTabs(groups: WorkspaceTaskGroup[]): {
  grouped: boolean
  group: WorkspaceTaskGroup | null
  tabs: WorkspaceTask[]
  steps: WorkspaceTask[]
  current: WorkspaceTask | null
} {
  const stepGroups = groups.filter((group) => !group.menuOnly && group.tasks.length)
  const steps = stepGroups.flatMap((group) => group.tasks)
  const grouped = steps.length >= GROUP_BUTTON_FROM
  const group = stepGroups.find((g) => g.tasks.some((task) => task.current)) ?? stepGroups[0] ?? null
  return { grouped, group, tabs: grouped ? group?.tasks ?? [] : steps, steps, current: steps.find((task) => task.current) ?? null }
}

/** The word under a tab's name. */
export function tabStatus(task: WorkspaceTask): '끝' | '지금' | '남음' | '건너뜀' | '바뀜' {
  if (task.current) return '지금'
  if (task.status.startsWith('끝')) return '끝'
  // W83 E2: done once, but what it was made from changed since (16조각 after the 경계 모양 moved): to do again.
  if (task.status.startsWith('바뀜')) return '바뀜'
  if (task.status.startsWith('건너뜀')) return '건너뜀'
  return '남음'
}

/**
 * 써 보기2 3: the 묶음 메뉴 row's words. The menu keeps the detail it is given (「끝 · 2판」, 「작업본」), but the current step
 * says 지금 first, as its tab does: never 「남음」 on the step being worked.
 */
export function menuStatus(task: WorkspaceTask): string {
  if (!task.current) return task.status.startsWith('지금') ? tabStatus(task) : task.status
  if (task.status.startsWith('지금')) return task.status
  return task.status && task.status !== '남음' ? `지금 · ${task.status}` : '지금'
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
  /** 막힘 stops 받기·확정·보내기; 알림 does not. `unverified`: the app could not tell; folded at the end, not counted. */
  level: 'block' | 'warn' | 'size' | 'unverified'
  label: string
  text?: string
  /** 「컷 4 · 2픽셀」. */
  where: string
  spot?: WorkspaceSpot
  redraw?: () => void
  /** The screen has a button that fixes it: listed before the other 알림. */
  fix?: boolean
  /** The one cut it is about: checks of the same words are one row (`arrangeChecks`). */
  cut?: { number: number; note?: string }
  /** W240: how many arms and legs an `unverified` row says nothing of. */
  limbs?: number
  /** The checks this row stands for, one per cut. */
  cuts?: WorkspaceCheck[]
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
  /** W160: the state picture shown on 06 상태. */
  propState?: PropState
  /** Which direction to show in the item workspace reference. */
  itemFacing?: 'front' | 'back'
  /** Alignment mark on the item canvas. The item's grip is part of its document. */
  itemAnchor?: { x: number; y: number }
  /** Previous alignment marks and the finishing edit that was newest when each mark moved. */
  itemAnchorUndo?: { point: { x: number; y: number }; finishEditId: string | null }[]
  view?: WorkspaceView
}

export interface WorkspaceView {
  zoom: number
  /** Zoomed by hand; without it the picture is fitted to the room it has. */
  zoomed?: true
  scrollLeft: number
  scrollTop: number
  /** Kept in the session only (not across a restart). */
  selection?: { x: number; y: number; w: number; h: number; mask?: readonly boolean[] } | null
}

/** A row of the timeline's long row list (46 high). Its name cell is 264 wide; `cells` fill the rest. */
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
  note?: string
  items: WorkspaceCommand[]
  disabledWhy?: string | null
}
