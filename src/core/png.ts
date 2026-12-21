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

/** W61b: two hex digits per byte, so a pixel's colour is built without a string per channel. */
const BYTE_HEX = Array.from({ length: 256 }, (_, v) => v.toString(16).padStart(2, '0'))

/** `#rrggbb` for an opaque pixel, null for a fully transparent one, `#rrggbbaa` otherwise. */
export function pixelAt(image: Rgba, x: number, y: number): string | null {
  const i = (y * image.width + x) * 4
  const d = image.data
  const a = d[i + 3]
  // Outside the buffer the old string building threw; it still does, instead of answering a colour of undefined bytes.
  if (a === undefined) throw new RangeError(`그림 밖 칸입니다: ${x},${y} (${image.width}×${image.height})`)
  if (a === 0) return null
  const hex = `#${BYTE_HEX[d[i]]}${BYTE_HEX[d[i + 1]]}${BYTE_HEX[d[i + 2]]}`
  return a === 255 ? hex : `${hex}${BYTE_HEX[a]}`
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

/** Copy one in-bounds pixel with the same palette and alpha rules as paste. */
export function pastePixel(dst: Rgba, src: Rgba, from: number, to: number, swap?: Record<string, string>, preserveAlpha = false): void {
  const alpha = src.data[from * 4 + 3]
  if (!alpha) return
  const i = from * 4
  const j = to * 4
  if (swap) {
    const base = `#${BYTE_HEX[src.data[i]]}${BYTE_HEX[src.data[i + 1]]}${BYTE_HEX[src.data[i + 2]]}`
    setPixel(dst, to % dst.width, Math.floor(to / dst.width), swap[base] ?? base)
  } else {
    dst.data[j] = src.data[i]
    dst.data[j + 1] = src.data[i + 1]
    dst.data[j + 2] = src.data[i + 2]
    dst.data[j + 3] = 255
  }
  if (preserveAlpha) dst.data[j + 3] = alpha
}

/** Draws `src` onto `dst` at (dx, dy). Pixel art has only alpha 0 and 255, so opaque pixels replace. */
export function paste(dst: Rgba, src: Rgba, dx: number, dy: number, swap?: Record<string, string>, preserveAlpha = false): void {
  for (let y = 0; y < src.height; y++) {
    const ty = y + dy
    if (ty < 0 || ty >= dst.height) continue
    for (let x = 0; x < src.width; x++) {
      const tx = x + dx
      if (tx < 0 || tx >= dst.width) continue
      const from = (y * src.width + x) * 4
      const alpha = src.data[from + 3]
      if (alpha === 0) continue
      if (swap) {
        const base = `#${BYTE_HEX[src.data[from]]}${BYTE_HEX[src.data[from + 1]]}${BYTE_HEX[src.data[from + 2]]}`
        setPixel(dst, tx, ty, swap[base] ?? base)
      } else {
        // W61b: the same as setPixel with the source's own colour, without the colour words.
        const to = (ty * dst.width + tx) * 4
        dst.data[to] = src.data[from]
        dst.data[to + 1] = src.data[from + 1]
        dst.data[to + 2] = src.data[from + 2]
        dst.data[to + 3] = 255
      }
      if (preserveAlpha) dst.data[(ty * dst.width + tx) * 4 + 3] = alpha
    }
  }
}
