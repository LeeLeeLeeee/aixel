import { Vector3 } from 'three'
import { cameraFor, type PosedModel } from '../../../shared/mannequinModel'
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

/** Only the rear side of an overlap gets an edge. Never draw into a transparent cell. */
export function applyDepthShade(image: Rgba, rear: Set<string>, owners: string[], coverage: Map<string, Set<number>>, ramps: Ramp[], palette: string[] = []) {
  const { width } = image
  const light = (color: string) => parseInt(color.slice(1, 3), 16) + 2 * parseInt(color.slice(3, 5), 16) + parseInt(color.slice(5, 7), 16)
  const fallback = [...palette].sort((a, b) => light(a) - light(b))
  owners.forEach((part, i) => {
    if (!rear.has(part)) return
    const x = i % width
    const y = Math.floor(i / width)
    const color = pixelAt(image, x, y)
    if (!color) return
    const ramp = ramps.find(r => r.colors.includes(color))?.colors ?? fallback
    const step = ramp.indexOf(color)
    if (step < 0) return
    const edge = rules.edgePx === 1 && [i - 1, i + 1, i - width, i + width].some(j =>
      Math.abs(j % width - x) + Math.abs(Math.floor(j / width) - y) === 1 && owners[j] && owners[j] !== part && coverage.get(part)?.has(j))
    setPixel(image, x, y, ramp[edge ? 0 : Math.max(0, step - rules.steps)])
  })
}
