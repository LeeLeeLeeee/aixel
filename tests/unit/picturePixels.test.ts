import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseStyleFeatures } from '../../src/core/stages/stylePrompts'
import { picturePixelsExample, type PictureRegion } from '../../src/shared/picturePixels'
import { expect, it } from 'vitest'
import { blankImage, encodePng, pixelAt } from '../../src/core/png'
import { mergePictureEdit, parsePictureRegions, processPicture } from '../../src/core/stages/picturePixels'

it('keeps only registered recolors inside opaque face or hand cells', () => {
  const draft = blankImage(6, 1)
  for (let i = 0; i < 5; i++) draft.data[4 * i + 3] = 255
  const edit = blankImage(6, 1)
  edit.data.fill(255)
  edit.data[7] = 0
  edit.data[11] = 125
  edit.data[12] = 1
  const { image, changed, reverted } = mergePictureEdit(draft, edit, [0, 1, 2, 3, 5], ['#000000', '#ffffff'])
  expect([changed, reverted]).toEqual([1, 5])
  expect(pixelAt(image, 0, 0)).toBe('#ffffff')
  expect(image.data.slice(4)).toEqual(draft.data.slice(4))
  expect(pixelAt(draft, 0, 0)).toBe('#000000')
})

it('rejects invalid boxes and unrecognized parts', () => {
  const face = { id: 'a', part: 'face', box: { x: 0.1, y: 0, width: 0.2, height: 0.3 } }
  expect(parsePictureRegions([face, null, { ...face, part: 'coat' }, { ...face, box: { ...face.box, width: 1 } }])).toEqual([face])
})

it('keeps the original color sample distinct from the whole feature', () => {
  const size = { width: 80, height: 60 }
  const feature = { name: '소매', note: '', box: { x: 5, y: 10, width: 30, height: 15 } }
  const sample = { x: 15, y: 12, width: 2, height: 2 }
  expect(parseStyleFeatures([{ ...feature, sample }], size)[0]).toMatchObject({ ...feature, sample })
  expect(() => parseStyleFeatures([{ ...feature, sample: { ...sample, x: 79 } }], size)).toThrow('위치')
})

it('passes neighboring drafts in loop order and skips unlocated cuts', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'picture-pixels-'))
  try {
    const sheet = blankImage(192, 64)
    for (let cell = 0; cell < 3; cell++) {
      for (let y = 8; y < 56; y++) {
        for (let x = 20; x < 44; x++) sheet.data[4 * (y * 192 + cell * 64 + x) + 3] = 255
      }
    }
    const path = join(folder, 'sheet.png')
    await writeFile(path, encodePng(sheet))
    const input = {
      ...picturePixelsExample.input, columns: 3, source: { path, hash: 'sheet' },
      cuts: [3, 1, 2].map((cell) => ({ cell, cutId: String(cell), grounded: false, poseText: '' }))
    }
    const services = { folder, resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON!, picture: async () => path }
    const region: PictureRegion = { part: 'hand', id: 'a', box: { x: .4, y: .3, width: .2, height: .2 } }
    const controller = new AbortController()
    const result = await processPicture(input, services, controller.signal, {
      locate: async () => new Map([['3', [region]]]),
      edit: async (cut, image, _, images, allowed) => {
        expect(cut.cutId).toBe('3')
        expect(images).toEqual([path, join(folder, 'draft-2.png'), join(folder, 'draft-1.png')])
        expect(allowed).toContain(22 * 64 + 32)
        return image
      }
    })
    expect(result.cuts.map((c) => c.cell)).toEqual([3, 1, 2])
    expect(result.cuts[0].result).toBe(join(folder, 'result-3.png'))
    expect(result.cuts[1].result).toBe(result.cuts[1].draft)
    expect(result.cuts[1].warnings.join()).toContain('얼굴·손')
    await expect(processPicture(input, services, controller.signal, {
      locate: async () => { controller.abort(new Error('stop')); return new Map() },
      edit: async () => { throw new Error('unexpected edit') }
    })).rejects.toThrow('stop')
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
