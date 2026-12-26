import { sortVariantShades } from '../../shared/colorVariant'
import { colorCounts, shadeRamps } from './limbShades'
import type { Rgba } from '../png'
import type { LimbDepthPair } from './poseSheet'

interface Sample { id: string; image: Rgba; swapped?: boolean; faceSkin?: string[] }
type Counts = Map<string, number>
type ColorMap = Record<string, string>

interface Material {
  near: string[]
  far: string[]
  nearFill?: string
  farFill?: string
  matches: (color: string) => boolean
  same: boolean
}

export interface LimbMaterialReference {
  near: string
  far: string
  swapped: boolean
  colors: Set<string>
  materials: Material[]
  boot: boolean
}

function mode(counts: Counts, filter: (color: string) => boolean): string | undefined {
  return [...counts].filter(([color]) => filter(color)).sort((a, b) => b[1] - a[1])[0]?.[0]
}

export function limbMaterialReferences(samples: Sample[], pairs: LimbDepthPair[], palette: string[], authored?: string[][]): LimbMaterialReference[] {
  const ramps = shadeRamps(palette, authored)
  const outline = sortVariantShades([...ramps.keys()])[0]
  const source = new Map(samples.map(({ id, image }) => [id, colorCounts(image)]))
  const swapped = new Set(samples.filter((part) => part.swapped).map(({ id }) => id))
  const skin = new Set(samples.flatMap(({ faceSkin }) => faceSkin ?? []))
  const family = (color?: string) => color && (ramps.get(color)?.[0] ?? color)
  const bootFamilies = new Map<string, Set<string>>()
  const bootEdges = new Map<string, Set<string>>()
  for (const { near, far, chain, boot } of pairs) {
    const n = source.get(near), f = source.get(far)
    if (!boot || !n || !f) continue
    const families = new Set<string>()
    for (const colors of [n, f]) {
      const totals: Counts = new Map()
      for (const [color, count] of colors) {
        if (color === outline) continue
        const key = family(color)!
        totals.set(key, (totals.get(key) ?? 0) + count)
      }
      const fill = mode(totals, () => true)
      if (fill) families.add(fill)
    }
    bootFamilies.set(chain, families)
    bootEdges.set(chain, new Set([...n.keys()].filter((color) => f.has(color) && !families.has(family(color)!))))
  }
  return pairs.flatMap(({ near, far, chain, boot }) => {
    const n = source.get(near), f = source.get(far)
    if (!n || !f) return []
    const colors = new Set([...n.keys(), ...f.keys()])
    const isLeather = (color: string) => bootFamilies.get(chain)?.has(family(color)!) ?? false
    const isFabric = (color: string) => !boot && !skin.has(color) && !isLeather(color) && !bootEdges.get(chain)?.has(color)
    const material = (match: (color: string) => boolean, matchFamily: boolean): Material => {
      const member = (color: string) => color !== outline && match(color)
      const nearFill = mode(n, member), farFill = mode(f, member)
      const same = !!nearFill && family(nearFill) === family(farFill)
      const known = new Set([family(nearFill), family(farFill)])
      const matches = (color: string) => member(color) && (!matchFamily || known.has(family(color)))
      return { nearFill, farFill, same, matches,
        near: sortVariantShades([...n.keys()].filter(matches)), far: sortVariantShades([...f.keys()].filter(matches)) }
    }
    return [{ near, far, swapped: swapped.has(near) && swapped.has(far), colors, boot: !!boot,
      materials: boot ? [material(isLeather, false)] : [material(isFabric, true), material(isLeather, false)] }]
  })
}

export function limbMaterialMaps(reference: LimbMaterialReference, near: Counts, far: Counts, nearVisible = near, farVisible = far) {
  const light: ColorMap = {}, dark: ColorMap = {}
  const unmatched = new Set<string>()
  const fills: { near: string; far: string; step: number }[] = []
  for (const m of reference.materials) {
    const shades = sortVariantShades([...new Set([...m.near, ...m.far])])
    const index = (color: string) => shades.indexOf(color)
    const n = mode(nearVisible, m.matches), f = mode(farVisible, m.matches)
    const existingDepth = n && f && n === m.nearFill && f === m.farFill && index(n) > index(f)
      && [...near.keys()].every((color) => !m.matches(color) || m.near.includes(color))
      && [...far.keys()].every((color) => !m.matches(color) || m.far.includes(color))
    if (existingDepth) {
      fills.push({ near: n, far: f, step: index(n) - index(f) })
      continue
    }
    if (reference.swapped) {
      for (const [counts, target, fill, otherFill, change] of [[near, m.near, m.nearFill, m.farFill, light], [far, m.far, m.farFill, m.nearFill, dark]] as const) {
        for (const color of counts.keys()) {
          if (!m.matches(color) || color === fill || target.includes(color) && color !== otherFill) continue
          if (!fill) { unmatched.add(color); continue }
          change[color] = fill
        }
      }
      // Common highlight shades can belong to both references. Keep the front highlights and use the rear fill
      // wherever the rear is carrying a shade as bright as the front fill.
      if (m.nearFill && m.farFill && index(m.farFill) < index(m.nearFill)) {
        for (const color of far.keys()) if (m.matches(color) && index(color) >= index(m.nearFill)) dark[color] = m.farFill
      }
    } else if (m.same && n && f && index(n) > 0 && index(f) >= 0) {
      const shadow = shades[index(n) - 1]
      // Preserve the lower shades and outlines. Reduce the dominant fill and the brightest streak.
      for (const color of far.keys()) if (m.matches(color) && index(color) >= index(n)) dark[color] = shadow
    }
    const adjusted = (counts: Counts, change: ColorMap) => {
      const result: Counts = new Map()
      for (const [color, cells] of counts) {
        const next = change[color] ?? color
        result.set(next, (result.get(next) ?? 0) + cells)
      }
      return mode(result, m.matches)
    }
    const a = adjusted(nearVisible, light), b = adjusted(farVisible, dark)
    if (a && b && index(a) >= 0 && index(b) >= 0) fills.push({ near: a, far: b, step: index(a) - index(b) })
  }
  const unsupported = (colors: Counts, change: ColorMap) => [...colors.keys()]
    .map((color) => change[color] ?? color).filter((color) => !reference.colors.has(color))
  return { light, dark, unmatched: [...unmatched].sort(), unsupported: [...new Set([...unsupported(near, light), ...unsupported(far, dark)])].sort(),
    boot: reference.boot ? fills[0] ?? null : undefined }
}

export function limbReferenceFor(references: LimbMaterialReference[], near: string, far: string): LimbMaterialReference | undefined {
  return references.find((ref) => ref.near === near && ref.far === far || ref.near === far && ref.far === near)
}
