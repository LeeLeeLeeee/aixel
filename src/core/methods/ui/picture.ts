import { barCells, bubbleCells, sliced, unpackPicture, type UiCells, type UiParts } from '../../../shared/ui'
import { blankImage, paste, setPixel, type Rgba } from '../../png'

const GAP = 4

export function cellsImage({ width, height, cells }: UiCells): Rgba {
  const image = blankImage(width, height)
  cells.forEach((color, i) => setPixel(image, i % width, Math.floor(i / width), color))
  return image
}

/** The set as a list shows it: every part one under the other, as the game lays it out. */
export function uiPreview(parts: UiParts): Rgba | null {
  const wide = 64
  const pieces = [
    parts.window && sliced(unpackPicture(parts.window.picture), parts.window.slice, wide, 36),
    parts.bar && barCells(parts.bar, wide, 0.7),
    parts.button && sliced(unpackPicture(parts.button.normal), parts.button.slice, wide, parts.button.normal.height),
    parts.dialog && sliced(unpackPicture(parts.dialog.picture), parts.dialog.slice, wide, 24),
    parts.bubble && bubbleCells(parts.bubble, wide, 24),
    parts.pointer && unpackPicture(parts.pointer)
  ].filter((piece) => !!piece)
  if (!pieces.some(({ cells }) => cells.some(Boolean))) return null
  const image = blankImage(Math.max(...pieces.map(({ width }) => width)), pieces.reduce((sum, { height }) => sum + height + GAP, -GAP))
  let y = 0
  for (const piece of pieces) {
    paste(image, cellsImage(piece), 0, y)
    y += piece.height + GAP
  }
  return image
}
