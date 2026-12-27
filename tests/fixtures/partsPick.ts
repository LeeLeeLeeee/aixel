import { join } from 'node:path'
import { readJson, writeJsonAtomic } from '../../src/core/fsx'
import { actLibraryDoc, addLibraryMotion, openLibraryDoc, sameLibraryMotion } from '../../src/core/mannequinLibrary'
import { StageStore } from '../../src/core/stage'
import { stageAsset } from '../../src/core/stages/character'
import { createModelMotion } from '../../src/core/stages/modelMotion'
import { poseSession } from '../../src/core/stages/motionPose'
import { motionStageId } from '../../src/core/stages/motions'
import { bodyDefaultsFor } from '../../src/shared/bodyMotionDefaults'
import type { MannequinFit } from '../../src/shared/mannequin'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import type { PoseCopy } from '../../src/shared/motionPose'
import type { PickJob } from '../../src/shared/motions'

/** A press of the old way that turned 부위 into cuts, as it was left before its first cut. The app starts none (W166). */
export async function seedPartsPick(
  target: { root: string; assetId: string },
  { name, motion, skipCutCleanup, stop }: {
    name: string; skipCutCleanup?: true; stop?: string
    motion: { kind: 'template'; doc: MotionDoc } | { kind: 'default'; id: string; fit: MannequinFit } | { kind: 'library'; id: string; version: number }
  },
  options: Parameters<typeof createModelMotion>[2]
): Promise<PickJob> {
  const { lib, meta: { name: owner } } = await stageAsset(target)
  let from: PickJob['motion']
  if (motion.kind === 'library') from = { id: motion.id, version: motion.version, template: null, values: null }
  else {
    const doc = motion.kind === 'template' ? motion.doc : bodyDefaultsFor(motion.fit).find(({ id }) => id === motion.id)!.doc
    const prefix = motion.kind === 'template' ? doc.from!.template : motion.id
    const { id, version } = await sameLibraryMotion(lib, prefix, { ...doc, name }) ?? await addLibraryMotion(lib, prefix, { ...doc, name }, true, [], owner)
    from = { id, version: version!, template: doc.from?.template ?? null, values: doc.from?.values ?? null, ...(motion.kind === 'default' && { bodyDefault: true }) }
  }
  await createModelMotion(target, { motionId: from.id, name, version: from.version, picture: 'parts' }, options)
  const asset = await stageAsset(target)
  const directions = asset.meta.directionParts ?? []
  const idOf = (dir?: string): string | undefined => asset.meta.motions[dir ? `${name}-${dir}` : name]
  const job: PickJob = {
    name, motion: from, startedAt: new Date().toISOString(), stop: null, ...(skipCutCleanup && { skipCutCleanup }),
    stages: [{ stageId: motionStageId(idOf()!), dir: null }, ...directions.flatMap((dir) => idOf(dir) ? [{ stageId: motionStageId(idOf(dir)!), dir }] : [])],
    later: directions.filter((dir) => !idOf(dir))
  }
  if (stop) job.stop = { stageId: job.stages[0].stageId, text: stop, at: job.startedAt }
  await writeJsonAtomic(join(new StageStore(asset, job.stages[0].stageId).dir, 'pick.json'), job)
  return job
}

/** Registers pose copy `id` by turning 부위, as setting its poses did before W166. The app only goes on with such motions. */
export async function registerByParts(target: { root: string; assetId: string }, id: string, options: NonNullable<Parameters<typeof poseSession>[2]>): Promise<void> {
  const { lib, dir } = await stageAsset(target)
  await actLibraryDoc(lib, 'motion', id, { type: 'confirm', hash: (await openLibraryDoc(lib, 'motion', id)).hash })
  const path = join(dir, 'motion-look.json')
  const look = await readJson(path) as { copies: PoseCopy[] }
  const copy = look.copies.find((c) => c.id === id)!
  await createModelMotion(target, { name: copy.name, motionId: id, version: 1, picture: 'parts' }, options)
  copy.version = 1
  await writeJsonAtomic(path, look)
  await poseSession(target, { type: 'confirm', id, hash: (await openLibraryDoc(lib, 'motion', id)).hash }, options)
}
