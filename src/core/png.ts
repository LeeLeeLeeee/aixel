import { PNG } from 'pngjs'

/** RGBA image in memory, row-major, 4 bytes per pixel. */
export interface Rgba {
  width: number
  height: number
  data: Uint8Array
}

export function blankImage(width: number, height: number): Rgba {
  return { width, height, data: new Uint8Array(width * height * 4) }
}

export function decodePng(bytes: Uint8Array): Rgba {
  const png = PNG.sync.read(Buffer.from(bytes))
  return { width: png.width, height: png.height, data: new Uint8Array(png.data) }
}

/** Same pixels always give the same bytes, so blob hashes stay stable across undo and redo. */
export function encodePng(image: Rgba): Buffer {
  const png = new PNG({ width: image.width, height: image.height })
  png.data = Buffer.from(image.data)
  return PNG.sync.write(png, { colorType: 6, inputHasAlpha: true, deflateLevel: 9, filterType: 4 })
}

/** `#rrggbb` for an opaque pixel, null for a fully transparent one, `#rrggbbaa` otherwise. */
export function pixelAt(image: Rgba, x: number, y: number): string | null {
  const i = (y * image.width + x) * 4
  const a = image.data[i + 3]
  if (a === 0) return null
  const hex = [image.data[i], image.data[i + 1], image.data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')
  return a === 255 ? `#${hex}` : `#${hex}${a.toString(16).padStart(2, '0')}`
}

export function setPixel(image: Rgba, x: number, y: number, color: string | null): void {
  const i = (y * image.width + x) * 4
  if (color === null) {
    image.data.fill(0, i, i + 4)
    return
  }
  const [r, g, b] = parseHex(color)
  image.data[i] = r
  image.data[i + 1] = g
  image.data[i + 2] = b
  image.data[i + 3] = 255
}

const HEX = /^#[0-9a-f]{6}$/

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX.test(value)
}

export function parseHex(color: string): [number, number, number] {
  if (!isHexColor(color)) throw new Error(`색이 #rrggbb 꼴이 아닙니다: ${color}`)
  return [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)) as [number, number, number]
}

/** Draws `src` onto `dst` at (dx, dy). Pixel art has only alpha 0 and 255, so opaque pixels replace. */
export function paste(dst: Rgba, src: Rgba, dx: number, dy: number, swap?: Record<string, string>, preserveAlpha = false): void {
  for (let y = 0; y < src.height; y++) {
    const ty = y + dy
    if (ty < 0 || ty >= dst.height) continue
    for (let x = 0; x < src.width; x++) {
      const tx = x + dx
      if (tx < 0 || tx >= dst.width) continue
      const color = pixelAt(src, x, y)
      if (color === null) continue
      const base = color.slice(0, 7)
      setPixel(dst, tx, ty, swap?.[base] ?? base)
      if (preserveAlpha) dst.data[(ty * dst.width + tx) * 4 + 3] = src.data[(y * src.width + x) * 4 + 3]
    }
  }
}
