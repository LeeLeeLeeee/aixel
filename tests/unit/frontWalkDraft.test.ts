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
  const draft = async (newWalk: boolean) => {
    let made: DraftPlacement | undefined
    const { pictures } = await draftPictures(asset, setup, { ...front, ...(newWalk && { newWalk }) }, doc, 0, { resourceRoot: resolve(__dirname, '../..'), pythonPath }, (d) => { made = d })
    expect(pictures).toHaveLength(6)
    const shapes = new Set(findRigLayer(made!.document)!.shapes.filter((s) => s.short).map((s) => s.id))
    if (newWalk) {
      // The body stays at the height it stands at in the picture, and every standing foot on the floor row (W111).
      const layer = findRigLayer(setup)!
      const [stand] = Object.values(layer.frames)
      const sunk = [...made!.placements.values()].map((parts) => parts.find((p) => p.partId === 'torso')!.y - stand.find((p) => p.partId === 'torso')!.y)
      for (const y of sunk) expect(y).toBeGreaterThanOrEqual(0)
      for (const y of sunk) expect(y).toBeLessThanOrEqual(2)
      made!.frames.forEach(({ support }, i) => expect(Math.max(...support.map((id) => made!.footTargets[i][id].y))).toBe(layer.skeleton!.groundY))
    }
    return { shapes, used: [...made!.placements.values()].flat().filter((p) => shapes.has(p.shapeId)).length }
  }
  expect(await draft(false)).toEqual({ shapes: new Set(), used: 0 })
  const made = await draft(true)
  expect(made.shapes.size).toBeGreaterThan(0)
  expect(made.used).toBeGreaterThan(0)
}, 300_000)
