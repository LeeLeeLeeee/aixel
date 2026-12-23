import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import type { MethodRunContext } from '../../src/core/method'
import { compositePaint } from '../../src/core/methods/paint/composite'
import { readBackground } from '../../src/core/methods/paint/pixelBackground'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { readCandidates } from '../../src/core/stages/state'
import { BACKGROUND_PAINT_STAGE, type PaintDocument } from '../../src/shared/paint'
import { createKindAsset } from '../../src/core/stages/kinds'
import { requirePrereqs } from '../testPrereqs'
import { tempDir, tempLibrary } from './helpers'

requirePrereqs('python')

/** A sky over a ridge whose height goes from `left` to `right`. */
function ridge(left: number, right: number): Buffer {
  const image = blankImage(640, 360)
  for (let y = 0; y < 360; y++) {
    for (let x = 0; x < 640; x++) image.data.set(y < left + (right - left) * x / 639 ? [24, 42, 65, 255] : [36, 57, 74, 255], (y * 640 + x) * 4)
  }
  return encodePng(image)
}

it.each([[200, 200, false], [120, 240, true]])('도트 배경의 양 끝 높이가 %i, %i이면 이음새 경고: %s', async (left, right, warned) => {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: '숲', request: '달밤의 숲', gameId: null, method: 'paint',
    settings: { kind: 'background', background: { size: { width: 640, height: 360 }, pixel: true } } })
  const directory = await tempDir()
  await mkdir(join(directory, 'out'))
  await writeFile(join(directory, 'draw.py'), '')
  await writeFile(join(directory, 'out', 'cut-1.png'), ridge(left, right))
  const warnings = await readBackground({
    blobs: asset.blobs, stage: { asset, id: '01-design' }, directory, resourceRoot: resolve('.'), inputs: [], run: {} as MethodRunContext['run'],
    pythonPath: process.env.AIXEL_TEST_PYTHON
  })
  expect(warnings.join('\n').includes('왼쪽 끝과 오른쪽 끝이 이어지지 않음')).toBe(warned)
})

it.each([320, 640, 641])('도트 배경에 너비 %i인 PNG를 줄이지 않고 가져온다', async (width) => {
  const lib = await tempLibrary()
  const input = blankImage(width, 360)
  setPixel(input, 1, 2, '#283d45')
  setPixel(input, width - 2, 359, '#9e884e')
  const png = encodePng(input)
  const { asset } = await createKindAsset({ root: lib.root, name: '숲', request: '', gameId: null, method: 'paint', startingPng: png,
    settings: { kind: 'background', background: { size: { width: 640, height: 360 }, pixel: true } } })
  const paint = new StageStore<PaintDocument>(asset, BACKGROUND_PAINT_STAGE)
  if (width > 640) {
    expect(await paint.hasDraft()).toBe(false)
    const [candidate] = await readCandidates(asset)
    expect(candidate).toMatchObject({ width, height: 360, pixel: 'design' })
    expect((await new StageStore(asset, '01-design').readDraft()).origin?.candidateId).toBe(candidate.id)
    expect(await asset.blobs.get({ hash: candidate.blob, ext: 'png' })).toEqual(png)
    return
  }
  const expected = blankImage(640, 360)
  const left = (640 - width) / 2
  setPixel(expected, left + 1, 2, '#283d45')
  setPixel(expected, left + width - 2, 359, '#9e884e')
  expect((await compositePaint((await paint.readDraft()).document, asset.blobs)).data).toEqual(expected.data)
})
