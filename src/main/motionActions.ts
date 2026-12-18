import { openAsset } from '../core/asset'
import { listAssetIds, openLibrary } from '../core/library'
import { templateMade } from '../core/stages/modelMotion'
import { currentRejection, findMotions, sameSource } from '../core/stages/motions'
import type { MotionAction } from '../shared/motions'
import { DIRECTION_WORDS } from '../shared/rig'
import { pickGoing } from './motionPick'
import { runService } from './runner/service'

export async function motionActions(root: string): Promise<MotionAction[]> {
  const lib = await openLibrary(root)
  const runs = runService()
  const ids = await listAssetIds(lib)
  const actions = await Promise.all(ids.map(async (assetId) => {
    const asset = await openAsset(lib, assetId).catch(() => null)
    if (asset?.meta.kind !== 'character' || !Object.keys(asset.meta.motions).length) return []
    const motions = await findMotions(asset).catch(() => [])
    if (!motions.length) return []
    await runs.assetRuns(lib.root, assetId)
    const found = await Promise.all(motions.map(async ({ stage, settings }): Promise<MotionAction | null> => {
      const target = { root: lib.root, assetId, stageId: stage.stageId }
      const name = settings.of ?? settings.request.name
      if (pickGoing(target, name)) return null
      const run = runs.active(target)
      if (run?.state === 'queued' || run?.state === 'running') return null
      const label = settings.dir ? `${name} · ${DIRECTION_WORDS[settings.dir]}` : name
      if (run?.state === 'done' && run.decision === 'waiting' && (run.task.kind === 'stage' || run.task.kind === 'redo')) {
        return { target, label, kind: 'waiting' }
      }
      if (settings.model?.blocks?.length) return { target, label, kind: 'plan' }
      const draft = await stage.hasDraft() ? await stage.readDraft() : null
      if (draft && sameSource(draft.origin?.inputs[0] ?? settings.source, settings.source)) return null
      const refused = await currentRejection(stage, settings, draft)
      if (refused && !(await templateMade(asset, settings.model))) return { target, label, kind: 'pose' }
      return null
    }).map((action) => action.catch(() => null)))
    return found.filter((action) => action !== null)
  }))
  return actions.flat()
}
