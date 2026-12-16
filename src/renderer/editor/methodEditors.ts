import type { ComponentType } from 'react'
import type { EditorTarget } from '../../shared/editor'

export interface MethodEditorProps {
  target: EditorTarget
  onBack: () => void
  onStage: (() => void) | null
  onOpenStage?: (stageId: string) => void
  workScreen?: boolean
}

/** The key is the drawing method ID stored on the asset. */
export type MethodEditorRegistry = ReadonlyMap<string, ComponentType<MethodEditorProps>>
