import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import type { Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { addDirections, addMannequin, createCharacter } from '../../src/core/stages'
import { directionPlacements } from '../../src/core/stages/directionParts'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { latestBodyPlan } from '../../src/shared/bodyPlan'
import { fitFacing, MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import { DIRECTIONS_STAGE, withFlips } from '../../src/shared/rig'
import { colorsOf, confirmTestFit, confirmTestStage, seedTouch } from './rigCharacter'

/**
 * W126: a top-down person with 04, 모형 and 07 (front, right, back) confirmed and no 부위 drawn. `parts`: made as the app
 * makes a moving character, whose 06 is there but not confirmed.
 */
export async function topDownPerson(lib: Library, options: { parts?: boolean } = {}) {
  await writeJsonAtomic(join(lib.root, 'profiles', 't.json'), {
    schemaVersion: 1, gameId: 't', version: 1, view: 'top', camera: 'top-down', referenceHeight: 48, tileSize: null,
    palette: null, style: null, characters: [], items: []
  })
  const { asset } = await createCharacter(lib.root, { name: '부위 없는 사람', request: '정면을 보는 사람', gameId: 't',
    ...(options.parts && { partRig: 'biped' as const, mannequin: true, directionSet: 'top-down' as const }) })
  const target = (stageId: string) => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  const box = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
  const fit: MannequinFit = { ...initialFit('humanoid', { azimuth: 0, elevation: 30 }, box), rest: {} }
  const front = guideImage(fit, fit.rest, 64, 64, { joints: false })
  const dirs = ['e', 'n'] as const
  const placements = directionPlacements(fit, 's', [...dirs], front)
  const turned = dirs.map((dir) => guideImage(placements[dir]!.fit ?? fitFacing(fit, 's', dir), fit.rest, 64, 64, { joints: false }))
  await seedTouch(asset, front, colorsOf(front, ...turned))
  if (!options.parts) {
    const body = latestBodyPlan('humanoid')!
    await addMannequin(target(MANNEQUIN_STAGE), { id: body.id, version: body.version })
  }
  await confirmTestFit(asset, fit)
  if (!options.parts) await addDirections(target(DIRECTIONS_STAGE), 'top-down')
  const current = await openAsset(lib, asset.meta.assetId)
  const touch = (await new StageStore<PixelDocument>(current, '04-touch').latestVersion())!
  const doc = pixelDocument(64, 64, touch.document.palette)
  doc.frames = dirs.map((dir) => ({ id: `dir-${dir}`, durationMs: 100 }))
  const cels = Object.fromEntries(await Promise.all(dirs.map(async (dir, i) => [`dir-${dir}`, { image: await current.blobs.put(encodePng(turned[i]), 'png'), x: 0, y: 0, z: 0 }])))
  doc.layers = [{ id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림', cels }]
  doc.directions = { ...withFlips({ set: 'top-down', base: 's', drawn: { e: 'dir-e', n: 'dir-n' }, flip: {} }), placements }
  await new StageStore<PixelDocument>(current, DIRECTIONS_STAGE).createDraft(doc, 'human', { inputs: [versionRef(current, touch)], startedFrom: null })
  await confirmTestStage(target(DIRECTIONS_STAGE))
  return { assetId: asset.meta.assetId, fit, pictures: { s: front, e: turned[0], n: turned[1] } }
}
