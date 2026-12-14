import type { RigMotionIssueCell } from './motions'

export const PALETTE_MATCH_TODO_GROUP = 'check:paletteMatch'

export type TodoFocus =
  /** W66 L1 `recheck`: the row is 「다시 검사 필요」; its button runs 다시 검사 on the stage instead of opening the editor. */
  | { kind: 'check'; checkKey?: string; frameId?: string; cell?: RigMotionIssueCell; editor?: boolean; recheck?: boolean }
  | { kind: 'plan'; cut?: number }
  | { kind: 'conflict'; cutId: string }
  | { kind: 'shape'; key: string }
  | { kind: 'status' }

export interface CharacterTodo {
  id: string
  status: 'block' | 'decision' | 'waivable' | 'notice'
  stageId: string
  stage: string
  cut?: string
  problem: string
  /** M20 (17): a stopped run's own error words (a Python error, a path), folded under 「자세히」. */
  detail?: string
  remedy: string
  focus: TodoFocus
  runId?: string
  /** U2 (12): rows of one kind share a key; the 할 일 list shows them as one group under the label. */
  group?: { key: string; label: string }
}

export interface CharacterTodosView {
  rows: CharacterTodo[]
  stageLabels: Record<string, string>
  /** Per stage, when its draft or versions last changed (ISO time); a run that stopped before that is no longer a todo. */
  changedAt: Record<string, string>
  poseReviewRuns: string[]
}
