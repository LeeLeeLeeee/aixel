import type { RigBuilder } from '../core/ai/rigTools'
import { readMotion } from '../core/stages/motions'
import { createRigBuilder, renderRigTurns } from '../core/stages/rigMotion'
import { readPinned } from '../core/stages/state'
import { isMotionStage } from '../shared/motions'
import type { EditorSession, RigTurner } from './editorService'
import { getStageRunOptions } from './stageSettings'

export function rigBuilderFor(root: string, aiDraft?: string): RigBuilder {
  return async (request) => {
    const options = await getStageRunOptions()
    return createRigBuilder(root, { ...options, resourceRoot: options.resourceRoot ?? process.cwd() }, aiDraft)(request)
  }
}

export function rigTurnerFor({ asset, stage }: Pick<EditorSession, 'asset' | 'stage'>): RigTurner {
  return async ({ document, layerId, bone, degrees, pose }) => {
    let setup = document
    if (isMotionStage(stage.stageId)) {
      const draft = await stage.readDraft()
      const source = draft.origin?.inputs[0] ?? (await readMotion(stage)).source
      setup = (await readPinned(asset, source)).document
    }
    const options = await getStageRunOptions()
    return renderRigTurns(asset, setup, document, layerId, { ...options, resourceRoot: options.resourceRoot ?? process.cwd() }, { bone, degrees, pose })
  }
}
