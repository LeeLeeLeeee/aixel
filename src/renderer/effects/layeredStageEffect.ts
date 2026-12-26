/**
 * M38 5-3: a layered effect of the skill set as a stage 「시각 t에 그리기」 effect. Drawing is E1's `effectFrameAt`, so
 * the set preview follows the same lifetimes as the layer editor; `cast` layers use the cast length (1000 ms here, as
 * the stage without a character).
 */
import type { StageEffect } from '../../shared/effectStage'
import type { SetEffectData } from '../../shared/effectSets'
import type { EffectPalettes } from '../../shared/effects/types'
import { effectFrameAt, effectLength, type Rgba, type SampleSources } from '../../shared/layered/sample'
import type { LayeredDoc } from '../../shared/layered/types'
import { valueEffectBounds } from './valueStageEffect'

export type LayersEffectData = Extract<SetEffectData, { kind: 'layers' }>

const CAST_MS = 1000

/** Pictures by data: URL, decoded once. Null until loaded: the layer draws nothing for those frames. */
const decoded = new Map<string, Rgba>()
const loading = new Map<string, Promise<void>>()

function loadPicture(url: string): Promise<void> {
  const started = loading.get(url)
  if (started) return started
  const image = new Image()
  image.src = url
  const loaded = image.decode().then(() => {
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const ctx = canvas.getContext('2d')
    if (!ctx || !canvas.width || !canvas.height) return
    ctx.drawImage(image, 0, 0)
    const { width, height, data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    decoded.set(url, { width, height, data })
  }).catch(() => {})
  loading.set(url, loaded)
  return loaded
}

function pictureOf(url: string): Rgba | null {
  void loadPicture(url)
  return decoded.get(url) ?? null
}

/** W231: a stage that stands still draws once, so its pictures have to be there before. */
export async function loadLayerPictures(data: SetEffectData): Promise<void> {
  if (data.kind === 'layers') await Promise.all(Object.values(data.images).map(loadPicture))
}

/** Everything the layers can paint, on the canvas plane: the canvas, every box, every value layer's firing. */
function layersBox(doc: LayeredDoc, palettes: EffectPalettes) {
  let left = 0, top = 0, right = doc.canvas.width, bottom = doc.canvas.height
  for (const layer of doc.layers) {
    const { body } = layer
    const own = body.kind === 'values'
      ? valueEffectBounds({ version: 2, id: 'values', name: '값', description: '', layers: body.layers }, palettes)
      : { left: 0, top: 0, right: body.width, bottom: body.height }
    if (!own) continue
    left = Math.min(left, layer.x + own.left)
    top = Math.min(top, layer.y + own.top)
    right = Math.max(right, layer.x + own.right)
    bottom = Math.max(bottom, layer.y + own.bottom)
  }
  return { left: Math.floor(left), top: Math.floor(top), right: Math.ceil(right), bottom: Math.ceil(bottom) }
}

export function layeredStageEffect(data: LayersEffectData, loop = false): StageEffect {
  const { doc } = data
  const box = layersBox(doc, data.palettes)
  const sources: SampleSources = {
    picture: (blob) => {
      const url = data.images[blob.hash]
      return url ? pictureOf(url) : null
    },
    base: null,
    palettes: data.palettes
  }
  return {
    kind: 'draw',
    width: Math.max(1, box.right - box.left),
    height: Math.max(1, box.bottom - box.top),
    anchor: { x: data.anchor.x - box.left, y: data.anchor.y - box.top },
    loop,
    durationMs: Math.max(1, effectLength(doc, CAST_MS)),
    draw: (ctx, tMs, pass) => {
      const { x, y, image } = effectFrameAt(doc, tMs, CAST_MS, sources, pass ? { pass } : {})
      if (!image.width || !image.height) return
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0)
      ctx.drawImage(canvas, x - box.left, y - box.top)
    }
  }
}
