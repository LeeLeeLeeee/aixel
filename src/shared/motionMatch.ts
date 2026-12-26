import { bodyPlanFor, bodyPlanName, sameBody } from './bodyPlan'
import { CURL_NAMES, controlKey, partTurns, poseKeys, type ChainSpec, type MannequinFit, type MannequinTemplate } from './mannequin'
import type { MotionDoc } from './mannequinMotion'
import { wordJosa } from './korean'
import { chainLabel, partLabel } from './partNames'

export function limbEnd(template: MannequinTemplate, lower: string): string | null {
  if (template.contacts.includes(lower)) return lower
  const parts = template.parts.filter((p) => p.parent === lower)
  return (parts.find((p) => template.contacts.includes(p.id)) ?? parts[0])?.id ?? null
}

export const chainOf = (body: MannequinTemplate, name: string): ChainSpec | undefined => {
  return body.chainKinds?.find((chain) => chain.name === name) ??
    (body.chains[name] && { kind: 'limb', name, parts: body.chains[name] })
}

/** A chain label for the screen (오른 팔). */
const chainName = (body: MannequinTemplate, name: string): string => {
  const chain = chainOf(body, name)
  const ids = !chain ? [] : 'parts' in chain ? chain.parts : [chain.part]
  return chainLabel(name, ids.map((id) => body.parts.find((p) => p.id === id)?.label ?? partLabel(id)))
}

const chainWord: Record<ChainSpec['kind'], string> = {
  limb: '두 마디', segments: '여러 마디', wing: '날개', fin: '지느러미', wheel: '바퀴', rigid: '단단한 부품'
}

/** Inspect the confirmed motion against the model's pinned body version. */
export function motionMatch(motion: MotionDoc, fit: MannequinFit) {
  const from = bodyPlanFor(motion)
  const to = bodyPlanFor(fit)
  // The character's unchanged copy of a plan is that plan's body (its own id only names it).
  const same = sameBody(motion, fit)
  const source = new Map(poseKeys(from).map((key) => [key.key, key]))
  const target = new Set(poseKeys(to).map((key) => key.key))
  const isCurl = (key: string): boolean => CURL_NAMES.some((name) => key.endsWith(`.${name}`))
  const compatible = (key: string): boolean => {
    // The same body may still not curl there (W232).
    if (same) return !isCurl(key) || target.has(key)
    if (!source.has(key) || !target.has(key)) return false
    if (key.startsWith('@')) {
      const a = from.controls?.find(({ id }) => controlKey(id) === key)?.at
      const b = to.controls?.find(({ id }) => controlKey(id) === key)?.at
      return !!a && !!b && Object.keys(a).length === Object.keys(b).length &&
        Object.entries(a).every(([angle, degrees]) => b[angle] === degrees)
    }
    const [id, property] = key.split('.')
    if (id === 'root') return true
    const a = from.parts.find((p) => p.id === id)
    const b = to.parts.find((p) => p.id === id)
    if (!a || !b) return false
    const aa = partTurns(a).find((angle) => angle.name === property)
    const bb = partTurns(b).find((angle) => angle.name === property)
    return a.side === b.side && aa?.axis === bb?.axis && aa?.sign === bb?.sign
  }
  // Old built-in walks predate requires. Their travel and planted limbs still identify them.
  const plants = (name: string, body: MannequinTemplate): boolean => {
    const lower = body.chains[name]?.[1]
    const end = lower && limbEnd(body, lower)
    return !!end && (body.contactWays ? body.contactWays[end] === 'plant' : body.contacts.includes(end))
  }
  const walk = !motion.requires && motion.travel !== 0 && ['humanoid', 'quadruped'].includes(from.id)
  const required = new Set([
    ...(motion.requires ?? []), ...(walk ? Object.keys(from.chains).filter((name) => plants(name, from)) : []),
    ...(motion.hit ? [motion.hit.chain] : []), ...(motion.waves ?? []).map(({ chain }) => chain)
  ])
  let problem: string | null = null
  for (const name of required) {
    if (same) break
    const a = chainOf(from, name)
    const b = chainOf(to, name)
    if (!a || !b || a.kind !== b.kind || (plants(name, from) && !plants(name, to))) {
      const word = chainName(from, name)
      problem = `이 동작은 ${bodyPlanName(motion)} 몸 틀이고 캐릭터 모형은 ${bodyPlanName(fit)}입니다. 이 몸에는 ${plants(name, from) ? '디딤' : a ? chainWord[a.kind] : '필수'} 사슬 ${word}${wordJosa(word, '이', '가')} 없습니다`
      break
    }
    const waves = motion.waves?.filter((wave) => wave.chain === name) ?? []
    if (b?.kind === 'segments' && waves.some(({ axis }) => !b.parts.every((id) => to.parts.find((p) => p.id === id)?.angles.some((a) => a.name === axis)))) {
      problem = `이 몸의 사슬 ${chainName(to, name)}에는 물결에 필요한 휨 각도가 없습니다`
      break
    }
  }
  const used = [...new Set(Object.values(motion.keys).flatMap(({ pose }) => Object.keys(pose)))]
  const partKeys = used.filter((key) => !key.startsWith('@') && !key.startsWith('root.'))
  const usedParts = new Set(partKeys.map((key) => key.split('.')[0]))
  const matchedParts = new Set(partKeys.filter(compatible).map((key) => key.split('.')[0]))
  if (!problem && usedParts.size > 0 && matchedParts.size === 0) {
    problem = '이 캐릭터에는 이 동작과 맞는 부위가 없습니다.'
  }
  const lost = used.filter((key) => !compatible(key))
  /** W232: 「몸통 벤드」, said by itself: the part may move here and only stay straight. */
  const uncurled = [...new Set(lost.filter(isCurl).map((key) => `${source.get(key)?.partLabel ?? key.split('.')[0]} 벤드`))]
  const omitted = [...new Set([
    ...lost.filter((key) => !isCurl(key)).map((key) => key.startsWith('@') ? source.get(key)?.label ?? key : source.get(key)?.partLabel ?? key), ...uncurled
  ])]
  return { same, compatible, problem, omitted, uncurled, matched: matchedParts.size, total: usedParts.size }
}
