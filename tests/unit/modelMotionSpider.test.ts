import { join } from 'node:path'
import { expect, it } from 'vitest'
import { acceptPixelStage, confirmStage, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { JOINTS, PARTS } from '../../src/core/stages/character'
import { planFromModel } from '../../src/core/stages/modelMotion'
import { probeRigPlan } from '../../src/core/stages/rigMotion'
import { rigLayer } from '../../src/core/stages/rigStages'
import { sketchSpider } from '../fixtures/sketchSpider'
import { tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON

it.skipIf(!pythonPath)('keeps the fitted spider legs below the body through the default walk', async () => {
  const lib = await tempLibrary()
  const { asset, fit, motion } = await sketchSpider(lib)
  const options = { resourceRoot: process.cwd(), pythonPath }
  const run = async (stageId: string) => {
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId }
    const prepared = await prepareStageRun({ target, worker: { type: 'app', job: 'script', name: stageId }, task: { kind: 'stage' }, seenDraftHash: null }, options)
    const result = await runPixelStage(prepared, await tempDir(), options)
    await acceptPixelStage(prepared, result, stageId)
    await confirmStage(target, (await openStage(target)).draft!.documentHash)
    return result.document
  }
  await run(JOINTS)
  const setup = await run(PARTS)
  const layer = rigLayer(setup)!
  const { plan, blocks } = await planFromModel(asset, setup, fit, motion, options)
  const frames = motion.cuts.map(({ id, ms }) => ({ id, durationMs: ms }))
  const document = { ...setup, frames, layers: [{ ...layer, frames: {}, poses: {} }] }
  const { rows } = await probeRigPlan({ asset, setup, document, plan, cuts: frames.map(({ id }) => id) }, join(await tempDir(), 'plan'), options)

  expect(rows).toHaveLength(4)
  const skeleton = layer.skeleton!
  const legs = Object.entries(skeleton.ik)
  expect(legs).toHaveLength(6)
  const feet = new Set(legs.map(([, { bones }]) => bones[1]))
  for (const [i, row] of rows.entries()) {
    for (const [name, { bones: [upper, lower] }] of legs) {
      expect(row.lows[upper] ?? -1, `cut ${i + 1}, ${name} thigh`).toBeGreaterThan(row.lows.body)
      expect(row.lows[lower] ?? -1, `cut ${i + 1}, ${name} foot`).toBeGreaterThanOrEqual(skeleton.groundY - 14)
    }
    expect(row.bottom, `cut ${i + 1}, ground row`).toBe(skeleton.groundY)
    expect(row.unclippedBottom).toBe(row.bottom)
    expect(row.touch.length, `cut ${i + 1}, foot contact`).toBeGreaterThan(0)
    expect(row.touch.every((part) => feet.has(part))).toBe(true)
  }
  expect(new Set(rows.map(({ touch }) => touch.join(','))).size).toBeGreaterThan(1)
  expect(blocks).toEqual([])
}, 60_000)
