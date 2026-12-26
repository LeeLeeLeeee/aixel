/** W233 레이어: the 손질 picture taken apart into one layer per part, with the places other layers cover drawn too. */
export const LAYERS_STAGE = '05-layers'

/** The limbs a layer can be. A layer that is none of them (망토, 방울) says nothing. */
export const LAYER_LIMBS = {
  arm: '팔', hand: '손', leg: '다리', foot: '발',
  foreleg: '앞다리', forefoot: '앞발', hindleg: '뒷다리', hindfoot: '뒷발', wing: '날개'
} as const
export type LayerLimbPart = keyof typeof LAYER_LIMBS

/** Which limb a layer draws, and on which side of the body as the picture is seen. */
export interface LayerLimb {
  part: LayerLimbPart
  depth: 'near' | 'far'
}

export const isLayerLimbPart = (value: unknown): value is LayerLimbPart => typeof value === 'string' && Object.hasOwn(LAYER_LIMBS, value)

/** Most layers one picture is taken apart into. */
export const MOST_LAYERS = 30

/** The names the person typed, tidied. */
export function layerNames(names: readonly string[] | undefined): string[] | null {
  if (!names) return null
  const list = names.map((name) => name.trim()).filter(Boolean)
  if (!list.length) throw new Error('레이어 이름을 하나 이상 적어 주세요.')
  if (list.length > MOST_LAYERS) throw new Error(`레이어는 ${MOST_LAYERS}개까지 나눕니다.`)
  if (new Set(list).size !== list.length) throw new Error('같은 레이어 이름이 있습니다.')
  if (list.some((name) => name.length > 30)) throw new Error('레이어 이름은 30자까지 적습니다.')
  return list
}

export const nextTouchWords = (version: number): string => `확정하면 손질 ${version}판이 됩니다. 이미 그린 동작은 바뀌지 않습니다.`

/** 「이 레이어만 다시 그리기」. */
export interface LayerRedraw { layerId: string; request: string }
export const REDRAW_LIMIT = 200
/** Colours a layer drawn anew may add to the palette. */
export const REDRAW_COLORS = 5

/** What a run that was refused twice still had wrong, kept so the screen can mark it on the picture. */
export interface LayerSplitFailure {
  runId: string
  /** `y * width + x` of each cell where the joined layers differ from the 손질 picture. */
  cells: number[]
  /** The layers drawn at those cells. */
  layers: string[]
  newColors: number
  empty: string[]
  /** What stopped it before any cell could be compared (빠진 파일, 읽을 수 없는 목록). */
  reason?: string
}
