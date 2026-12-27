import { opaqueBox } from '../../shared/mannequinHandles'
import type { PixelBox } from '../../shared/characterTasks'
import type { AssetMeta } from '../asset'
import { blankImage, decodePng, encodePng, paste, pixelAt, type Rgba } from '../png'

export interface GridPicture {
  bytes: Buffer
  image: Rgba
  palette: string[]
  /** Where the picture's body was and where it stands now, cell for cell. */
  fit: { source: PixelBox; result: PixelBox }
}

/** The row a picture stands on: a character's one row up, a prop's the lowest; null for one in the middle of its canvas. */
export function gridFloor({ kind }: AssetMeta, canvas: { height: number }): number | null {
  if (kind === 'prop') return canvas.height - 1
  return kind === 'character' ? canvas.height - 2 : null
}

/** Why this picture cannot go on the canvas as it is, or null when it can. */
export function gridPictureWhy(...args: Parameters<typeof gridPicture>): string | null {
  try {
    gridPicture(...args)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

type Size = { width: number; height: number }

export function tooBigWhy(picture: Size, { width, height }: Size): string | null {
  if (picture.width <= width && picture.height <= height) return null
  return `그림 ${picture.width}×${picture.height}px가 게임 크기 ${width}×${height}px보다 큽니다. 「픽셀화」로 게임 크기에 새로 그려 주세요.`
}

/**
 * Whether a picture is drawn in cells: every pixel is filled or empty and it keeps to `maxColors`. A big drawing with
 * soft edges and shading is not. Stops at the first pixel that settles it.
 */
export function drawnInCells({ data }: Rgba, maxColors: number): boolean {
  const colors = new Set<number>()
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue
    if (data[i + 3] !== 255) return false
    colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2])
    if (colors.size > maxColors) return false
  }
  return true
}

export function usedColors(image: Rgba): Set<string> {
  const used = new Set<string>()
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const c = pixelAt(image, x, y)
    if (c !== null) used.add(c.toLowerCase())
  }
  return used
}

/**
 * W166: a picture already at the game's size goes on the canvas cell for cell; nothing is ever scaled. One the size of the
 * canvas keeps its place except for the one-cell border needed for character cleanup. A smaller one stands in the
 * middle on `floor` (without a floor, in the middle).
 */
export function gridPicture(png: Uint8Array, { canvas, palette, maxColors, floor }: {
  canvas: { width: number; height: number }; palette: string[] | null; maxColors: number; floor: number | null
}): GridPicture {
  const picture = decodePng(png)
  const { width, height } = canvas
  const tooBig = tooBigWhy(picture, canvas)
  if (tooBig) throw new Error(tooBig)
  const box = opaqueBox(picture)
  if (!box) throw new Error('그림에 칠한 칸이 없습니다.')
  const used = [...usedColors(picture)].sort()
  if (used.some((color) => color.length !== 7)) throw new Error('그림에 반투명 칸이 있습니다. 칸을 모두 칠하거나 비운 PNG로 바꿔 주세요.')
  const allowed = palette?.map((color) => color.toLowerCase())
  const outside = allowed ? used.filter((color) => !allowed.includes(color)) : []
  if (outside.length) throw new Error(`팔레트에 없는 색이 ${outside.length}개 있습니다(${outside.slice(0, 4).join(', ')}). 이 색을 바꾼 PNG를 써 주세요.`)
  if (!allowed && used.length > maxColors) throw new Error(`색이 ${used.length}개입니다. ${maxColors}개까지 쓸 수 있습니다.`)
  const source = { x: box.left, y: box.top, width: box.right - box.left + 1, height: box.bottom - box.top + 1 }
  // gridFloor reserves the last row only for characters.
  const character = floor === height - 2
  if (character && (source.width > width - 2 || source.height > height - 2)) {
    throw new Error(`손질하려면 테두리 한 칸을 비워야 합니다. 「픽셀화」로 캐릭터를 ${width - 2}×${height - 2}칸 안에 맞춰 주세요.`)
  }
  const full = picture.width === width && picture.height === height
  let x = Math.floor((width - source.width) / 2)
  let y = floor === null ? Math.floor((height - source.height) / 2) : Math.max(0, floor - source.height + 1)
  if (full) {
    const inset = character ? 1 : 0
    x = Math.max(inset, Math.min(source.x, width - inset - source.width))
    y = Math.max(inset, Math.min(source.y, height - inset - source.height))
  }
  if (full && x === source.x && y === source.y) {
    return { bytes: Buffer.from(png), image: picture, palette: palette ?? used, fit: { source, result: source } }
  }
  const image = blankImage(width, height)
  paste(image, picture, x - source.x, y - source.y)
  return { bytes: encodePng(image), image, palette: palette ?? used, fit: { source, result: { ...source, x, y } } }
}
