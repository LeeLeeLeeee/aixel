export const TERRAIN_DETAIL_PLACES = {
  near: '속 · 경계 가까이', deep: '속 · 깊은 곳', inside: '여러 칸 그림 · 속', top: '장식 · 윗면', bottom: '장식 · 아랫면'
} as const

type Pair = [number, number]
type PiecePlacement = { place: 'inside'; depth?: 'deep' } | { place: 'top' | 'bottom'; depth?: never }
type TerrainPiece = PiecePlacement & { cells: Pair; offset: Pair; chance: number }
export type TerrainPictureRule =
  | { place: 'near' | 'deep'; weight: number }
  | TerrainPiece

type Side = 'upper' | 'lower'
type Rect = [number, number, number, number]
interface DepthPicture { rect: Rect; weight: number }
export interface TerrainDetailSide {
  baseWeights?: number[]
  depth?: Partial<Record<'near' | 'deep', DepthPicture[]>>
  pieces?: (TerrainPiece & { id: string; rect: Rect })[]
}
export type TerrainDetail = { version: 1 } & Partial<Record<Side, TerrainDetailSide>>
export type TerrainDetailDraft = Partial<Record<Side, {
  weights: number[]
  pictures: { id: string; name: string; picture: { hash: string; ext: 'png' }; rule: TerrainPictureRule }[]
}>>

export const terrainDrawLimit = (cells: number, pixels: number): number => Math.floor(cells * pixels * 115 / 100)

export function validTerrainPictureRule(value: unknown): value is TerrainPictureRule {
  if (typeof value !== 'object' || !value) return false
  const rule = value as Record<string, unknown>
  const whole = (n: unknown, min: number, max: number) => typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max
  const pair = (v: unknown, min: number, max: number) => Array.isArray(v) && v.length === 2 && v.every((n: unknown) => whole(n, min, max))
  if (rule.place === 'near' || rule.place === 'deep') return rule.depth === undefined && whole(rule.weight, 1, 10000)
  if (rule.depth !== undefined && (rule.place !== 'inside' || rule.depth !== 'deep' ||
    !Array.isArray(rule.cells) || rule.cells[0] > 3 || rule.cells[1] !== 1 ||
    !Array.isArray(rule.offset) || rule.offset[0] !== 0 || rule.offset[1] !== 0)) return false
  if (rule.place !== 'inside' && rule.place !== 'top' && rule.place !== 'bottom') return false
  return pair(rule.cells, 1, 128) && pair(rule.offset, -8192, 8192) && whole(rule.chance, 0, 100)
}
