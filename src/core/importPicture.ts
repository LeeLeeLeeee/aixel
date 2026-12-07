import { readFile } from 'node:fs/promises'
import { createAsset, type AssetKind } from './asset'
import type { Library } from './library'
import { PIXEL_EXPORT_STAGE } from './methods/pixel'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from './methods/pixel/document'
import { decodePng, encodePng, pixelAt } from './png'
import { StageStore } from './stage'

/**
 * Brings one finished picture (e.g. a character's `기준그림.png`) into the library as a new pixel asset, with a
 * 04 손질 draft. It is not confirmed: a person confirms it.
 */
export async function importPicture(
  lib: Library,
  pngPath: string,
  opts: { name: string; kind?: AssetKind; palette?: string[] }
): Promise<{ assetId: string; palette: string[] }> {
  const image = decodePng(await readFile(pngPath))
  const used = new Set<string>()
  let partial = 0
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const color = pixelAt(image, x, y)
      if (color === null) continue
      if (color.length !== 7) {
        partial++
        continue
      }
      used.add(color)
    }
  }
  if (partial > 0) throw new Error(`반투명 칸이 ${partial}개 있습니다. 픽셀 그림은 완전 투명이나 불투명만 씁니다`)
  if (used.size === 0) throw new Error('그림이 비어 있습니다')
  const palette = opts.palette ?? [...used].sort()
  const known = new Set(palette)
  const outside = [...used].filter((c) => !known.has(c))
  if (outside.length > 0) throw new Error(`팔레트 밖 색이 있습니다: ${outside.join(', ')}`)
  if (palette.length > 256) throw new Error(`색이 너무 많습니다(${palette.length}색, 256색까지)`)

  const asset = await createAsset(lib, { kind: opts.kind ?? 'character', method: 'pixel', name: opts.name })
  const ref = await asset.blobs.put(encodePng(image), 'png')
  const doc: PixelDocument = {
    schemaVersion: PIXEL_SCHEMA_VERSION,
    width: image.width,
    height: image.height,
    palette,
    frames: [{ id: 'f1', durationMs: 100 }],
    tags: [],
    layers: [{ id: 'body', name: '몸', visible: true, kind: 'pixel', cels: { f1: { image: ref, x: 0, y: 0, z: 0 } } }]
  }
  await new StageStore<PixelDocument>(asset, PIXEL_EXPORT_STAGE).createDraft(doc, 'tool:import-picture')
  return { assetId: asset.meta.assetId, palette }
}
