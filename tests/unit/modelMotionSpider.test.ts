import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { writeJsonAtomic } from '../../src/core/fsx'
import { openLibrary } from '../../src/core/library'
import { decodePng, pixelAt } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, createCharacter, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { JOINTS, PARTS, TOUCH } from '../../src/core/stages/character'
import { planFromModel } from '../../src/core/stages/modelMotion'
import { pixelDocument } from '../../src/core/stages/pictures'
import { probeRigPlan } from '../../src/core/stages/rigMotion'
import { rigLayer } from '../../src/core/stages/rigStages'
import { versionRef } from '../../src/core/stages/state'
import { bodyMotionDefaults } from '../../src/shared/bodyMotionDefaults'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import fixture from '../fixtures/sketch-spider-walk.json'
import { tempDir, tempLibrary } from './helpers'

const pythonPath = process.env.AIXEL_TEST_PYTHON

it.skipIf(!pythonPath)('keeps the fitted spider legs below the body through the default walk', async () => {
  // The saved 04 and fit from a sketch-based character: the 3D legs overlap in the side view.
  const lib = await tempLibrary()
  const { id, version, label, parts } = fixture.body
  const versions = join(lib.root, 'mannequin', 'bodies', id, 'versions')
  await mkdir(versions, { recursive: true })
  await writeJsonAtomic(join(versions, `v${version}.json`), { document: fixture.body })
  await openLibrary(lib.root)
  const { doc: motion } = bodyMotionDefaults([{
    id, version, label, parts: parts.length, confirmed: { label, parts: parts.length },
    builtIn: false, from: null, problem: null, broken: []
  }]).find(({ id: motionId }) => motionId === `${id}-v${version}-walk`)!
  const { asset } = await createCharacter(lib.root, { name: label, request: label, gameId: null, mannequin: true, bodyPlan: { id, version } })
  const bytes = await readFile(new URL('../fixtures/sketch-spider-walk.png', import.meta.url))
  const picture = decodePng(bytes)
  const palette = new Set<string>()
  for (let y = 0; y < picture.height; y++) for (let x = 0; x < picture.width; x++) {
    const color = pixelAt(picture, x, y)
    if (color) palette.add(color)
  }
  const drawing = pixelDocument(picture.width, picture.height, [...palette].sort(), await asset.blobs.put(bytes, 'png'))
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  await touch.createDraft(drawing, 'human')
  const touchRef = versionRef(asset, await touch.commitVersion('human'))
  const mannequin = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  await mannequin.createDraft({ ...drawing, layers: [...drawing.layers, {
    id: 'mannequin', name: '모형', visible: true, kind: 'rig-part', parts: [], shapes: [], frames: {}, mannequin: fixture.fit
  }] }, 'human')
  await mannequin.commitVersion('human', [touchRef])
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
  const { plan, blocks } = await planFromModel(asset, setup, fixture.fit, motion, options)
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
