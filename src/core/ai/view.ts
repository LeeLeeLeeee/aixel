import type { MethodContext } from '../method'
import { isLegacyGroundShadow, type PixelDocument } from '../methods/pixel/document'
import { blankImage, decodePng, pixelAt, type Rgba } from '../png'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export type Backdrop = 'checker' | 'light' | 'dark' | 'transparent'

/** One editable layer's frame as a canvas-sized picture (the cel placed at its offset, nothing else). */
export async function layerFrameImage(doc: PixelDocument, ctx: MethodContext, layerId: string, frameId: string): Promise<Rgba> {
  const layer = doc.layers.find((l) => l.id === layerId)
  if (!layer || isLegacyGroundShadow(layer)) throw new Error(`없는 레이어: ${layerId}`)
  if (layer.kind !== 'pixel' && layer.kind !== 'fx') throw new Error(`${layer.kind} 레이어는 칸으로 읽고 고치지 않습니다: ${layer.name}`)
  const out = blankImage(doc.width, doc.height)
  const cel = layer.cels[frameId]
  if (!cel) return out
  const src = decodePng(await ctx.blobs.get(cel.image))
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const tx = x + cel.x
      const ty = y + cel.y
      if (tx < 0 || ty < 0 || tx >= out.width || ty >= out.height) continue
      const s = (y * src.width + x) * 4
      out.data.set(src.data.subarray(s, s + 4), (ty * out.width + tx) * 4)
    }
  }
  return out
}

export function clampRect(rect: Rect | undefined, width: number, height: number): Rect {
  if (!rect) return { x: 0, y: 0, width, height }
  const x = Math.max(0, rect.x)
  const y = Math.max(0, rect.y)
  const right = Math.min(width, rect.x + rect.width)
  const bottom = Math.min(height, rect.y + rect.height)
  if (right <= x || bottom <= y) throw new Error(`영역이 캔버스(${width}×${height}) 밖입니다`)
  return { x, y, width: right - x, height: bottom - y }
}

const SYMBOLS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'

/** Palette index → grid symbol. One letter up to 62 colours, two letters past that. `.` is transparent. */
export function paletteSymbols(palette: string[]): Map<string, string> {
  const wide = palette.length > SYMBOLS.length
  return new Map(
    palette.map((c, i) => [c, wide ? `${SYMBOLS[Math.floor(i / SYMBOLS.length)]}${SYMBOLS[i % SYMBOLS.length]}` : SYMBOLS[i]])
  )
}

/**
 * The cell-colour text grid (AI promise 6). Rows start with y, the header lines give x (hundreds past 100, tens, ones).
 * Colours outside the palette show as `?` and are listed with their place.
 */
export function textGrid(image: Rgba, palette: string[], rect: Rect): string {
  const symbols = paletteSymbols(palette)
  const width = Math.max(...[...symbols.values()].map((s) => s.length), 1)
  const pad = (s: string): string => s.padEnd(width, ' ')
  const transparent = pad('.')
  const outside = new Map<string, string[]>()
  const label = String(rect.y + rect.height - 1).length
  const lead = ' '.repeat(label + 1)
  const xs = Array.from({ length: rect.width }, (_, i) => rect.x + i)
  const lines = [
    ...(rect.x + rect.width > 100 ? [lead + xs.map((x) => pad(x >= 100 ? String(Math.floor(x / 100)) : ' ')).join('')] : []),
    lead + xs.map((x) => pad(x >= 10 ? String(Math.floor(x / 10) % 10) : ' ')).join(''),
    lead + xs.map((x) => pad(String(x % 10))).join('')
  ]
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    let row = `${String(y).padStart(label, ' ')} `
    for (const x of xs) {
      const color = pixelAt(image, x, y)
      if (color === null) {
        row += transparent
        continue
      }
      const symbol = symbols.get(color)
      if (symbol) {
        row += pad(symbol)
        continue
      }
      row += pad('?')
      const places = outside.get(color) ?? []
      places.push(`(${x},${y})`)
      outside.set(color, places)
    }
    lines.push(row.trimEnd())
  }
  const legend = palette.map((c) => `${symbols.get(c)}=${c}`).join(' ')
  const extra = [...outside].map(([c, places]) => `?=${c} ${places.slice(0, 12).join(' ')}${places.length > 12 ? ` 외 ${places.length - 12}칸` : ''}`)
  return [`색 기호: ${legend} .=투명`, ...(extra.length ? [`팔레트 밖 색: ${extra.join(' / ')}`] : []), ...lines].join('\n')
}

/** Nearest-neighbour enlargement with a backdrop behind transparent cells (light/dark checks every cell). */
export function enlarge(image: Rgba, scale: number, backdrop: Backdrop = 'checker', flip = false): Rgba {
  const out = blankImage(image.width * scale, image.height * scale)
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const sx = flip ? image.width - 1 - x : x
      const s = (y * image.width + sx) * 4
      const opaque = image.data[s + 3] !== 0
      const fill = opaque ? [image.data[s], image.data[s + 1], image.data[s + 2], 255] : backdropColor(backdrop, x, y)
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) out.data.set(fill, ((y * scale + dy) * out.width + x * scale + dx) * 4)
      }
    }
  }
  return out
}

function backdropColor(backdrop: Backdrop, x: number, y: number): number[] {
  if (backdrop === 'transparent') return [0, 0, 0, 0]
  if (backdrop === 'light') return [236, 236, 232, 255]
  if (backdrop === 'dark') return [28, 28, 32, 255]
  return (x + y) % 2 === 0 ? [214, 214, 214, 255] : [184, 184, 184, 255]
}

/** A scale that makes the longer side about `target` screen pixels, at least 1 and at most 16. */
export function autoScale(width: number, height: number, target = 512): number {
  return Math.max(1, Math.min(16, Math.floor(target / Math.max(width, height))))
}

/** A reference the AI redraws large: up to 8 times (W107), and no longer than 1024 px. */
export function largeScale(width: number, height: number): number {
  return Math.min(8, autoScale(width, height, 1024))
}

/** Pictures next to each other with a gap, all the same height (before | after). */
export function sideBySide(images: Rgba[], gap: number): Rgba {
  const height = Math.max(...images.map((i) => i.height))
  const width = images.reduce((sum, i) => sum + i.width, 0) + gap * (images.length - 1)
  const out = blankImage(width, height)
  let left = 0
  for (const image of images) {
    for (let y = 0; y < image.height; y++) out.data.set(image.data.subarray(y * image.width * 4, (y + 1) * image.width * 4), (y * width + left) * 4)
    left += image.width + gap
  }
  return out
}

/** The part of `image` inside `rect` (already clamped to the image). */
export function crop(image: Rgba, rect: Rect): Rgba {
  const out = blankImage(rect.width, rect.height)
  for (let y = 0; y < rect.height; y++) {
    const start = ((rect.y + y) * image.width + rect.x) * 4
    out.data.set(image.data.subarray(start, start + rect.width * 4), y * rect.width * 4)
  }
  return out
}

/** The cells' bounding box grown by `pad` on each side, kept inside the canvas. */
export function boundsAround(cells: { x: number; y: number }[], pad: number, width: number, height: number): Rect {
  // A loop, not Math.min(...xs): a large fill can pass more cells than a call takes arguments.
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const c of cells) {
    left = Math.min(left, c.x)
    top = Math.min(top, c.y)
    right = Math.max(right, c.x)
    bottom = Math.max(bottom, c.y)
  }
  return clampRect({ x: left - pad, y: top - pad, width: right - left + 1 + pad * 2, height: bottom - top + 1 + pad * 2 }, width, height)
}
