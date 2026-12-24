import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import type { Library } from '../../src/core/library'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { addMannequin, createCharacter } from '../../src/core/stages'
import { poseSession } from '../../src/core/stages/motionPose'
import { acceptMotion, completeMotionCli, prepareMotionCli, prepareMotionRun } from '../../src/core/stages/motionRuns'
import { pixelDocument } from '../../src/core/stages/pictures'
import { motionStageId } from '../../src/core/stages/motions'
import { latestBodyPlan } from '../../src/shared/bodyPlan'
import { drawPose } from '../../src/shared/drawPose'
import type { MannequinFit } from '../../src/shared/mannequin'
import { colorsOf, confirmTestFit, seedTouch } from './rigCharacter'

/** W201: a character seen from the side whose 걷기 is drawn: the 모형's poses painted in its own colour. */
export async function paintedWalk(lib: Library, temp: string, name: string, body: 'humanoid' | 'quadruped', pythonPath: string) {
  await writeJsonAtomic(join(lib.root, 'profiles', 't.json'), {
    schemaVersion: 1, gameId: 't', version: 1, view: 'side', camera: 'side', referenceHeight: 48, tileSize: null,
    palette: null, style: null, characters: [], items: []
  })
  const { asset } = await createCharacter(lib.root, { name, request: '옆을 보는 캐릭터', gameId: 't' })
  const target = { root: lib.root, assetId: asset.meta.assetId }
  const four = body === 'quadruped'
  const box = blankImage(96, 64)
  for (let y = four ? 28 : 8; y < 60; y++) for (let x = four ? 22 : 42; x < (four ? 74 : 54); x++) setPixel(box, x, y, '#c0602e')
  const plan = latestBodyPlan(body)!
  const view = { azimuth: 270, elevation: 0 }
  // The legs apart, so that the 모형 may be confirmed.
  const fit: MannequinFit = { ...initialFit(body, view, box), rest: drawPose(plan, view) }
  const picture = guideImage(fit, fit.rest, 96, 64, { joints: false })
  // As the app makes one now: a character whose 02 픽셀화 is confirmed has the step map.
  const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
  await pixel.createDraft(pixelDocument(96, 64, colorsOf(picture), await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [], startedFrom: null })
  await pixel.commitVersion('human')
  await seedTouch(asset, picture)
  await addMannequin(target, { id: plan.id, version: plan.version })
  await confirmTestFit(asset, fit)

  const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }
  const made = await poseSession(target, { type: 'create', name: '걷기', request: '', template: `${body}-walk` }, options)
  await poseSession(target, { type: 'draw', id: made.view!.id, hash: made.view!.hash }, options)
  const stageId = motionStageId((await openAsset(lib, target.assetId)).meta.motions['걷기'])
  const prepared = await prepareMotionRun({ target: { ...target, stageId }, task: { kind: 'stage' },
    worker: { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } }, seenDraftHash: null }, options)
  const folder = join(temp, `walk-${body}`)
  await mkdir(folder, { recursive: true })
  await prepareMotionCli(prepared, folder)
  execFileSync(process.execPath, [resolve(__dirname, 'fake-pose-cuts.mjs'), folder])
  await acceptMotion(prepared, (await completeMotionCli(prepared, folder, '', () => {}, undefined, `walk-${body}`))!, `walk-${body}`)
  return { ...target, stageId }
}
