/**
 * W75 자세 확인의 이름과 검사를 몸 틀에 맞추기: what the screens say about a character's body. The 사람형 and 네발 틀
 * (and the bodies made on them, 고릴라) are arms and legs, and the shared words (partNames.ts) name their parts. A plan
 * made of parts (물고기, 탈것, 고래, 물개, 용, a user plan) names its own parts, and its checks say 부위, not 팔다리.
 */
import { assetBodyPlan, bodyPlan } from './bodyPlan'
import { plantParts } from './drawPose'
import { jointLabel, type PartNames } from './partNames'
import type { StageBody } from './stages'

export type { StageBody }

/** The body a character's screens speak of, from its meta (`bodyPlan`, `partRig`); null without a plan the app reads. */
export function stageBody(meta: { partRig?: string; bodyPlan?: { id: string; version: number } }): StageBody | null {
  const ref = assetBodyPlan(meta)
  const plan = ref ? bodyPlan(ref.template, ref.templateVersion) : null
  if (!plan) return null
  return {
    labels: Object.fromEntries(plan.parts.map(({ id, label }) => [id, label])),
    limbs: plan.geometry !== 'parts',
    plants: plantParts(plan).length
  }
}

/** The part names to use over the shared words: the plan's own, on a body made of parts. */
export function bodyPartNames(body: StageBody | null | undefined): PartNames | undefined {
  return body && !body.limbs ? body.labels : undefined
}

/** 「팔다리」 in a check or hint said as 「부위」 on a body made of parts (물고기의 지느러미, 탈것의 바퀴와 문). */
export function limbWords(text: string, body: StageBody | null | undefined): string {
  return body && !body.limbs ? text.replaceAll('팔다리', '부위') : text
}

/** A joint point's name, as the 관절 편집기 says it (editorService.rigView): the plan's name of its part helps. */
export function bodyJointLabel(kind: 'pivot' | 'end' | 'tip', name: string, part: string, body: StageBody | null | undefined): string {
  return jointLabel(kind, name, body?.labels[part])
}
