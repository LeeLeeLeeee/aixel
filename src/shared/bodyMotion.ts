import restRules from '../../resources/rules/motionRest.json'
import { initialPoseBase, isArmPose, type InitialPose } from './initialPose'
import { bodyPlanFor, bodyPlanName, isBuiltInBodyPlan, sameBody, samePlan } from './bodyPlan'
import { ROOT_MOVE, clampPoseValue, controlKey, poseKeys, type ChainSpec, type MannequinFit, type MannequinPose, type MannequinTemplate } from './mannequin'
import { posedModel } from './mannequinModel'
import { cutPose, cutStarts, motionLength, type MotionDoc } from './mannequinMotion'
import { wordJosa } from './korean'
import { chainLabel, partLabel } from './partNames'
import { sunkWalk } from './motionTemplates'

export const motionGround = (motion: MotionDoc): 'floor' | 'none' => motion.ground ?? bodyPlanFor(motion).ground ?? 'floor'

export function limbEnd(template: MannequinTemplate, lower: string): string | null {
  if (template.contacts.includes(lower)) return lower
  const parts = template.parts.filter((p) => p.parent === lower)
  return (parts.find((p) => template.contacts.includes(p.id)) ?? parts[0])?.id ?? null
}

const chainOf = (body: MannequinTemplate, name: string): ChainSpec | undefined => {
  return body.chainKinds?.find((chain) => chain.name === name) ??
    (body.chains[name] && { kind: 'limb', name, parts: body.chains[name] })
}

/** W65: a chain named for the screen (오른 팔), never its id (arm_r). */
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
  // M13e 리뷰 중간 2: the character's unchanged copy of a plan is that plan's body (its own id only names it).
  const same = sameBody(motion, fit)
  const source = new Map(poseKeys(from).map((key) => [key.key, key]))
  const target = new Set(poseKeys(to).map((key) => key.key))
  const compatible = (key: string): boolean => {
    if (same) return true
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
    const aa = a.angles.find((angle) => angle.name === property)
    const bb = b.angles.find((angle) => angle.name === property)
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
  const omitted = [...new Set(used.filter((key) => !compatible(key)).map((key) => key.startsWith('@') ? source.get(key)?.label ?? key : source.get(key)?.partLabel ?? key))]
  return { same, compatible, problem, omitted, matched: matchedParts.size, total: usedParts.size }
}

const motionRest: Record<string, Record<string, MannequinPose>> = restRules

/** Keep the original fit.rest for projecting the source drawing. Only the motion reads the overrides. */
export function motionFit(fit: MannequinFit, initialPose?: InitialPose): MannequinFit {
  const base = initialPoseBase(initialPose)
  if (!base) return fit
  const rules = motionRest[bodyPlanFor(fit).geometry]
  if (rules?.[base]) return { ...fit, motionRest: rules[base] }
  if (!isArmPose(initialPose) || !rules?.t) return fit

  // On an arms-down base, only reset a lifted arm when it is nearer shoulder height than hanging down.
  const spread = Object.keys(rules.t).filter((key) => key.endsWith('.spread') && Math.abs(fit.rest[key] ?? 0) >= 45)
  if (!spread.length) return fit
  const arms = spread.map((key) => key.split('_')[1])
  return { ...fit, motionRest: Object.fromEntries(Object.entries(rules.t).filter(([key]) => arms.includes(key.split('_')[1]))) }
}

/** W107: a new walk brings the legs in from the 04 picture's stance. A keyed 옆 벌림 stays. */
const NEW_WALK_REST: MannequinPose = { 'leg_l_up.spread': 0, 'leg_r_up.spread': 0 }

/** The pose a motion starts from on this body. */
export const motionRestPose = (fit: MannequinFit): MannequinPose => ({ ...fit.rest, ...fit.motionRest, ...(fit.newWalk && NEW_WALK_REST) })

export function motionForBody(source: MotionDoc, fit: MannequinFit, match = motionMatch(source, fit)): MotionDoc {
  if (match.problem) throw new Error(match.problem)
  const motion = fit.newWalk ? sunkWalk(source) : source
  const rest = motionRestPose(fit)
  // M12d (검토 1-3): on the same plan, joints the motion never moves keep the character's rest pose (a tail a walk leaves
  // alone); a joint the motion moves reads a missing value as 0 in each key, as the motion was made.
  // M13e 리뷰 중간 2: so does a motion of theirs on a character's unchanged copy of them; the same body on another plan
  // name keeps its keys and takes the character's plan name, as a motion moved across plans does.
  // M50 (m50-design 2판 6번): the app's own 사람형 and 네발 read the same way, so a walk keeps the 모형's arm 옆 벌림
  // (a raised torch) instead of setting it back to 0. Built motions change only when built again.
  if (match.same) {
    const on = samePlan(motion, fit) ? motion : { ...motion, template: fit.template, templateVersion: fit.templateVersion }
    const moved = new Set(Object.values(motion.keys).flatMap(({ pose }) => Object.keys(pose)))
    // The app's walks keep their root as made: a rest pose standing raised (root.y) must not lift every cut (리뷰 중간 2).
    const builtIn = isBuiltInBodyPlan(motion.template)
    const still = Object.fromEntries(Object.entries(rest).filter(([name]) => !moved.has(name) && !(builtIn && name.startsWith('root.'))))
    if (!Object.keys(still).length) return on
    return { ...on, keys: Object.fromEntries(Object.entries(motion.keys).map(([id, key]) => [id, { ...key, pose: { ...still, ...key.pose } }])) }
  }
  const template = bodyPlanFor(fit)
  const keys = Object.fromEntries(Object.entries(motion.keys).map(([id, key]) => {
    const pose = { ...rest }
    for (const [name, value] of Object.entries(key.pose)) {
      if (match.compatible(name)) pose[name] = clampPoseValue(template, name, value)
    }
    return [id, { ...key, pose }]
  }))
  return { ...motion, template: fit.template, templateVersion: fit.templateVersion, keys }
}

