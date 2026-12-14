/**
 * W75 자세 확인의 이름과 검사를 몸 틀에 맞추기: what the screens say about a character's body. The 사람형 and 네발 틀
 * (and the bodies made on them, 고릴라) are arms and legs, and the shared words (partNames.ts) name their parts. A plan
 * made of parts (물고기, 탈것, 고래, 물개, 용, a user plan) names its own parts, and its checks say 부위, not 팔다리.
 */
import { assetBodyPlan, bodyPlan, bodyPlanFor, type BodyPlanRef } from './bodyPlan'
import { plantParts } from './drawPose'
import type { MannequinTemplate } from './mannequin'
import { wordJosa } from './korean'
import { chainLabel, jointLabel, partLabel, partNamesIn, type PartNames } from './partNames'
import type { StageBody } from './stages'

export type { StageBody }

/** The body a character's screens speak of, from its meta (`bodyPlan`, `partRig`); null without a plan the app reads. */
export function stageBody(meta: { partRig?: string; bodyPlan?: { id: string; version: number } }): StageBody | null {
  const plan = assetBodyTemplate(meta)
  if (!plan) return null
  const parts = Object.fromEntries(plan.parts.map(({ id, label }) => [id, label]))
  return {
    // W75real2-05: a plan made of parts names its limbs too (`flip_l` → 왼 앞 지느러미), as the 부위 굽힘 check names them.
    labels: plan.geometry === 'parts' ? motionBodyNames(plan) ?? parts : parts,
    limbs: plan.geometry !== 'parts',
    plants: plantParts(plan).length
  }
}

/** The part names to use over the shared words: the plan's own, on a body made of parts. */
export function bodyPartNames(body: StageBody | null | undefined): PartNames | undefined {
  return body && !body.limbs ? body.labels : undefined
}

/** The same names read from a 모형's plan (the 모형 checks, made from the fit itself). */
export function fitPartNames(fit: BodyPlanRef): PartNames | undefined {
  let plan: MannequinTemplate
  try {
    plan = bodyPlanFor(fit)
  } catch {
    return undefined // A plan the app cannot read leaves the shared words.
  }
  return plan.geometry === 'parts' ? Object.fromEntries(plan.parts.map(({ id, label }) => [id, label])) : undefined
}

/**
 * A 부위 검토 지적 reads 「<part id> · what」 (the id stays in the saved row: 「이 부위만 다시」 reads the part from it): the
 * part is named for the screen, by the plan's own name when it has one.
 */
export function lookCheckText(text: string, names?: PartNames): string {
  const [part, ...rest] = text.split(' · ')
  return rest.length ? [partLabel(part, names), ...rest].join(' · ') : text
}

/** 「팔다리」 in a check or hint said as 「부위」 on a body made of parts (물고기의 지느러미, 탈것의 바퀴와 문). */
export function limbWords(text: string, body: StageBody | null | undefined): string {
  return body && !body.limbs ? text.replaceAll('팔다리', '부위') : text
}

/** A joint point's name, as the 관절 편집기 says it (editorService.rigView): the plan's name of its part helps. */
export function bodyJointLabel(kind: 'pivot' | 'end' | 'tip', name: string, part: string, body: StageBody | null | undefined): string {
  return jointLabel(kind, name, body?.labels[part])
}

export function assetBodyTemplate(meta: Parameters<typeof assetBodyPlan>[0]): MannequinTemplate | null {
  const ref = assetBodyPlan(meta)
  return ref ? bodyPlan(ref.template, ref.templateVersion) : null
}

export function motionBodyNames(template: MannequinTemplate | null): PartNames | undefined {
  if (!template || template.geometry === 'humanoid-v1') return undefined
  const parts = Object.fromEntries(template.parts.map(({ id, label }) => [id, label]))
  const chains = Object.entries(template.chains).map(([id, [upper, lower]]) => {
    const top = partLabel(upper, parts), bottom = partLabel(lower, parts)
    const name = top.replace(/ 위$/, '')
    return [id, top !== name && bottom === `${name} 아래` ? name : chainLabel(id, [top, bottom])]
  })
  return { ...Object.fromEntries(chains), ...parts }
}

export function bodySlides(template: MannequinTemplate | null): boolean {
  return template !== null && plantParts(template).length === 0 && Object.values(template.contactWays ?? {}).includes('slide')
}

/** Old runs saved part ids and the spaced labels that used to be made from them. */
export function motionPartText(text: string, names: PartNames | undefined): string {
  if (!names) return text
  const aliases: Record<string, string> = Object.create(null)
  const sides: PartNames = { l: '왼', r: '오른', far: '먼', near: '가까운' }
  const oldWords: PartNames = { tail: '꼬리', body: '몸', foot: '발', up: '위', lo: '아래' }
  for (const [id, label] of Object.entries(names)) {
    const words = id.split('_')
    if (words.length < 2) continue
    aliases[id] = label
    aliases[words.join(' ')] = label
    const side = words.findIndex((word) => Object.hasOwn(sides, word))
    const prefix = side < 0 ? [] : [sides[words.splice(side, 1)[0]]]
    const legacy = [...prefix, ...words.map((word) => oldWords[word] ?? word)].join(' ')
    aliases[legacy] = label
  }
  const phrases = Object.keys(aliases).sort((a, b) => b.length - a.length)
  if (phrases.length) {
    const escaped = phrases.map((phrase) => phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    const particles: Record<string, [string, string]> = { 이: ['이', '가'], 가: ['이', '가'], 은: ['은', '는'], 는: ['은', '는'], 을: ['을', '를'], 를: ['을', '를'], 과: ['과', '와'], 와: ['과', '와'] }
    const pattern = new RegExp(`(?<![a-z0-9_])(${escaped.join('|')})(?![a-z0-9_])([이가은는을를과와](?![가-힣]))?`, 'g')
    text = text.replace(pattern, (_, phrase, particle: string | undefined) => {
      const label = aliases[phrase]
      return particle ? label + wordJosa(label, ...particles[particle]) : label
    })
  }
  return partNamesIn(text, names)
}
