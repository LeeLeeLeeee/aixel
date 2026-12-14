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
  back?: EditorOrigin
}

export function editorFrom(
  back: EditorOrigin,
  stageId: string,
  fields: Pick<EditorScreen, 'method' | 'note' | 'start'> = {}
): EditorScreen {
  return { kind: 'editor', assetId: back.assetId, stageId, back, ...fields }
}
