import type { AngleDef, MannequinPose, PartDef } from '../../shared/mannequin'
import type { HandleTag } from '../workspace/effects/HandleTags'

/** W232: the 벤드 handle's tag, both ways typed in place. */
export const curlTag = (def: PartDef, pose: MannequinPose, save: (key: string, value: number, angle: AngleDef) => void): HandleTag => ({
  key: 'curl', label: `${def.label} 벤드`, numbers: (def.curl ?? []).map((angle) => {
    const key = `${def.id}.${angle.name}`
    return { name: angle.label.replace(' 벤드', ''), unit: '°', value: Math.round(pose[key] ?? 0), min: angle.min, max: angle.max, save: (value) => save(key, Math.round(value), angle) }
  })
})
