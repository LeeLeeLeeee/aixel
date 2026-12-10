export const EFFECT_VALUES_METHOD = 'effect-values'
export const EFFECT_VALUES_STAGE = 'values'

import type { EditorTarget } from '../editor'
import type { StageReply } from '../effectStage'
import type { EffectFile, EffectPalettes } from './types'

export interface EffectEditorView {
  document: EffectFile
  hash: string
  dirty: boolean
  undoId: string | null
  redoId: string | null
  versions: number[]
  palettes: EffectPalettes
  blockers: string[]
  profile: { gameId: string; version: number } | null
}

export type EffectEditorAction = { hash: string } & (
  | { type: 'edit'; document: EffectFile; reason: string }
  | { type: 'undo' | 'redo'; id: string }
  | { type: 'save' }
)

export const EFFECT_EDITOR_IPC = {
  open: 'effect-editor:open',
  act: 'effect-editor:act',
  version: 'effect-editor:version'
} as const

export interface AixelEffectEditorApi {
  open(target: EditorTarget): Promise<StageReply<EffectEditorView>>
  act(target: EditorTarget, action: EffectEditorAction): Promise<StageReply<EffectEditorView>>
  version(target: EditorTarget, version: number): Promise<StageReply<EffectFile>>
}
