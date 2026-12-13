import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { openLibrary } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { startPick } from '../../src/core/stages/motionPick'
import { readMotion, settingsPath } from '../../src/core/stages/motions'
import type { PickRequest } from '../../src/shared/motions'

/** Seed an existing pick that still builds its pictures by moving parts. */
export async function seedPartsPick(
  target: Parameters<typeof startPick>[0], request: PickRequest, options: Parameters<typeof startPick>[2]
): Promise<void> {
  const { job } = await startPick(target, request, options)
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  for (const { stageId } of job.stages) {
    const stage = new StageStore<PixelDocument>(asset, stageId)
    await writeJsonAtomic(settingsPath(stage), { ...await readMotion(stage), picture: 'parts' })
  }
}
