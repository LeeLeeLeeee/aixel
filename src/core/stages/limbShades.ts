import { applyVariantColors, brightness, colorGroups, rgbaColor, sortVariantShades } from '../../shared/colorVariant'
import type { Rgba } from '../png'

export function shadeRamps(palette: string[], authored: string[][] = []): Map<string, string[]> {
  const colors = [...new Set(palette.map((color) => color.toLowerCase().slice(0, 7)))]
  const explicit = authored.map((ramp) => sortVariantShades(ramp.filter((color) => colors.includes(color))))
  const inferred = colors.filter((color) => !explicit.some((ramp) => ramp.includes(color)))
  // Keep muted blue-greens apart from neutral shadows and connect dark browns across adjacent hue bands.
  const mutedCool: string[] = [], brown: string[] = [], other: string[] = []
  for (const color of inferred) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16))
    if (g - r >= 10 && b - r >= 10 && Math.abs(g - b) <= 12 && Math.max(g, b) - r <= 32) mutedCool.push(color)
    else if (r > g && g > b && r - b >= 24 && (r - b) / r >= 0.55 && (g - b) / (r - b) < 0.55 && brightness(color) < 130) brown.push(color)
    else other.push(color)
  }
  const groups = [...colorGroups(other), sortVariantShades(mutedCool), sortVariantShades(brown), ...explicit]
  return new Map(groups.flatMap((ramp) => ramp.map((color) => [color, ramp])))
}

export function colorCounts(image: Rgba): Map<string, number> {
  const colors = new Map<string, number>()
  for (let i = 0; i < image.data.length; i += 4) {
    if (!image.data[i + 3]) continue
    const color = rgbaColor(image.data, i)
    colors.set(color, (colors.get(color) ?? 0) + 1)
  }
  return colors
}

export function meanShade(colors: Map<string, number>, change: Record<string, string> = {}): number {
  let value = 0, cells = 0
  for (const [color, count] of colors) {
    value += count * brightness(change[color] ?? color)
    cells += count
  }
  return cells ? value / cells : 0
}

export function shaded(image: Rgba, change: Record<string, string>): Rgba {
  const copy = { ...image, data: image.data.slice() }
  applyVariantColors(copy.data, change, new Set())
  return copy
}
