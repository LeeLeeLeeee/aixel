/**
 * M37f 레이어 그림 손질: which picture of a layer the 2D editor opens, and the scratch stage id it opens it in
 * (`layerpaint-<part>-<layerId>`). cuts = a frames layer's cuts, still = a still layer's picture, pattern and mask =
 * a scroll layer's tile and its shape.
 */
export type LayerPaintPart = 'cuts' | 'still' | 'pattern' | 'mask'

const STAGE = /^layerpaint-(cuts|still|pattern|mask)-([a-z0-9-]{1,32})$/

/** After the layer's name, the name of the picture layer in the editor (and in its header): 「물보라 컷」. */
export const LAYER_PAINT_LABELS: Record<LayerPaintPart, string> = { cuts: '컷', still: '그림', pattern: '무늬', mask: '모양' }

/** The editor's picture layer in a layer paint draft. */
export const LAYER_PAINT_LAYER = 'paint'

export function layerPaintStage(part: LayerPaintPart, layerId: string): string {
  return `layerpaint-${part}-${layerId}`
}

export function parseLayerPaintStage(stageId: string | null | undefined): { part: LayerPaintPart; layerId: string } | null {
  const match = stageId ? STAGE.exec(stageId) : null
  return match ? { part: match[1] as LayerPaintPart, layerId: match[2] } : null
}

export function isLayerPaintStage(stageId: string | null | undefined): boolean {
  return parseLayerPaintStage(stageId) !== null
}
