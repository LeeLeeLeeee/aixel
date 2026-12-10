import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { openLibrary, type Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { decodePng, pixelAt } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { TOUCH } from '../../src/core/stages/character'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { bodyMotionDefaults } from '../../src/shared/bodyMotionDefaults'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import fixture from './sketch-spider-walk.json'

/** The saved 04 and fit from a sketch-based spider, whose 3D legs overlap in the side view. */
export async function sketchSpider(lib: Library) {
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
  const bytes = await readFile('tests/fixtures/sketch-spider-walk.png')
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
  const fit = fixture.fit
  await mannequin.createDraft({ ...drawing, layers: [...drawing.layers, {
    id: 'mannequin', name: '모형', visible: true, kind: 'rig-part', parts: [], shapes: [], frames: {}, mannequin: fit
  }] }, 'human')
  const modelRef = versionRef(asset, await mannequin.commitVersion('human', [touchRef]))
  return { asset, drawing, fit, motion, picture, touchRef, modelRef }
}
