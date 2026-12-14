import type { TodoFocus } from '../../shared/characterTodos'
import type { RigMotionIssueCell } from '../../shared/motions'
import type { RigTool } from './useRigTools'

export interface EditorStart {
  partId?: string
  tool?: RigTool | 'pencil'
  showHidden?: boolean
  frameId?: string
  issueCell?: RigMotionIssueCell
}

export type StageOrigin = {
  kind: 'stage'
  assetId: string
  stageId: string
  note: string | null
  cuts?: string[]
  todoFocus?: TodoFocus
  /** Opened by a skill effect set's [편집]. */
  fromSet?: string
  /** Show the stage even where a character task screen would normally open. */
  classic?: boolean
  /** B7: the task screen's stage this stage screen was opened from (「일 화면으로 돌아가기」), kept across stage moves. */
  fromTask?: string
  /** B7: 게임에 보내기 of a character with tasks, opened from its 일 줄. */
  send?: boolean
}

export type MotionOrigin = {
  kind: 'motion'
  assetId: string
  stageId: string | null
  frameIds?: string[]
  todoFocus?: TodoFocus
  /** Reset the motion form when starting a new cut redraw selection. */
  redo?: number
}

export type EditorOrigin = StageOrigin | MotionOrigin

export type EditorScreen = {
  kind: 'editor'
  assetId: string
  stageId: string | null
  method?: string
  note?: string
  start?: EditorStart
  classic?: boolean
  /** B7: the stage screen it goes back to was opened from this task screen's stage. */
  fromTask?: string
  back?: EditorOrigin
}

export function editorFrom(
  back: EditorOrigin,
  stageId: string,
  fields: Pick<EditorScreen, 'method' | 'note' | 'start'> = {}
): EditorScreen {
  return { kind: 'editor', assetId: back.assetId, stageId, back, ...fields }
}
