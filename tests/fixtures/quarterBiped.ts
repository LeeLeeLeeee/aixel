import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import type { Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { addDirections, addMannequin, addPartRig, createCharacter } from '../../src/core/stages'
import { createMotion } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { fitFacing, MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import { latestBodyPlan } from '../../src/shared/bodyPlan'
import { DIRECTIONS_STAGE, withFlips, type Direction } from '../../src/shared/rig'
import { colorsOf, confirmTestFit, confirmTestStage, runTestRigStage, seedTouch } from './rigCharacter'

const QUARTER = { azimuth: 315, elevation: 30 }
export type QuarterBipedOptions = { ne?: boolean; late?: boolean }

function box(): Rgba {
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  return image
}

/**
 * M11d-2: a quarter-view biped whose 04 is its model's own picture at se, with 모형, 05, 06, 07 (se, ne) and, unless
 * `ne: false`, 08 부위(ne) confirmed (`confirmNe` confirms it later). Shared by the pick e2e and unit tests.
 */
export async function quarterBiped(lib: Library, pythonPath: string, options: QuarterBipedOptions = {}) {
  const { late = false } = options
  await writeJsonAtomic(join(lib.root, 'profiles', 'q.json'), {
    schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
    palette: null, style: null, characters: [], items: []
  })
  const { asset } = await createCharacter(lib.root, { name: '쿼터 두발', request: '오른쪽 아래를 보는 사람', gameId: 'q', ...(late ? {} : { partRig: 'biped', mannequin: true, directionSet: 'quarter' }) })
  const assetId = asset.meta.assetId
  const { fit, pictures, target, run, addLateDirections, confirmNe } = quarterBipedStages(lib, pythonPath, assetId, options)
  await seedTouch(asset, pictures[0], colorsOf(...pictures))
  if (late) {
    const body = latestBodyPlan('humanoid')!
    await addMannequin(target(MANNEQUIN_STAGE), { id: body.id, version: body.version })
  }
  await confirmTestFit(asset, fit)
  if (late) await addPartRig(target('04-touch'))
  await run('05-joints')
  await run('06-parts')
  if (!late) await addLateDirections()
  // Another motion already named 「서기」: picking that name is refused by the main process (an error arriving).
  await createMotion({ root: lib.root, assetId }, { name: '서기', description: '가만히 서 있음', frameCount: 1, loop: true })
  return { assetId, fit, confirmNe, addLateDirections }
}

/** Bind continuation actions to the library the case actually opened. */
export function quarterBipedStages(lib: Library, pythonPath: string, assetId: string, { ne = true, late = false }: QuarterBipedOptions = {}) {
  const target = (stageId: string) => ({ root: lib.root, assetId, stageId })
  const fit: MannequinFit = { ...initialFit('humanoid', QUARTER, box()), rest: {} }
  const dirs: Direction[] = late ? ['ne', 'sw', 'nw'] : ['ne']
  const pictures = [guideImage(fit, fit.rest, 64, 64, { joints: false }), ...dirs.map((dir) => guideImage(fitFacing(fit, 'se', dir), fit.rest, 64, 64, { joints: false }))]
  const run = async (id: string): Promise<void> => {
    await runTestRigStage(target(id), pythonPath, id)
    await confirmTestStage(target(id))
  }
  const makeDirections = async () => {
    if (late) await addDirections(target(DIRECTIONS_STAGE), 'quarter')
    const current = await openAsset(lib, assetId)
    const parts = (await new StageStore<PixelDocument>(current, '06-parts').latestVersion())!
    const doc = pixelDocument(64, 64, parts.document.palette)
    doc.frames = dirs.map((dir) => ({ id: `dir-${dir}`, durationMs: 100 }))
    const cels = Object.fromEntries(await Promise.all(dirs.map(async (dir, i) => [`dir-${dir}`, { image: await current.blobs.put(encodePng(pictures[i + 1]), 'png'), x: 0, y: 0, z: 0 }])))
    doc.layers = [{ id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림', cels }]
    doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: Object.fromEntries(dirs.map((dir) => [dir, `dir-${dir}`])), flip: {} })
    await new StageStore<PixelDocument>(current, DIRECTIONS_STAGE).createDraft(doc, 'human', { inputs: [versionRef(current, parts)], startedFrom: null })
    await confirmTestStage(target(DIRECTIONS_STAGE))
    if (ne) for (const dir of dirs) await run(`08-parts-${dir}`)
  }
  return { fit, pictures, target, run, confirmNe: () => run('08-parts-ne'), addLateDirections: makeDirections }
}
