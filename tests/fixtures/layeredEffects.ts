/**
 * M38 E3 fixtures: the explosion and magic circle templates with their pictures drawn, as plain documents for the
 * bake and as confirmed layered effect assets for sending (unit and e2e tests).
 */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { encodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset, exportStageOf } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { blankRgba, type Rgba, type SampleSources } from '../../src/shared/layered/sample'
import { effectLayeredFromTemplate, EFFECT_TEMPLATE_CANVAS } from '../../src/shared/layered/templates'
import type { LayerBlob, LayeredDoc, LoopLayer } from '../../src/shared/layered/types'

export const colors = ['#1a1010', '#ff8a3d', '#ffd27a', '#ffe2a8', '#6e6a66', '#5a3cff']

export function solid(width: number, height: number, color: string): Rgba {
  const image = blankRgba(width, height)
  const rgb = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16))
  for (let i = 0; i < width * height; i++) image.data.set([...rgb, 255], i * 4)
  return image
}

/** Pictures kept by made-up hashes, for the pure bake. */
export function pictures() {
  const map = new Map<string, Rgba>()
  const sources: SampleSources = { base: null, picture: ({ hash }) => map.get(hash) ?? null, palettes: { game: colors } }
  const put = (image: Rgba): LayerBlob => {
    const hash = (map.size + 1).toString(16).padStart(64, '0')
    map.set(hash, image)
    return { hash, ext: 'png' }
  }
  return { map, sources, put }
}

/** The explosion template with its 6-cut blast drawn, and a hidden extra inner layer in the smoke. */
export function explosion(put: (image: Rgba) => LayerBlob): LayeredDoc {
  const doc = effectLayeredFromTemplate('explosion', EFFECT_TEMPLATE_CANVAS.explosion.canvas, colors)
  const layers = doc.layers.map((layer): LoopLayer => {
    const { body } = layer
    if (layer.id === 'blast' && body.kind === 'frames') {
      return { ...layer, body: { ...body, cuts: Array.from({ length: 6 }, () => ({ image: put(solid(48, 48, colors[1])), durationMs: 70 })) } }
    }
    if (layer.id === 'smoke' && body.kind === 'values') {
      return { ...layer, body: { ...body, layers: [...body.layers, { ...body.layers[0], id: 'ghost', hidden: true }] } }
    }
    return layer
  })
  return { ...doc, layers }
}

/** The magic circle template with its rune (4 × 120 ms) and band pattern drawn. */
export function magicCircle(put: (image: Rgba) => LayerBlob): LayeredDoc {
  const doc = effectLayeredFromTemplate('magic-circle', EFFECT_TEMPLATE_CANVAS['magic-circle'].canvas, colors)
  const layers = doc.layers.map((layer): LoopLayer => {
    const { body } = layer
    if (body.kind === 'frames') return { ...layer, body: { ...body, cuts: Array.from({ length: 4 }, () => ({ image: put(solid(80, 40, colors[5])), durationMs: 120 })) } }
    if (body.kind === 'scroll') return { ...layer, body: { ...body, pattern: put(solid(16, 8, colors[2])) } }
    return layer
  })
  return { ...doc, layers }
}

/**
 * A confirmed layered effect asset: an effect made the old way, its request given `layered` and its sending stage given
 * the document. Until E2's 04-layers stage lands, `exportStageOf` names the old effect stage; the document is the same.
 */
export async function layeredEffect(lib: Library, name: string, make: (put: (image: Rgba) => LayerBlob) => LayeredDoc): Promise<string> {
  const { asset } = await createKindAsset({
    root: lib.root, name, request: name, gameId: null,
    settings: { kind: 'effect', effect: { frameWidth: 64, frameHeight: 64, frameCount: 1, durationMs: 1000, loop: true } }
  })
  const requestFile = join(asset.dir, 'kind-request.json')
  const request = JSON.parse(await readFile(requestFile, 'utf8')) as Record<string, unknown>
  await writeFile(requestFile, JSON.stringify({ ...request, layered: { template: 'empty' } }))
  const { map, put } = pictures()
  const doc = make(put)
  const blobs = new Map<string, LayerBlob>()
  for (const [hash, image] of map) blobs.set(hash, await asset.blobs.put(encodePng({ ...image, data: new Uint8Array(image.data.buffer) }), 'png') as LayerBlob)
  const swap = (blob: LayerBlob): LayerBlob => ({ hash: blobs.get(blob.hash)!.hash, ext: 'png' })
  const layers = doc.layers.map((layer): LoopLayer => {
    const { body } = layer
    if (body.kind === 'frames') return { ...layer, body: { ...body, cuts: body.cuts.map((cut) => ({ ...cut, image: swap(cut.image) })) } }
    if (body.kind === 'scroll' && body.pattern) return { ...layer, body: { ...body, pattern: swap(body.pattern) } }
    return layer
  })
  const stage = new StageStore<PixelDocument>(asset, await exportStageOf(await openAsset(lib, asset.meta.assetId)))
  const first = [...blobs.values()][0]
  await stage.createDraft({ ...pixelDocument(doc.canvas.width, doc.canvas.height, colors, first), layered: { ...doc, layers } }, 'human', { inputs: [], startedFrom: null })
  await stage.commitVersion('human')
  return asset.meta.assetId
}

