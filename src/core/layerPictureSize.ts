import type { LayerPictureResize } from '../shared/layered/pictureRequests'
import type { LayerBlob, LayeredDoc, LoopLayerBody } from '../shared/layered/types'
import { LAYERED_LIMITS } from '../shared/layered/validate'
import type { BlobStore } from './blobs'
import { resize } from './methods/paint/runPixels'
import { blankImage, decodePng, encodePng, type Rgba } from './png'

function resizeCanvas(from: Rgba, width: number, height: number): Rgba {
  const out = blankImage(width, height)
  const rowBytes = Math.min(width, from.width) * 4
  for (let y = 0; y < Math.min(height, from.height); y++) {
    const start = y * from.width * 4
    out.data.set(from.data.subarray(start, start + rowBytes), y * width * 4)
  }
  return out
}

export async function resizeLayerPicture(doc: LayeredDoc, blobs: BlobStore, layerId: string,
  { width, height, mode }: LayerPictureResize): Promise<LayeredDoc> {
  if ((mode !== 'canvas' && mode !== 'scale') ||
    ![width, height].every((size) => Number.isInteger(size) && size >= 1 && size <= LAYERED_LIMITS.box)) {
    throw new Error(`가로와 세로는 1에서 ${LAYERED_LIMITS.box} 사이의 픽셀 수여야 합니다.`)
  }
  const layer = doc.layers.find(({ id }) => id === layerId)
  if (!layer || layer.base || layer.body.kind === 'values') throw new Error('크기를 바꿀 그림 레이어를 골라 주세요.')
  const { body } = layer
  if (width === body.width && height === body.height) return doc

  const save = async (source: Rgba): Promise<LayerBlob> => {
    const result = mode === 'canvas' ? resizeCanvas(source, width, height) : resize(source, width, height, true)
    const { hash } = await blobs.put(encodePng(result), 'png')
    return { hash, ext: 'png' }
  }
  const change = async (image: LayerBlob): Promise<LayerBlob> => save(decodePng(await blobs.get(image)))
  const size = { width, height }
  let next: LoopLayerBody
  if (body.kind === 'still') next = { ...body, ...size, image: body.image && await change(body.image) }
  else if (body.kind === 'frames') {
    const cuts = []
    for (const cut of body.cuts) cuts.push({ ...cut, image: await change(cut.image) })
    next = { ...body, ...size, cuts }
  } else {
    let mask = body.mask && await change(body.mask)
    if (!mask && mode === 'canvas' && (width > body.width || height > body.height)) {
      // A missing mask is opaque across the old box. New canvas cells are transparent.
      const old = blankImage(body.width, body.height)
      old.data.fill(255)
      mask = await save(old)
    }
    next = { ...body, ...size, mask }
  }
  return { ...doc, layers: doc.layers.map((item) => item.id === layerId ? { ...item, body: next } : item) }
}
