import { Vector3 } from 'three'
import { cameraFor, type PosedModel } from '../../../shared/mannequinModel'
import { otherSidePart, type MannequinFit } from '../../../shared/mannequin'
import type { projectMotion } from '../../../shared/motionPoseChecks'
import { limbEnd } from '../../../shared/bodyMotion'
import { pixelAt, setPixel, type Rgba } from '../../png'
import type { Ramp, RigPlacement } from './document'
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

type DraftLayer = { part: string; image: Rgba; x: number; y: number; place: Pick<RigPlacement, 'partId' | 'z'> }

/** The sole has already been aligned to the projected contact. Only pass the shin or thigh
 * actually hiding that cell. A nearer limb or the body can legitimately cover the foot. */
export function orderPlantedFeet(layers: DraftLayer[], frame: ReturnType<typeof projectMotion>[number], ids: string[]) {
  const { template } = frame.model
  const covers = ({ image, x, y }: DraftLayer, foot: string) => {
    const { screen } = frame.feet[foot]
    const a = Math.floor(screen.x) - x
    const b = Math.floor(screen.y) - y
    return a >= 0 && b >= 0 && a < image.width && b < image.height && image.data[(b * image.width + a) * 4 + 3] > 0
  }
  const frontAt = (id: string) => layers.findLastIndex(l => covers(l, id))
  let changed = false
  for (const [upper, lower] of Object.values(template.chains)) {
    const end = limbEnd(template, lower)
    if (!end || !frame.support.includes(end)) continue
    const from = layers.findLastIndex(l => l.part === end && covers(l, end))
    if (from < 0) continue
    const front = frontAt(end)
    if (front <= from || (layers[front].part !== upper && layers[front].part !== lower)) continue
    // Both feet can be planted in the same cut. Do not cover the other contact in the process.
    if (frame.support.some(id => id !== end && covers(layers[from], id) && frontAt(id) <= front)) continue
    const [foot] = layers.splice(from, 1)
    layers.splice(front, 0, foot)
    changed = true
  }
  // A layer rendered again from its placement must match the preview.
  if (changed) layers.forEach(({ place }, rank) => { place.z = rank - ids.indexOf(place.partId) })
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
