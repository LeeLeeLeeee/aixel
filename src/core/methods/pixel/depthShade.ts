import { Vector3 } from 'three'
import { cameraFor, surfaceDepth, type PartMask, type PosedModel } from '../../../shared/mannequinModel'
import { otherSidePart, type MannequinFit } from '../../../shared/mannequin'
import { limbEnd } from '../../../shared/bodyMotion'
import { pixelAt, setPixel, type Rgba } from '../../png'
import type { Ramp } from './document'
import rules from '../../../../resources/rules/motionDepth.json'

export function limbRoles({ template }: PosedModel) {
  const legs = new Set<string>()
  const hands = new Set<string>()
  const limbs: string[][] = []
  for (const [upper, lower] of Object.values(template.chains)) {
    const end = limbEnd(template, lower)
    if (!end) continue
    const planted = template.contacts.includes(end)
    if (rules.pairs.some(([limb, tip]) => planted ? limb === 'leg' && tip === 'foot' : limb === 'arm' && tip === 'hand')) limbs.push([upper, lower, end])
    if (planted) {
      legs.add(upper)
      if (end !== lower) legs.add(lower)
    } else hands.add(end)
  }
  return { legs, hands, limbs }
}

type DraftLayer = { part: string; cells: number[] }

/** Only pass the segments of this limb that actually cover its end. Other visible
 * parts must keep their pixels, even where the end spans several different layers. */
export function orderLimbEnds(layers: DraftLayer[], { template }: PosedModel, mask: PartMask) {
  const top: number[] = []
  const indexLayers = () => layers.forEach(({ cells }, rank) => {
    for (const j of cells) top[j] = rank
  })
  indexLayers()
  for (const [upper, lower] of Object.values(template.chains)) {
    const end = limbEnd(template, lower)
    if (!end) continue
    const index = mask.parts.indexOf(end)
    if (index < 0 || !mask.cells.includes(index + 1)) continue
    const from = layers.findLastIndex(l => l.part === end)
    if (from < 0) continue
    const own = new Set<number>()
    let other = layers.length
    for (const j of layers[from].cells) {
      const rank = top[j]
      const part = layers[rank].part
      if (part === end) continue
      if (part === upper || part === lower) own.add(rank)
      else other = Math.min(other, rank)
    }
    const front = Math.max(from, ...[...own].filter(rank => rank < other))
    if (front === from) continue
    const [layer] = layers.splice(from, 1)
    layers.splice(front, 0, layer)
    indexLayers()
  }
}

/** Restore a vanished end when the model exposes it. The raised layer keeps
 * its cells behind surfaces that genuinely cover it in the projection. */
export function restoreModelExposure<T extends DraftLayer>(layers: T[], fit: MannequinFit, model: PosedModel, mask: PartMask,
  hide: (layer: T, cells: Set<number>) => void) {
  let depth: ReturnType<typeof surfaceDepth> | undefined
  for (const [, , end] of limbRoles(model).limbs) {
    const from = layers.findLastIndex(layer => layer.part === end)
    const owner = mask.parts.indexOf(end) + 1
    if (from < 0 || !owner) continue
    const cells = layers[from].cells
    if (!cells.some(j => mask.cells[j] === owner)) continue
    const above = layers.slice(from + 1)
    const covers = above.map(layer => new Set(layer.cells))
    const top = cells.map(j => covers.findLastIndex(cover => cover.has(j)))
    if (top.includes(-1)) continue
    const through = Math.max(...cells.flatMap((j, i) => mask.cells[j] === owner ? [top[i]] : []))
    const crossed = covers.slice(0, through + 1)
    depth ??= surfaceDepth(fit, model, mask.width)
    const depthAt = depth
    const hidden = new Set(cells.filter(j => {
      const at = depthAt(end, j)
      return Number.isFinite(at) && crossed.some((cover, i) =>
        cover.has(j) && depthAt(above[i].part, j) < at - 1e-9)
    }))
    const [layer] = layers.splice(from, 1)
    if (hidden.size) hide(layer, hidden)
    layers.splice(from + through + 1, 0, layer)
  }
}

/** Mean of the two segment centres and the end joint, before rounding to cells. */
export function depthShade(fit: MannequinFit, model: PosedModel): Set<string> {
  const { template } = model
  const camera = cameraFor(fit.view)
  const depth = (id: string) => new Vector3().setFromMatrixPosition(model.world.get(id)!).dot(camera.d) * fit.scale
  const mean = ([upper, lower, end]: string[]) => (depth(upper) + 2 * depth(lower) + 3 * depth(end)) / 6
  const rear = new Set<string>()
  for (const parts of limbRoles(model).limbs) {
    const pair = parts.map(id => otherSidePart(template.parts, template.parts.find(p => p.id === id)!))
    if (!pair.every((id): id is string => !!id)) continue
    if (mean(pair) - mean(parts) > rules.thresholdPx) parts.forEach(id => rear.add(id))
  }
  return rear
}

function hue(color: string) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16))
  const max = Math.max(r, g, b)
  const range = max - Math.min(r, g, b)
  if (!range || range / max < rules.neutralSaturation) return null
  const h = max === r ? (g - b) / range : max === g ? 2 + (b - r) / range : 4 + (r - g) / range
  return (h * 60 + 360) % 360
}

function darker(color: string, allowed: string[], ramps: Ramp[]) {
  const light = (c: string) => parseInt(c.slice(1, 3), 16) + 2 * parseInt(c.slice(3, 5), 16) + parseInt(c.slice(5, 7), 16)
  const source = hue(color)
  const ramp = ramps.find(r => r.colors.includes(color))?.colors
  const candidates = ramp ? ramp.slice(0, ramp.indexOf(color)).filter(c => allowed.includes(c)) : [...allowed].sort((a, b) => light(a) - light(b))
  return candidates.filter(c => {
    if (light(c) >= light(color)) return false
    const target = hue(c)
    if (source === null || target === null) return source === target
    const delta = Math.abs(source - target)
    return Math.min(delta, 360 - delta) <= rules.maxHueDegrees
  })
}

/** Only the rear side of an overlap gets an edge. Count cells without a safe darker colour. */
export function applyDepthShade(image: Rgba, rear: Set<string>, owners: string[], coverage: Map<string, Set<number>>, ramps: Ramp[],
  allowedAt: (index: number) => string[]) {
  const { width } = image
  let skipped = 0
  owners.forEach((part, i) => {
    if (!rear.has(part)) return
    const x = i % width
    const y = Math.floor(i / width)
    const color = pixelAt(image, x, y)
    if (!color) return
    const choices = darker(color, allowedAt(i), ramps)
    if (!choices.length) {
      skipped++
      return
    }
    const edge = rules.edgePx === 1 && [i - 1, i + 1, i - width, i + width].some(j =>
      Math.abs(j % width - x) + Math.abs(Math.floor(j / width) - y) === 1 && owners[j] && owners[j] !== part && coverage.get(part)?.has(j))
    setPixel(image, x, y, choices[edge ? 0 : Math.max(0, choices.length - rules.steps)])
  })
  return skipped
}
