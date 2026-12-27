import type { LibraryPalette, PaletteRef } from './palettes'

export type VariantPalette = Pick<LibraryPalette, 'name' | 'paletteId' | 'version' | 'colors'>

export function colorVariantLabel(mode: 'create' | 'continue' | 'remake' | 'unconfirmed') {
  if (mode === 'continue') return '이 색에서 시작'
  return mode === 'remake' ? '색 변형 다시 만들기' : '색 변형 만들기'
}

export interface ColorVariantEdits {
  colors: Record<string, string>
  /** File path → sheet-relative pixel offsets kept in their original colors. */
  kept: Record<string, number[]>
}

export interface ColorVariantSheet {
  path: string
  name: string
  png: string
  width: number
  height: number
  durations: number[]
  loop: boolean
}

export interface ColorVariantView {
  name: string
  snapshot: string
  palette: string[]
  colors: string[]
  sheets: ColorVariantSheet[]
  edits?: ColorVariantEdits
  remakeName?: string
  startName?: string
  canPickPalette?: boolean
  savedPalette?: VariantPalette
}

export type ColorVariantAction = { kind: 'open' } | ({ kind: 'create'; name: string; snapshot: string; palette?: PaletteRef; asNew?: boolean } & ColorVariantEdits)
export type ColorVariantResult = { ok: false; error: string } | { ok: true; view: ColorVariantView } | { ok: true; assetId: string; stageId: string }

const COLOR = /^#[0-9a-f]{6}$/
export const isVariantColor = (color: string) => COLOR.test(color)
const channels = (color: string) => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16))
export const brightness = (color: string) => {
  const [r, g, b] = channels(color)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export const sortVariantShades = (colors: string[]) => [...colors].sort((a, b) => brightness(a) - brightness(b))

function colorInfo(color: string) {
  const [r, g, b] = channels(color).map(n => n / 255)
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const span = max - min
  const hue = span === 0 ? 0 : max === r ? (g - b) / span : max === g ? (b - r) / span + 2 : (r - g) / span + 4
  return { hue: (hue + 6) % 6, saturation: max ? span / max : 0, span }
}

function colorBand(color: string): number {
  const { hue, saturation, span } = colorInfo(color)
  return span < 0.1 || saturation < 0.19 ? -1 : Math.floor(((hue + 0.25) % 6) * 2)
}

function groupByBand(bands: Map<string, number>): string[][] {
  const groups = new Map<number, string[]>()
  for (const [color, band] of bands) {
    const group = groups.get(band) ?? []
    group.push(color)
    groups.set(band, group)
  }
  return [...groups].sort(([a], [b]) => a - b).map(([, group]) => sortVariantShades(group))
}

export function colorGroups(colors: string[]): string[][] {
  return groupByBand(new Map(colors.map(color => [color, colorBand(color)])))
}

/** Muted red-browns can shade skin, leather, or cloth. Count the borders with their neighboring ramps. */
export function pictureColorGroups(colors: string[], pictures: (Pick<ImageData, 'width' | 'height' | 'data'> & { frameWidth: number })[]): string[][] {
  const warm = 12
  const bands = new Map(colors.map(color => [color, colorBand(color)]))
  const ambiguous = new Map<string, { red: number; warm: number }>()
  for (const color of colors) {
    const { hue, saturation, span } = colorInfo(color)
    if (hue >= 0.25 && hue <= 1.05 && span >= 0.09 && saturation < 0.66) bands.set(color, warm)
    if (hue > 0 && hue < 0.25 && span >= 0.09 && saturation < 0.65) ambiguous.set(color, { red: 0, warm: 0 })
  }

  function count(color: string, neighbor: string) {
    const votes = ambiguous.get(color)
    if (!votes || ambiguous.has(neighbor)) return
    const band = bands.get(neighbor)
    if (band === warm) votes.warm++
    if (band === 0) votes.red++
  }
  if (ambiguous.size) for (const { data, width, height, frameWidth } of pictures) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const at = (y * width + x) * 4
        if (!data[at + 3]) continue
        const color = rgbaColor(data, at)
        const adjacent = []
        if ((x + 1) % frameWidth !== 0) adjacent.push(at + 4)
        if (y + 1 < height) adjacent.push(at + width * 4)
        for (const next of adjacent) {
          if (!data[next + 3]) continue
          const neighbor = rgbaColor(data, next)
          if (neighbor === color) continue
          count(color, neighbor)
          count(neighbor, color)
        }
      }
    }
  }
  for (const [color, votes] of ambiguous) {
    if (votes.warm > votes.red) bands.set(color, warm)
  }
  return groupByBand(bands)
}

const BAND_NAMES = ['빨강', '주황', '노랑', '연두', '초록', '청록', '하늘', '파랑', '남색', '보라', '자주', '분홍']

export function colorGroupName(colors: string[]): string {
  const median = colors[Math.floor(colors.length / 2)]
  const { hue, saturation } = colorInfo(median)
  if (hue >= 0.19 && hue <= 1.05 && saturation < 0.66) return '갈색·살색'
  const band = colorBand(median)
  return band < 0 ? '무채색' : BAND_NAMES[band]
}

export function matchColorGroup(source: string[], destination: string[]): Record<string, string> {
  return Object.fromEntries(source.map((color, i) => [color,
    destination[Math.round(source.length === 1 ? (destination.length - 1) / 2 : i * (destination.length - 1) / (source.length - 1))]]))
}

export function rgbaColor(data: ArrayLike<number>, offset: number): string {
  return '#' + [data[offset], data[offset + 1], data[offset + 2]].map(n => n.toString(16).padStart(2, '0')).join('')
}

export function applyVariantColors(data: Uint8Array | Uint8ClampedArray, colors: Record<string, string>, kept: ReadonlySet<number>): void {
  const map = new Map(Object.entries(colors).map(([color, to]) => [parseInt(color.slice(1), 16), channels(to)]))
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3] || kept.has(i / 4)) continue
    const color = map.get((data[i] << 16) | (data[i + 1] << 8) | data[i + 2])
    if (color) data.set(color, i)
  }
}

/** Select only the connected patch, even if the same color is used elsewhere on this sheet. */
export function colorPatch(data: Uint8ClampedArray, width: number, x: number, y: number, frameWidth: number): number[] {
  const start = y * width + x
  if (!data[start * 4 + 3]) return []
  const color = rgbaColor(data, start * 4)
  const left = x - x % frameWidth, right = left + frameWidth - 1
  const found = new Set<number>([start])
  for (const pos of found) {
    const col = pos % width
    const adjacent = [pos - width, pos + width]
    if (col > left) adjacent.push(pos - 1)
    if (col < right) adjacent.push(pos + 1)
    for (const next of adjacent) {
      if (!found.has(next) && data[next * 4 + 3] && rgbaColor(data, next * 4) === color) found.add(next)
    }
  }
  return [...found]
}
