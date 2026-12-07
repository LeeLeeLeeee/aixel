import type { RigBuilder } from '../core/ai/rigTools'
import { createRigBuilder } from '../core/stages/rigMotion'
import { getStageRunOptions } from './stages'

export function rigBuilderFor(root: string, aiDraft?: string): RigBuilder {
  return async (request) => {
    const options = await getStageRunOptions()
    return createRigBuilder(root, { ...options, resourceRoot: options.resourceRoot ?? process.cwd() }, aiDraft)(request)
  }
}
