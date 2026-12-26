/** What the 「부위 배정」 check looks at (python/part_checks.py misassigned_check), on the parts as they are now. */
export interface StrayCells { from: string; to: string; cells: { x: number; y: number }[] }

/** The check's own limits (QUALITY_LIMITS). */
const CLUSTER = 8, FOREIGN = 0.2, DOMINANT = 0.5, NEAR = 2
/** python/material.py: paler than this is grey, and hues further apart than this are two materials. */
const GREY = 0.04, HUE_GAP = 20

const rgbOf = (hex: string): number[] => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16))

function hueOf(hex: string): number | null {
  const [r, g, b] = rgbOf(hex).map((v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return Math.hypot(x, y) < GREY ? null : (Math.atan2(y, x) * 180 / Math.PI + 360) % 360
}

/** The palette in groups of near hues, without its darkest colour (the outline). */
function materialsOf(palette: readonly string[]): Map<string, string> {
  const colors = [...new Set(palette.map((color) => color.toLowerCase()))]
  const light = (hex: string): number => { const [r, g, b] = rgbOf(hex); return 0.299 * r + 0.587 * g + 0.114 * b }
  const hues = colors.map((color) => ({ color, hue: hueOf(color) }))
  const out = new Map(hues.filter(({ hue }) => hue === null).map(({ color }) => [color, 'grey']))
  const sorted = hues.filter((one): one is { color: string; hue: number } => one.hue !== null).sort((a, b) => a.hue - b.hue)
  let group = 0
  const groups = sorted.map(({ hue }, i) => i && hue - sorted[i - 1].hue > HUE_GAP ? ++group : group)
  // The hue circle closes between its ends.
  const closes = sorted.length > 1 && sorted[0].hue + 360 - sorted[sorted.length - 1].hue <= HUE_GAP
  sorted.forEach(({ color }, i) => out.set(color, `hue${closes && groups[i] === group ? 0 : groups[i]}`))
  const outline = [...colors].sort((a, b) => light(a) - light(b))[0]
  if (outline) out.delete(outline)
  return out
}

/** Small patches of a part in a material that a part beside them is mostly made of, and that part. */
export function strayCells(rig: {
  parts: readonly { id: string; cells: readonly (string | null)[] }[]
  owners: readonly (string | null)[]
}, width: number, palette: readonly string[]): StrayCells[] {
  const materials = materialsOf(palette)
  const own = new Map(rig.parts.map(({ id, cells }) => [id, cells]))
  const at = rig.owners.map((id, i) => (id && materials.get(own.get(id)?.[i]?.toLowerCase() ?? '')) ?? null)
  const counts = new Map<string, Map<string, number>>()
  rig.owners.forEach((id, i) => {
    const material = at[i]
    if (!id || !material) return
    const part = counts.get(id) ?? new Map<string, number>()
    counts.set(id, part.set(material, (part.get(material) ?? 0) + 1))
  })
  const share = (id: string, material: string): number => {
    const part = counts.get(id)
    return part ? (part.get(material) ?? 0) / [...part.values()].reduce((sum, n) => sum + n, 0) : 0
  }
  const height = rig.owners.length / width
  const around = (i: number, reach: number): number[] => {
    const out: number[] = [], cx = i % width, cy = Math.floor(i / width)
    for (let y = Math.max(0, cy - reach); y <= Math.min(height - 1, cy + reach); y++)
      for (let x = Math.max(0, cx - reach); x <= Math.min(width - 1, cx + reach); x++) out.push(y * width + x)
    return out
  }
  const seen = new Set<number>()
  return rig.owners.flatMap((from, start): StrayCells[] => {
    const material = at[start]
    if (!from || !material || seen.has(start)) return []
    const group = [start]
    seen.add(start)
    for (const i of group) for (const n of around(i, 1)) {
      if (seen.has(n) || rig.owners[n] !== from || at[n] !== material) continue
      seen.add(n)
      group.push(n)
    }
    if (group.length > CLUSTER || share(from, material) > FOREIGN) return []
    const beside = new Map<string, number>()
    for (const i of new Set(group.flatMap((i) => around(i, NEAR)))) {
      const id = rig.owners[i]
      if (id && id !== from && at[i] === material && share(id, material) >= DOMINANT) beside.set(id, (beside.get(id) ?? 0) + 1)
    }
    const to = [...beside].sort((a, b) => b[1] - a[1])[0]?.[0]
    return to ? [{ from, to, cells: group.map((i) => ({ x: i % width, y: Math.floor(i / width) })) }] : []
  })
}
