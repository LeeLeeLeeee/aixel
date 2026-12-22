import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { registerBuiltinMethods } from '../../src/core/methods'
import { findRigLayer } from '../../src/core/methods/pixel/rigChanges'
import { draftPictures, type DraftPlacement } from '../../src/core/stages/motionDraftPicture'
import { latestReference } from '../../src/core/stages/motions'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { quarterBiped } from '../fixtures/quarterBiped'
import { requirePrereqs } from '../testPrereqs'
import { tempLibrary } from './helpers'

requirePrereqs('python')
const pythonPath = process.env.AIXEL_TEST_PYTHON

it.skipIf(!pythonPath)('새 걷기의 정면 초안만 짧아 보이는 팔다리에 짧은 모양을 붙인다 (W107)', async () => {
  registerBuiltinMethods()
  const lib = await tempLibrary()
  const { assetId, fit } = await quarterBiped(lib, pythonPath!, { ne: false })
  const asset = await openAsset(lib, assetId)
  const setup = (await latestReference(asset, 'rig'))!.document
  const template = templateById('humanoid-walk')!
  const doc = templateMotion(template, defaultValues(template), basisOf(fit), true)
  const front = { ...fit, view: { azimuth: 0, elevation: 50 } }
  const draft = async (frontWalk: boolean) => {
    let made: DraftPlacement | undefined
    const { pictures } = await draftPictures(asset, setup, { ...front, ...(frontWalk && { frontWalk }) }, doc, 0, { resourceRoot: resolve(__dirname, '../..'), pythonPath }, (d) => { made = d })
    expect(pictures).toHaveLength(6)
    const shapes = new Set(findRigLayer(made!.document)!.shapes.filter((s) => s.short).map((s) => s.id))
    return { shapes, used: [...made!.placements.values()].flat().filter((p) => shapes.has(p.shapeId)).length }
  }
  expect(await draft(false)).toEqual({ shapes: new Set(), used: 0 })
  const made = await draft(true)
  expect(made.shapes.size).toBeGreaterThan(0)
  expect(made.used).toBeGreaterThan(0)
}, 300_000)
