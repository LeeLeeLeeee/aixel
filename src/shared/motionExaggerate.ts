import rules from '../../resources/rules/motionExaggerate.json'
import { limbEnd } from './bodyMotion'
import type { MannequinPose, MannequinTemplate } from './mannequin'

export function exaggeratedPose(template: MannequinTemplate, pose: MannequinPose, support: string[], amount = rules.default): MannequinPose {
  if (!amount) return pose
  const result = { ...pose }
  for (const [upper, lower] of Object.values(template.chains)) {
    const end = limbEnd(template, lower)
    if (!end || support.includes(end)) continue
    if (!template.contacts.includes(end) && !end.startsWith('hand_')) continue
    for (const part of template.parts.filter(p => p.id === upper || p.id === lower)) {
      for (const angle of part.angles) {
        if (angle.name !== 'raise' && angle.name !== 'bend') continue
        const key = `${part.id}.${angle.name}`
        const v = pose[key]
        if (!v) continue
        const gain = amount * Math.max(0, 1 - Math.abs(v) / rules.angleLimit)
        result[key] = Math.min(angle.max, Math.max(angle.min, v * (1 + gain)))
      }
    }
  }
  return result
}
