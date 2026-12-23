import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import type { MethodRunContext } from '../../src/core/method'
import { readBackground } from '../../src/core/methods/paint/pixelBackground'
import { blankImage, encodePng } from '../../src/core/png'
import { createKindAsset } from '../../src/core/stages/kinds'
import { tempDir, tempLibrary } from './helpers'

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
