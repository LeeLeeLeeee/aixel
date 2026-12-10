import { join } from 'node:path'
import { expect, it } from 'vitest'
import { BlobStore } from '../../src/core/blobs'
import { resizeLayerPicture } from '../../src/core/layerPictureSize'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import type { LayerBlob, LayeredDoc, LoopLayer } from '../../src/shared/layered/types'
import { DARK, RED, tempDir } from './helpers'

const pictureLayer = (body: LoopLayer['body']): LoopLayer => ({
  id: 'art', name: '그림', x: -3, y: 6, speed: 1, phaseMs: 35, blend: 'normal', prompt: '', body
})
const layerDoc = (body: LoopLayer['body']): LayeredDoc => ({
  version: 1, canvas: { width: 80, height: 104 }, layers: [pictureLayer(body)]
})

it('판은 왼쪽 위를 기준으로 칸을 덧대거나 자르고 레이어 위치와 원본을 보존합니다', async () => {
  const blobs = new BlobStore(join(await tempDir(), 'blobs'))
  const source = blankImage(3, 2)
  setPixel(source, 0, 1, RED)
  setPixel(source, 2, 0, DARK)
  const original: LayerBlob = { hash: (await blobs.put(encodePng(source), 'png')).hash, ext: 'png' }
  const doc = layerDoc({ kind: 'still', width: 3, height: 2, image: original })
  const changed = await resizeLayerPicture(doc, blobs, 'art', { mode: 'canvas', width: 2, height: 3 })
  const [layer] = changed.layers
  expect(layer).toMatchObject({ x: -3, y: 6, body: { width: 2, height: 3 } })
  if (layer.body.kind !== 'still' || !layer.body.image) throw new Error('정지 그림이 필요합니다.')
  const image = decodePng(await blobs.get(layer.body.image))
  expect([image.width, image.height]).toEqual([2, 3])
  expect(pixelAt(image, 0, 1)).toBe(RED)
  expect(pixelAt(image, 1, 0)).toBeNull()
  expect(pixelAt(image, 0, 2)).toBeNull()
  expect(pixelAt(decodePng(await blobs.get(original)), 2, 0)).toBe(DARK)
  await expect(resizeLayerPicture(doc, blobs, 'art', { mode: 'canvas', width: 513, height: 3 })).rejects.toThrow('512')
})

it('모든 컷을 최근접 방식으로 2배 늘이며 이후 줄여도 컷 순서와 시간이 유지됩니다', async () => {
  const blobs = new BlobStore(join(await tempDir(), 'blobs'))
  const cuts = []
  for (const [x, color, durationMs] of [[0, RED, 70], [1, DARK, 150]] as const) {
    const source = blankImage(2, 1)
    setPixel(source, x, 0, color)
    cuts.push({ image: { hash: (await blobs.put(encodePng(source), 'png')).hash, ext: 'png' as const }, durationMs })
  }
  const doc = layerDoc({ kind: 'frames', width: 2, height: 1, cuts })
  const doubled = await resizeLayerPicture(doc, blobs, 'art', { mode: 'scale', width: 4, height: 2 })
  const [layer] = doubled.layers
  expect(layer).toMatchObject({ x: -3, y: 6, phaseMs: 35, body: { width: 4, height: 2 } })
  if (layer.body.kind !== 'frames') throw new Error('프레임이 필요합니다.')
  expect(layer.body.cuts.map(({ durationMs }) => durationMs)).toEqual([70, 150])
  for (const [i, cut] of layer.body.cuts.entries()) {
    const image = decodePng(await blobs.get(cut.image))
    const row = i === 0 ? [RED, RED, null, null] : [null, null, DARK, DARK]
    for (const y of [0, 1]) expect(Array.from({ length: 4 }, (_, x) => pixelAt(image, x, y))).toEqual(row)
  }
  const restored = await resizeLayerPicture(doubled, blobs, 'art', { mode: 'scale', width: 2, height: 1 })
  expect(restored).toEqual(doc)
})

it('마스크 없이 흐르는 레이어의 판을 넓히면 새 칸이 투명하고 무늬와 속도는 유지됩니다', async () => {
  const blobs = new BlobStore(join(await tempDir(), 'blobs'))
  const pattern: LayerBlob = { hash: (await blobs.put(encodePng(blankImage(2, 2)), 'png')).hash, ext: 'png' }
  const doc = layerDoc({
    kind: 'scroll', width: 2, height: 3, pattern, patternWidth: 2, patternHeight: 2, mask: null, direction: 'down', pxPerSec: 24
  })
  const padded = await resizeLayerPicture(doc, blobs, 'art', { mode: 'canvas', width: 3, height: 4 })
  const { body } = padded.layers[0]
  expect(body).toMatchObject({ width: 3, height: 4, pattern, patternWidth: 2, patternHeight: 2, pxPerSec: 24 })
  if (body.kind !== 'scroll' || !body.mask) throw new Error('마스크가 필요합니다.')
  const mask = decodePng(await blobs.get(body.mask))
  expect(pixelAt(mask, 1, 2)).toBe('#ffffff')
  expect(pixelAt(mask, 2, 2)).toBeNull()
  expect(pixelAt(mask, 1, 3)).toBeNull()
  const scaled = await resizeLayerPicture(doc, blobs, 'art', { mode: 'scale', width: 3, height: 4 })
  expect(scaled.layers[0].body).toMatchObject({ mask: null, pattern, width: 3, height: 4 })
})
