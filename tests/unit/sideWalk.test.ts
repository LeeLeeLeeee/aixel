import { expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { findRigLayer } from '../../src/core/methods/pixel/rigChanges'
import { decodePng, encodePng } from '../../src/core/png'
import { latestReference } from '../../src/core/stages/motions'
import { sideWalk } from '../../src/core/stages/sideWalk'
import type { MannequinFit } from '../../src/shared/mannequin'
import { quarterBiped } from '../fixtures/quarterBiped'
import { requirePrereqs } from '../testPrereqs'
import { tempLibrary } from './helpers'

requirePrereqs('python')
const pythonPath = process.env.AIXEL_TEST_PYTHON

it.skipIf(!pythonPath)('옆모습은 먼 어깨와 엉덩이를 가까운 쪽에 맞추고, 그림에 거의 안 보이는 먼 다리와 손만 가까운 쪽 그림을 쓴다 (W107)', async () => {
  registerBuiltinMethods()
  const lib = await tempLibrary()
  const { assetId, fit } = await quarterBiped(lib, pythonPath!, { ne: false })
  const asset = await openAsset(lib, assetId)
  const parts = (await latestReference(asset, 'rig'))!.document
  const side: MannequinFit = { ...fit, view: { azimuth: 270, elevation: 0 }, newWalk: true, sideWalk: { elevation: 50 } }
  const rig = (doc: PixelDocument) => findRigLayer(doc)!
  const bone = (doc: PixelDocument, id: string) => rig(doc).skeleton!.bones.find((b) => b.id === id)!.pivot
  const art = (doc: PixelDocument, id: string) => rig(doc).shapes.find((s) => s.id === rig(doc).parts.find((p) => p.id === id)!.baseShape)!.image.hash
  /** The same parts with the far limbs drawn in front of (seen) or behind (hidden) everything else, over the whole body. */
  const arranged = async (seen: string[]) => {
    const doc = structuredClone(parts), layer = rig(doc), [places] = Object.values(layer.frames)
    const cover = decodePng(await asset.blobs.get(layer.shapes.find((s) => s.id === layer.parts.find((p) => p.id === 'torso')!.baseShape)!.image))
    const full = { ...cover, width: doc.width, height: doc.height, data: new Uint8Array(doc.width * doc.height * 4).fill(255) }
    const torso = places.find((p) => p.partId === 'torso')!
    layer.shapes.find((s) => s.id === torso.shapeId)!.image = await asset.blobs.put(encodePng(full), 'png')
    Object.assign(torso, { x: 0, y: 0, z: 0 })
    for (const p of places) if (/_l(_|$)/.test(p.partId)) p.z = seen.includes(p.partId) ? 100 : -100
    return doc
  }

  const hidden = await arranged([]), before = structuredClone(hidden)
  const { fit: seen, setup } = await sideWalk(asset, side, hidden)
  expect(hidden).toEqual(before)
  expect(seen.sideWalk!.borrowed!.map(({ far }) => far[0])).toEqual(['leg_l_up', 'hand_l'])
  expect(seen.ground.y).toBe(rig(parts).skeleton!.groundY + 1)
  for (const [far, near] of [['arm_l_up', 'arm_r_up'], ['leg_l_up', 'leg_r_up'], ['leg_l_lo', 'leg_r_lo'], ['foot_l', 'foot_r']]) expect(bone(setup, far)).toEqual(bone(setup, near))
  for (const [far, near] of [['leg_l_up', 'leg_r_up'], ['foot_l', 'foot_r'], ['hand_l', 'hand_r']]) expect(art(setup, far)).toBe(art(setup, near))
  expect(art(setup, 'arm_l_lo')).toBe(art(hidden, 'arm_l_lo'))

  const shown = await arranged(['hand_l'])
  const kept = await sideWalk(asset, side, shown)
  expect(kept.fit.sideWalk!.borrowed!.map(({ far }) => far[0])).toEqual(['leg_l_up'])
  expect(art(kept.setup, 'hand_l')).toBe(art(shown, 'hand_l'))

  // Parts under other names (another body) keep today's drawing and camera.
  const other = structuredClone(parts)
  rig(other).parts.find((p) => p.id === 'hand_l')!.id = 'claw'
  const same = await sideWalk(asset, side, other)
  expect(same.setup).toBe(other)
  expect(same.fit).toEqual({ ...fit, view: { azimuth: 270, elevation: 50 } })
}, 300_000)
