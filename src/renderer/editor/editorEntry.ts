import type { PixelConfirmNext } from '../../shared/characterTasks'
import type { CharacterTaskId } from '../../shared/characterTasks'
import type { TodoFocus } from '../../shared/characterTodos'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { RIG_STAGES } from '../../shared/rig'
import { PIXEL_CHARACTER_BASE } from '../../shared/stages'
import { taskReturnLabel } from '../stage/words'
import type { RigMotionIssueCell } from '../../shared/motions'
import type { GuideProblem } from '../../shared/partGuides'
import type { RigTool } from './useRigTools'

export interface EditorStart {
  partId?: string
  guideGroupId?: string
  guideProblemCells?: GuideProblem['cells']
  retryGuideCut?: true
  tool?: RigTool | 'pencil'
  showHidden?: boolean
  frameId?: string
  checkedCuts?: string[]
  issueCell?: RigMotionIssueCell
}

export type EditorStageReturn = { recutGuides: true }

/** The scratch editor runs the requested navigation after putting or discarding its picture. */
export type LayerExitGuard = (leave: (message?: string) => void) => boolean

export type StageOrigin = {
  kind: 'stage'
  assetId: string
  stageId: string
  note: string | null
  cuts?: string[]
  todoFocus?: TodoFocus
  todoRunId?: string
  /** The wall form that opened this material’s redo stays mounted while this stage is open. */
  materialRedoReason?: string
  /** Opened by a skill effect set's [편집]. */
  fromSet?: string
  /** Keep the batch results open behind the work screen. */
  fromBatch?: boolean
  /** Open the map's native body workspace while retaining the batch return. */
  mapStage?: boolean
  /** Keep the map while inspecting a request or a changed input. */
  inspect?: boolean
  /** Show the stage even where a character task screen would normally open. */
  classic?: boolean
  /** B7: the originating task's stage, kept across stage moves. */
  fromTask?: string
  /** B7: 게임에 보내기 of a character with tasks, opened from its 일 줄. */
  send?: boolean
  afterTouch?: PixelConfirmNext
}

export type MotionOrigin = {
  kind: 'motion'
  assetId: string
  stageId: string | null
  frameIds?: string[]
  currentCut?: boolean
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

/** A to-do's 「편집기에서 손질」: the editor opens on the check's cut and cell. Other to-dos open no editor. */
export function todoEditorStart(focus: TodoFocus): EditorStart | null {
  if (focus.kind !== 'check' || !focus.editor) return null
  return { issueCell: focus.cell, frameId: focus.frameId }
}

const [DESIGN, ...PIXEL_STAGES] = PIXEL_CHARACTER_BASE
const TASK_OF_STAGE = new Map<string, CharacterTaskId>([
  [DESIGN, 'design'],
  ...PIXEL_STAGES.map((id): [string, CharacterTaskId] => [id, 'pixel']),
  ...[MANNEQUIN_STAGE, ...RIG_STAGES].map((id): [string, CharacterTaskId] => [id, 'pose'])
])

function taskReturnLabelForStage(stageId: string): string | undefined {
  const task = TASK_OF_STAGE.get(stageId)
  return task ? taskReturnLabel(task) : undefined
}

/**
 * W74 wfix-d (W4-05): the editor's way back is named for the screen it opens. `motionStage`: an editor opened
 * without an origin on a motion stage goes back to 동작. A task screen origin is named for its task.
 */
export function editorReturnLabel(back: EditorOrigin | undefined, motionStage: boolean): string {
  if (back?.kind === 'motion' || (!back && motionStage)) return '동작으로 돌아가기'
  return (back?.kind === 'stage' && !back.classic ? taskReturnLabelForStage(back.stageId) : undefined) ?? '단계 화면으로'
}
