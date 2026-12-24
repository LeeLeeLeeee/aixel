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
}

export type ColorVariantAction = { kind: 'open' } | ({ kind: 'create'; name: string; snapshot: string } & ColorVariantEdits)
export type ColorVariantResult = { ok: false; error: string } | { ok: true; view: ColorVariantView } | { ok: true; assetId: string; stageId: string }

const COLOR = /^#[0-9a-f]{6}$/
export const isVariantColor = (color: string) => COLOR.test(color)
const channels = (color: string) => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16))
const brightness = (color: string) => {
  const [r, g, b] = channels(color)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export const sortVariantShades = (colors: string[]) => [...colors].sort((a, b) => brightness(a) - brightness(b))

export function colorGroups(colors: string[], separateSkin = false): string[][] {
  const groups = new Map<number, string[]>()
  for (const color of [...new Set(colors)]) {
    const [r, g, b] = channels(color).map(n => n / 255)
    const max = Math.max(r, g, b), min = Math.min(r, g, b)
    const span = max - min
    const hue = span === 0 ? 0 : max === r ? (g - b) / span : max === g ? (b - r) / span + 2 : (r - g) / span + 4
    const skin = separateSkin && r > 0.52 && g > r * 0.58 && b > r * 0.35 && r > g && g > b
    const band = skin ? 12 : span < 0.1 || span < max * 0.19 ? -1 : Math.floor((((hue + 6) % 6 + 0.25) % 6) * 2)
    const group = groups.get(band) ?? []
    group.push(color)
    groups.set(band, group)
  }
  return [...groups].sort(([a], [b]) => a - b).map(([, group]) => sortVariantShades(group))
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
