import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import type { Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, addDirections, addMannequin, addPartRig, confirmStage, createCharacter, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createMotion } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { fitFacing, MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import { latestBodyPlan } from '../../src/shared/bodyPlan'
import { DIRECTIONS_STAGE, withFlips, type Direction } from '../../src/shared/rig'

const QUARTER = { azimuth: 315, elevation: 30 }

function box(): Rgba {
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  return image
}

/**
 * M11d-2: a quarter-view biped whose 04 is its model's own picture at se, with 모형, 05, 06, 07 (se, ne) and, unless
 * `ne: false`, 08 부위(ne) confirmed (`confirmNe` confirms it later). Shared by the pick e2e and unit tests.
 */
export async function quarterBiped(lib: Library, pythonPath: string, { ne = true, late = false } = {}): Promise<{ assetId: string; fit: MannequinFit; confirmNe: () => Promise<void>; addLateDirections: () => Promise<void> }> {
  await writeJsonAtomic(join(lib.root, 'profiles', 'q.json'), {
    schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
    palette: null, style: null, characters: [], items: []
  })
  const { asset } = await createCharacter(lib.root, { name: '쿼터 두발', request: '오른쪽 아래를 보는 사람', gameId: 'q', ...(late ? {} : { partRig: 'biped', mannequin: true, directionSet: 'quarter' }) })
  const assetId = asset.meta.assetId
  const target = (stageId: string) => ({ root: lib.root, assetId, stageId })
  const fit: MannequinFit = { ...initialFit('humanoid', QUARTER, box()), rest: {} }
  const dirs: Direction[] = late ? ['ne', 'sw', 'nw'] : ['ne']
  const pictures = [guideImage(fit, fit.rest, 64, 64, { joints: false }), ...dirs.map((dir) => guideImage(fitFacing(fit, 'se', dir), fit.rest, 64, 64, { joints: false }))]
  const colors = new Set<string>()
  for (const p of pictures) for (let i = 0; i < p.data.length; i += 4) if (p.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => p.data[i + c].toString(16).padStart(2, '0')).join('')}`)
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(pixelDocument(64, 64, [...colors], await asset.blobs.put(encodePng(pictures[0]), 'png')), 'human', { inputs: [], startedFrom: null })
  await touch.commitVersion('human')
  if (late) {
    const body = latestBodyPlan('humanoid')!
    await addMannequin(target(MANNEQUIN_STAGE), { id: body.id, version: body.version })
  }
  const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  await openStage(target(MANNEQUIN_STAGE))
  const draft = await model.readDraft()
  const found = mannequinLayer(draft.document)!
  await model.saveEdit({ author: 'human', reason: '04 자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
  await confirmStage(target(MANNEQUIN_STAGE), (await openStage(target(MANNEQUIN_STAGE))).draft!.documentHash)
  if (late) await addPartRig(target('04-touch'))
  const run = async (id: string): Promise<void> => {
    const prepared = await prepareStageRun({ target: target(id), worker: { type: 'app', job: 'script', name: id }, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    const dir = await mkdtemp(join(tmpdir(), `aixel-e2e-m11d2-${id}-`))
    await acceptPixelStage(prepared, await runPixelStage(prepared, dir), `r-${id}`)
    await confirmStage(target(id), (await openStage(target(id))).draft!.documentHash)
  }
  await run('05-joints')
  await run('06-parts')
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
    await confirmStage(target(DIRECTIONS_STAGE), (await openStage(target(DIRECTIONS_STAGE))).draft!.documentHash)
    if (ne) for (const dir of dirs) await run(`08-parts-${dir}`)
  }
  if (!late) await makeDirections()
  // Another motion already named 「서기」: picking that name is refused by the main process (an error arriving).
  await createMotion({ root: lib.root, assetId }, { name: '서기', description: '가만히 서 있음', frameCount: 1, loop: true })
  return { assetId, fit, confirmNe: () => run('08-parts-ne'), addLateDirections: makeDirections }
}
