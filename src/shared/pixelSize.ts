import type { PixelizationSize, PixelizationTargetSize } from './styles'

export interface CanvasSize { width: number; height: number }
export interface PixelSizeGame { name: string; tileSize: CanvasSize }
export type CharacterSizeFields = Record<keyof CanvasSize | 'characterHeight', string>

export function pixelsToCells(pixels: number, tilePixels: number): string {
  return String(Number((pixels / tilePixels).toFixed(6)))
}

export function cellsToPixels(cells: string, tilePixels: number): number | null {
  if (!/^\d*(?:\.\d*)?$/.test(cells) || !/\d/.test(cells)) return null
  const pixels = Math.round(Number(cells) * tilePixels)
  return Number.isSafeInteger(pixels) ? pixels : null
}

export function pixelSizeProblem({ width, height, characterHeight }: PixelizationSize): string | null {
  if (![width, height, characterHeight].every((n) => Number.isInteger(n) && n >= 8 && n <= 512)) {
    return '캔버스와 키는 8–512px의 정수로 적어 주세요.'
  }
  return characterHeight > height - 2 ? `키는 캔버스 세로보다 2px 이상 작아야 합니다. 최대 ${height - 2}px입니다.` : null
}

export function lengthInCells(pixels: number, tileSize: CanvasSize, item = false): string {
  const vertical = pixelsToCells(pixels, tileSize.height)
  if (!item || tileSize.width === tileSize.height) return `${vertical}칸`
  return `가로 ${pixelsToCells(pixels, tileSize.width)}칸 · 세로 ${vertical}칸`
}

export function sizeLength(target: PixelizationTargetSize): { label: string; pixels: number } | null {
  const pixels = target.kind === 'item' ? target.longSide : target.characterHeight
  return pixels === undefined ? null : { label: target.kind === 'item' ? '긴 변' : '키', pixels }
}

export function sizeWords(target: PixelizationTargetSize | null): string {
  if (!target) return '크기 읽을 수 없음'
  const length = sizeLength(target)
  return `${target.width}×${target.height}px${length ? ` · ${length.label} ${length.pixels}px` : ''}`
}
