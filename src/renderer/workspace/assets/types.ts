import type { StageVersionRow, StageView } from '../../../shared/stages'
import type { RunView } from '../../../shared/runs'
import type { PoseParts } from '../../stage/tasks/PoseParts'
import type { CharacterTasksView, PoseTaskView } from '../../../shared/characterTasks'
import type { ComponentProps, ReactNode } from 'react'
import type { WorkspaceCheck, WorkspaceCommand, WorkspaceCrumbMenu, CharacterNavigation } from '../contract'
import type { TimelineRow } from '../timeline/types'
import type { StrideWork } from '../stride/useStrideWork'

/** Where the editor's canvas stands, for a picture drawn over it (a run's candidate on its cut). */
export interface CanvasAt {
  frameId: string
  width: number
  height: number
  zoom: number
  flip: boolean
}

/**
 * W81 F: what a character's work screen puts into the editor's frame. The editor keeps its canvas, tools, palette and
 * edits; the character gives the path's choices (동작 ▾ · 방향 ▾), its tasks, the one next action and the send box.
 */
export interface CharacterSlots extends CharacterNavigation {
  /** 레이어: `card` replaces the picked layer's own buttons (a request being written); null keeps them. */
  layerWork?: {
    card: (layer: { id: string; name: string }) => ReactNode | null
    onRedraw: (layer: { id: string; name: string }) => void
    redrawWhy: string | null
  }
  planOrder?: {
    queue: { current: Promise<void> }
    run: <T>(action: () => Promise<T>, history?: boolean) => Promise<T>
    hash: () => Promise<string | null>
  }
  crumbMenus: WorkspaceCrumbMenu[]
  /** W201 이어 보기, beside the other views of the picture. */
  sequence?: WorkspaceCommand
  task: string
  canvasSources?: {
    baseVersions: StageVersionRow[]
    stages: StageView[]
    versions: StageVersionRow[]
    runs: RunView[]
    rigPreview?: string | null
    motion: boolean
  }
  body?: boolean
  bodyDialog?: ReactNode
  bodyWork?: {
    pose: PoseTaskView | null
    recut: (source: CharacterTasksView) => void
    onReason?: () => void
    guideDetails: () => void
    /** The picked part, so it stays picked when the editor opens again after a save. */
    onPart: (id: string) => void
    stopCut?: WorkspaceCommand
    newCut: WorkspaceCommand
    aiJoints?: () => void
    redoJoints?: WorkspaceCommand
    model: () => void
    motion: (stageId: string) => void
    parts?: Omit<ComponentProps<typeof PoseParts>, 'rig' | 'picked' | 'onPick' | 'onHover' | 'setMessage' | 'display' | 'initialFinding'>
  }
  poseView?: 'joints' | 'parts' | 'pose'
  legacyRig?: boolean
  legacyJointsOnly?: boolean
  /** Replaces the editor's next action; undefined keeps the editor's (판 확정 under `commitLabel`). */
  next?: WorkspaceCommand | null
  /** The editor's 「판 확정」 under the kind's own name (「걷기 확정」). */
  commitLabel?: string
  /** Why the editor's own 판 확정 waits, over the editor's reason (what comes next is not read yet). */
  commitWait?: string | null
  /** What the picture review said 「아니요」 to on this draft: the editor's 판 확정 shows the reason field with it from the start. */
  confirmReasonFor?: string | null
  /** The next action once the draft is the same as its last version (나머지는 「○○ 확정」): 「게임에 보내기」. */
  afterCommit?: WorkspaceCommand
  state?: string | null
  stateDetail?: string
  /** W89 a1: why a run ended as it did (the state's 「검사에서 멈춤」, 「실행 실패」…), one line on the status bar. */
  note?: string | null
  /**
   * Which run end `note` is about (a run id and how it ended). A new key clears the editor's own last note; the same key
   * read again (a candidate read once more) keeps a later editor note over it (리뷰 9).
   */
  noteKey?: string | null
  /** Before the editor's own tool values on the second line. */
  bar?: ReactNode
  /** Replaces the editor's timeline (첫 동작: 「동작 없음 · + 걷기 …」). */
  timeline?: ReactNode
  /** The confirm box at the canvas's right (게임에 보내기). */
  side?: ReactNode
  /** Leaves out the editor's tools that do not fit this task (첫 동작: 관절 · 부위 · 연필). */
  tools?: readonly string[]
  /** The 울타리 changed: the next action cuts the parts again (on the pose task). */
  onRecutGuides?: () => void
  /** An edit refused after its editor closed (the screen moved to another motion or direction): said on this screen. */
  onLost?: (error: string) => void
  /** The draft's hash each time it changes (a motion's review and confirm are read for it). */
  onDraft?: (docHash: string) => void
  /**
   * W99 k4 리뷰 6: the draft's newest edit step each time it changes, also when the picture does not (an AI-planned
   * motion's words are a step of their own, undone and redone in turn).
   */
  onHistory?: (top: string) => void
  /** W81 F2b: the motion's own checks (계획 검사, 그림 검사 지적, 알림) in place of the editor's; a check goes to its cut and cell. */
  checks?: WorkspaceCheck[] | null
  checkActions?: WorkspaceCommand[]
  /** Why the motion's last 다시 검사 could not run. */
  checkNote?: string | null
  /** A new number opens the check list (「막힌 곳 보기」). */
  openChecks?: number
  /** Drawn over the picture (a run's candidate on its cut). */
  overlay?: (at: CanvasAt) => ReactNode
  /** W201 발 맞추기 of a walk: 「바닥 눈금」 on the canvas. */
  stride?: StrideWork | null
  /** The timeline's rows as the motion shows them (구간 above, the cut pictures, 몸 틀 below). */
  timelineRows?: (rows: TimelineRow[], frames: { id: string; tags: string[] }[]) => TimelineRow[]
  /** A row the editor does not own was shown or hidden (몸 틀). */
  onRowVisible?: (rowId: string, visible: boolean) => void
  /** 「고른 컷만 다시 요청」 from the edit menu: the picked cuts, or the shown cut when none is picked. */
  onRedoCuts?: (frameIds: string[], current: boolean) => void
  onRedoSelection?: (frameIds: string[], current: boolean) => void
  measureTools?: boolean
  /** The current or just discarded candidate's fit findings, for the same draft. */
  redoFitWarnings?: readonly string[]
  /** review-runrace 3, 4: why a redo request waits (stored words or the candidate's warnings not read yet), or null. */
  redoReadWhy?: string | null
}
