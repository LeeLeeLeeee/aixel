/**
 * M37f 레이어 그림 손질: which picture of a layer the 2D editor opens, and the scratch stage id it opens it in
 * (`layerpaint-<window token>-<part>-<layerId>`). cuts = a frames layer's cuts, still = a still layer's picture, pattern and mask =
 * a scroll layer's tile and its shape.
 */
export type LayerPaintPart = 'cuts' | 'still' | 'pattern' | 'mask'

const STAGE = /^layerpaint-(?:[a-f0-9]{12}-)?(cuts|still|pattern|mask)-([a-z0-9-]{1,32})$/

/** After the layer's name, the name of the picture layer in the editor (and in its header): 「물보라 컷」. */
export const LAYER_PAINT_LABELS: Record<LayerPaintPart, string> = { cuts: '컷', still: '그림', pattern: '무늬', mask: '모양' }

/** A layer cut's shortest time (m37-layers.md, 20–60000 ms), held in the editor too. */
export const LAYER_PAINT_MIN_MS = 20
export const LAYER_PAINT_MIN_MS_WHY = `레이어 컷 시간은 ${LAYER_PAINT_MIN_MS}ms 이상입니다`
/** Masks keep their two colours: no colour is added or changed in the editor. */
export const MASK_PALETTE_WHY = '모양은 흰색(보임)과 검은색(가림) 두 색으로만 칠합니다'

/** The editor's picture layer in a layer paint draft. */
export const LAYER_PAINT_LAYER = 'paint'

/** M41: the layer id 06 움직임 opens its pattern and mask with. */
export const TILE_MOTION_PAINT = 'tile-motion'

export function layerPaintStage(part: LayerPaintPart, layerId: string, token: string): string {
  const id = `layerpaint-${token}-${part}-${layerId}`
  if (!STAGE.test(id)) throw new Error('그림 이름을 확인해 주세요.')
  return id
}

export function parseLayerPaintStage(stageId: string | null | undefined): { part: LayerPaintPart; layerId: string } | null {
  const match = stageId ? STAGE.exec(stageId) : null
  return match ? { part: match[1] as LayerPaintPart, layerId: match[2] } : null
}

export function isLayerPaintStage(stageId: string | null | undefined): boolean {
  return parseLayerPaintStage(stageId) !== null
}
