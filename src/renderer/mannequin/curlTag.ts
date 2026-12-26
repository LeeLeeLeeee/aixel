import type { AngleDef, MannequinPose, PartDef } from '../../shared/mannequin'
import type { HandleTag } from '../workspace/effects/HandleTags'

/** W232: the 말기 handle's tag, both ways typed in place. */
export const curlTag = (def: PartDef, pose: MannequinPose, save: (key: string, value: number, angle: AngleDef) => void): HandleTag => ({
  key: 'curl', label: `${def.label} 말기`, numbers: (def.curl ?? []).map((angle) => {
    const key = `${def.id}.${angle.name}`
    return { name: angle.label.replace(' 말기', ''), unit: '°', value: Math.round(pose[key] ?? 0), min: angle.min, max: angle.max, save: (value) => save(key, Math.round(value), angle) }
  })
})