type Wheel = Extract<ChainSpec, { kind: 'wheel' }>

export function wheelRadius(fit: MannequinFit, model = posedModel(fit)): Map<string, number> {
  return new Map(model.parts.flatMap(({ id, prims }) => {
    const cylinder = prims.find((p) => p.kind === 'cylinder')
    return cylinder ? [[id, cylinder.r] as const] : []
  }))
}

export function wheelSpin(wheel: Wheel, radii: Map<string, number>, distance: number): number {
  const radius = radii.get(wheel.part)
  return radius ? distance / radius * 180 / Math.PI : 0
}

/** Picture cells per 키 unit of root height: a rootYCells motion keeps root.y in cells (see `motionPose`). */
export function rootCellsPerUnit(fit: MannequinFit): number {
  return fit.scale * Math.cos(fit.view.elevation * Math.PI / 180)
}

/** A handle move smaller than this is the handles' rounding (they keep 0.001), not a move. */
const MOVED = 0.0005

/**
 * The key pose a handle drag saves. The handles work on the pose `motionPose` shows (`shown`), which can differ from
 * the key (`kept`): it adds the automatic wave angles and wheel spin, and turns a rootYCells key's root.y from cells
 * into 키 units (`cellsPerUnit`, null for any other motion). Only the values the drag owns (`keys`) and moved change,
 * by how far they moved on screen; everything else stays as the key keeps it, absent values absent. A moved
 * rootYCells root.y stays in the key's 0–2 cells (`stopped` when it hit an end).
 */
export function keptPose(kept: MannequinPose, shown: MannequinPose, moved: MannequinPose, keys: string[], cellsPerUnit: number | null): { pose: MannequinPose; stopped: boolean } {
  const out = { ...kept }
  let stopped = false
  for (const key of keys) {
    const by = (moved[key] ?? 0) - (shown[key] ?? 0)
    if (Math.abs(by) < MOVED) continue
    if (key === 'root.y' && cellsPerUnit !== null) {
      const cells = Math.round(((kept[key] ?? 0) + by * cellsPerUnit) * 1000) / 1000
      const [min, max] = ROOT_MOVE.y
      out[key] = Math.min(max, Math.max(min, cells))
      stopped = out[key] !== cells
    } else if (kept[key] !== shown[key]) out[key] = Math.round(((kept[key] ?? 0) + by) * 1000) / 1000
    else if (moved[key] === undefined) delete out[key]
    else out[key] = moved[key]
  }
  return { pose: out, stopped }
}

/** Add automatic values after interpolation. Rig geometry uses an unspun wheel and attaches its pattern separately. */
export function motionPose(fit: MannequinFit, motion: MotionDoc, index: number, raw = cutPose(motion, index), spin = true): MannequinPose {
  const body = bodyPlanFor(fit)
  const wheels = body.chainKinds?.filter((chain): chain is Wheel => chain.kind === 'wheel') ?? []
  if (!motion.waves?.length && !wheels.length && !motion.rootYCells) return raw
  const pose = { ...raw }
  if (motion.rootYCells && pose['root.y']) {
    const pixelsPerUnit = rootCellsPerUnit(fit)
    pose['root.y'] = pixelsPerUnit > 1e-8 ? pose['root.y'] / pixelsPerUnit : 0
  }
  if (motion.waves?.length) {
    const controlled = new Set((body.controls ?? []).filter(({ id }) => pose[controlKey(id)]).flatMap(({ at }) => Object.keys(at)))
    const waved = new Set<string>()
    const t = cutStarts(motion.cuts)[index] / motionLength(motion.cuts)
    for (const wave of motion.waves) {
      const chain = chainOf(body, wave.chain)
      if (chain?.kind !== 'segments') continue
      chain.parts.forEach((part, i) => {
        const key = `${part}.${wave.axis}`
        const u = i / chain.parts.length
        const angle = wave.amplitude * (1 + wave.grow * u) * Math.sin(2 * Math.PI * (wave.cycles * t - u))
        pose[key] = (pose[key] ?? 0) + angle
        waved.add(key)
      })
    }
    for (const key of waved) if (!controlled.has(key)) pose[key] = clampPoseValue(body, key, pose[key])
  }
  if (wheels.length) {
    const radii = spin ? wheelRadius(fit) : new Map<string, number>()
    for (const wheel of wheels) pose[`${wheel.part}.spin`] = wheelSpin(wheel, radii, motion.travel * index) % 360
  }
  return pose
}
