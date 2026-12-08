import type { RigMotionIssueCell } from './motions'

export type TodoFocus =
  | { kind: 'check'; checkKey?: string; frameId?: string; cell?: RigMotionIssueCell; editor?: boolean }
  | { kind: 'plan'; cut?: number }
  | { kind: 'conflict'; cutId: string }
  | { kind: 'shape'; key: string }
  | { kind: 'status' }

export interface CharacterTodo {
  id: string
  status: 'block' | 'decision' | 'notice'
  stageId: string
  stage: string
  cut?: string
  problem: string
  remedy: string
  focus: TodoFocus
  runId?: string
}

export interface CharacterTodosView {
  rows: CharacterTodo[]
  stageLabels: Record<string, string>
  poseReviewRuns: string[]
}
