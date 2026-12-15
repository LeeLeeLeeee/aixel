import type { ReactNode } from 'react'
import type { WorkspaceCommand, WorkspaceCrumbMenu, WorkspaceTaskGroup } from '../contract'

/**
 * W81 F: what a character's work screen puts into the editor's frame. The editor keeps its canvas, tools, palette and
 * edits; the character gives the path's choices (동작 ▾ · 방향 ▾), its tasks, the one next action and the send box.
 */
export interface CharacterSlots {
  crumbMenus: WorkspaceCrumbMenu[]
  task: string
  tasks: WorkspaceTaskGroup[]
  /** Replaces the editor's next action; undefined keeps the editor's (판 확정 under `commitLabel`). */
  next?: WorkspaceCommand | null
  /** The editor's 「판 확정」 under the kind's own name (「걷기 확정」). */
  commitLabel?: string
  /** The next action once the draft is the same as its last version (나머지는 「○○ 확정」): 「게임에 보내기」. */
  afterCommit?: WorkspaceCommand
  state?: string | null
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
}
