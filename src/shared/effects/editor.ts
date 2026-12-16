export const EFFECT_VALUES_METHOD = 'effect-values'
export const EFFECT_VALUES_STAGE = 'values'

import type { EditorTarget } from '../editor'
import type { StageReply } from '../effectStage'
import type { EffectSheetLayerJson } from '../layered/types'
import type { EffectFile, EffectPalettes } from './types'
import type { ValueLayerSampling, ValueTimeline, ValueTouchKey, ValueTouchPixel, ValueTouchSample, ValueTouchStatus } from './touches'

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
  timelines: ValueTimeline[]
  touchStatuses: ValueTouchStatus[]
}

export interface ValueTouchPreview {
  layerId: string
  layer: EffectSheetLayerJson
  picture: string
}

export interface ValueEffectCheck {
  level: 'block' | 'warn'
  text: string
  touch?: ValueTouchKey & { kind: 'palette' | 'detached' }
}

export type ValueTouchAction =
  | { type: 'write-touch'; key: ValueTouchKey; fingerprint: string; pixels: ValueTouchPixel[] }
  | { type: 'reattach-touch'; from: ValueTouchKey; key: ValueTouchKey; fingerprint: string; pixels: ValueTouchPixel[] }
  | { type: 'discard-touch'; key: ValueTouchKey }
  | { type: 'set-sampling'; layerId: string; sampling: Omit<ValueLayerSampling, 'layerId'> | null }
  | { type: 'map-touch-color'; key: ValueTouchKey; fingerprint: string; from: string; to: string; gameId?: string | null }

export type EffectEditorAction = { hash: string } & (
  | { type: 'edit'; document: EffectFile; reason: string }
  | { type: 'undo' | 'redo'; id: string }
  | { type: 'save' }
  | ValueTouchAction
)

export const EFFECT_EDITOR_IPC = {
  open: 'effect-editor:open',
  act: 'effect-editor:act',
  version: 'effect-editor:version',
  sample: 'effect-editor:sample',
  checks: 'effect-editor:checks',
  touchReference: 'effect-editor:touch-reference',
  touchPreview: 'effect-editor:touch-preview'
} as const

export interface AixelEffectEditorApi {
  open(target: EditorTarget): Promise<StageReply<EffectEditorView>>
  act(target: EditorTarget, action: EffectEditorAction): Promise<StageReply<EffectEditorView>>
  version(target: EditorTarget, version: number): Promise<StageReply<EffectFile>>
  sample(target: EditorTarget, input: ValueTouchKey & { hash: string; gameId?: string | null }): Promise<StageReply<ValueTouchSample>>
  checks(target: EditorTarget, input: { hash: string; gameId: string | null }): Promise<StageReply<ValueEffectCheck[]>>
  touchPreview(target: EditorTarget, hash: string): Promise<StageReply<ValueTouchPreview[]>>
  touchReference(target: EditorTarget, input: ValueTouchKey & { hash: string }): Promise<StageReply<string>>
}
