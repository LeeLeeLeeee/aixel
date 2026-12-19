import { blankImage, setPixel, type Rgba } from '../src/core/png'

export function spacedDots(size: number, dotColor = '#423830', background = '#896a4d'): Rgba {
  const image = blankImage(size, size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dot = x < size - 1 && y < size - 1 && x % 2 === 1 && y % 2 === 1
    setPixel(image, x, y, dot ? dotColor : background)
  }
  return image
}

/** Each highlighted 8×8 block averages to a slightly brighter color at T8. */
export function materialThatGetsDenseAt8(): Rgba {
  const image = blankImage(64, 64)
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) setPixel(image, x, y, '#484038')
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    if ((x + y) % 2 === 1) setPixel(image, x * 8 + 1 + Math.floor(y / 2), y * 8 + 1 + Math.floor(x / 2), '#ffffff')
  }
  return image
}
