/**
 * W55b 「AI 초안 받기」: a motion written in words becomes a 모형 동작 (`MotionDoc`) an AI drafts as 부위 각도. The AI
 * answers one JSON object with text only (no pictures, no tools); the app checks it here and saves it in the library,
 * where 동작 고르기 shows it like any 내 동작. Pure: the run, the tests and the screen use the same rules.
 */
import { bodyPlanFor, type BodyPlanRef } from './bodyPlan'
import { poseKeys, type MannequinFit, type MannequinPose, type PoseKeyInfo } from './mannequin'
import { FLOOR_TOLERANCE, libraryDocProblem, MS_LIMIT, WEAPON_ANGLE_LIMIT, type MotionCut, type MotionDoc, type MotionKey } from './mannequinMotion'
import { defaultValues, templateMotion, templatesFor, type TemplateBasis } from './motionTemplates'
import { HELD_ARM_WORDS, type HeldArmChoice } from './heldArm'
import { wordJosa } from './korean'
import { motionFileNameBad, type MotionDraftRecord } from './motions'

/** What a person asks for (the run task carries it). `libraryId`: the draft this asks again for, saved as its next 판. */
export interface MotionDraftAsk {
  name: string
  request: string
  cuts: number
  loop: boolean
  reason?: string
  poseId?: string
  libraryId?: string
}

/** How much a key must change between cuts for the draft to move at all, by unit. */
const MOVES: Record<PoseKeyInfo['unit'], number> = { '°': 10, '키': 0.03, '값': 0.15 }

/**
 * The library motion a new ask for `name` makes its next 판: the draft last saved under that name, whatever runs failed
 * since (W55b 리뷰 1: a failure in between split one motion into 「X」 and 「X 2」).
 */
export const draftAgainFor = (drafts: MotionDraftRecord[], name: string): string | undefined =>
  drafts.findLast((d) => d.name === name.trim())?.libraryId

/** Why the ask cannot be run, or null. */
export function motionDraftAskProblem(ask: MotionDraftAsk): string | null {
  if (!ask.name.trim() || ask.name.trim().length > 80) return '새 동작 이름을 1~80자로 적어 주세요'
  // The draft's name is the name it is built under (「이 캐릭터에 짓기」 asks the same).
  if (motionFileNameBad(ask.name)) return 'PNG 파일 이름으로 쓸 수 있는 동작 이름을 적어 주세요'
  if (!ask.request.trim() || ask.request.length > 4000) return '동작을 1~4000자로 설명해 주세요'
  if (!Number.isInteger(ask.cuts) || ask.cuts < 1 || ask.cuts > 24 || typeof ask.loop !== 'boolean') return '컷 수는 1~24 사이로 입력하고 반복 여부를 골라 주세요'
  return null
}

/**
 * The keys a draft may use: every part's angles, the root's angles and moves, and 조절값. A part's own moves (`arm_r_up.x`)
 * are left out: they pull a joint apart (관절 벌어짐).
 */
export function draftKeys(ref: BodyPlanRef): PoseKeyInfo[] {
  return poseKeys(bodyPlanFor(ref)).filter((k) => k.unit !== '키' || k.part === 'root')
}

const VIEW_WORDS = (azimuth: number): string => {
  const a = ((Math.round(azimuth) % 360) + 360) % 360
  if (a === 0) return '앞모습'
  if (a === 180) return '뒷모습'
  if (a === 90 || a === 270) return '옆모습'
  return '비스듬한 모습'
}

const keyLine = (k: PoseKeyInfo): string => `${k.key} | ${k.partLabel} ${k.label} | ${k.min}~${k.max}${k.unit === '°' ? '°' : k.unit === '키' ? ' 키' : ''}`

/** Examples on the same body: its own 대기 and 공격 templates' keys (other bodies get none, so no foreign keys). */
function examples(fit: MannequinFit, basis: TemplateBasis, weapon: boolean): string[] {
  return templatesFor(fit).filter((t) => t.id.endsWith('-idle') || t.id.endsWith('-attack') || t.id.endsWith('-bite')).map((t) => {
    const doc = templateMotion(t, defaultValues(t), basis)
    const cuts = doc.cuts.map((cut) => ({ label: cut.label, ms: cut.ms, pose: doc.keys[cut.id]?.pose ?? {}, ...(weapon && cut.weaponAngle ? { weapon: cut.weaponAngle } : {}) }))
    const hit = doc.hit ? { cut: doc.cuts.findIndex((c) => c.id === doc.hit!.cutId) + 1, chain: doc.hit.chain } : null
    return `예시 「${t.label}」: ${JSON.stringify({ cuts, hit })}`
  })
}

/**
 * The whole prompt: the body's keys and chains, how the character faces, what it holds, the ask and the answer shape.
 * W56b: a character with a weapon part (`weapon`) may turn it from the hand per cut.
 */
export function motionDraftPrompt(fit: MannequinFit, ask: MotionDraftAsk, held: HeldArmChoice | null, basis: TemplateBasis, weapon = false): string {
  const plan = bodyPlanFor(fit)
  const keys = draftKeys(fit)
  const chains = Object.keys(plan.chains)
  const item = held?.item ? `「${held.item}」${wordJosa(held.item, '을', '를')}` : '물건을'
  const arm = held && held.arm !== 'none' ? `${held.arm === 'both' ? '두 팔' : HELD_ARM_WORDS[held.arm]}에 ${item} 들었습니다. 무기나 물건을 쓰는 동작이면 그 팔로 씁니다.` : null
  return [
    '마네킹(몸 틀) 동작 초안을 씁니다. 그림을 그리거나 파일을 읽지 않고, 아래 표의 부위 각도만으로 컷마다 자세를 정해 JSON 객체 하나로 답합니다.',
    `몸 틀: ${plan.label}. 캐릭터는 ${VIEW_WORDS(fit.view.azimuth)}으로 보입니다(높이 ${fit.view.elevation}°). 그 방향에서 잘 보이는 각도를 고르세요. 앞모습이면 앞으로 드는 팔은 짧아 보이니 옆으로 벌리기와 몸통 비틀기를 섞습니다.`,
    ...(arm ? [`이 캐릭터는 ${arm}`] : []),
    `쓸 수 있는 키 (키 | 뜻 | 범위). 적지 않은 키는 0(서 있는 기본 자세)입니다. 각도는 부모 부위 기준입니다.\n${keys.map(keyLine).join('\n')}`,
    `root.y는 몸을 바닥에서 띄우는 높이(키 단위)이고 ${FLOOR_TOLERANCE}보다 크면 공중 컷이 됩니다. 디딘 발이 미끄러지지 않게 root.x와 root.z는 꼭 필요할 때만 씁니다.`,
    `타격 사슬로 쓸 수 있는 이름: ${chains.join(', ') || '없음'}. 공격이면 맞히는 컷과 사슬을 hit에 적고, 공격이 아니면 hit는 null입니다.`,
    ...(weapon ? [`이 캐릭터의 무기는 따로 도는 부위입니다. 컷마다 weapon에 쥔 손 기준 무기 각도(°, 화면에서 반시계 방향이 +, ${WEAPON_ANGLE_LIMIT.min}~${WEAPON_ANGLE_LIMIT.max})를 적을 수 있습니다. 적지 않으면 0이고 무기는 손을 따라갑니다. 휘두르는 동작이면 들어 올릴 때 뒤로 젖히고 벨 때 앞으로 꺾습니다.`] : []),
    ...examples(fit, basis, weapon),
    `요청한 동작: 「${ask.name.trim()}」 ${ask.request.trim()}`,
    `컷 수: 정확히 ${ask.cuts}컷. ${ask.loop ? '반복 재생합니다(마지막 컷이 첫 컷으로 이어짐).' : '한 번 재생합니다.'}`,
    ...(ask.reason?.trim() ? [`다시 요청한 까닭: ${ask.reason.trim()}`] : []),
    `규칙: 컷 사이에서 적어도 한 키가 ${MOVES['°']}° 이상 바뀌어야 움직임이 보입니다. ms는 ${MS_LIMIT.min}~${MS_LIMIT.max} 정수입니다. label은 그 컷의 자세를 짧게 적습니다.`,
    `답 형식(다른 글 없이 JSON 하나): {"cuts":[{"label":"준비","ms":120,"pose":{"${keys[0]?.key ?? '키'}":10}}],"hit":${chains[0] ? `{"cut":1,"chain":"${chains[0]}"}` : 'null'},"note":"한 줄 설명"}`
  ].join('\n\n')
}

/** The JSON object in an answer that may wrap it in a code fence or sentences. */
function answerObject(answer: string): Record<string, unknown> {
  const text = answer.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('AI 답에서 JSON을 찾지 못했습니다')
  let value: unknown
  try {
    value = JSON.parse(text.slice(start, end + 1))
  } catch {
    throw new Error('AI 답의 JSON을 읽지 못했습니다')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('AI 답이 JSON 객체가 아닙니다')
  return value as Record<string, unknown>
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null

export interface MotionDraftResult {
  doc: MotionDoc
  /** What the app changed (a value held in range, a 타격 dropped). */
  notices: string[]
  note: string | null
}

/** The AI's answer as a 모형 동작 on this body, or an error that says what is wrong (the person asks again). */
export function parseMotionDraft(answer: string, ref: BodyPlanRef, ask: MotionDraftAsk): MotionDraftResult {
  const raw = answerObject(answer)
  const cutsRaw = Array.isArray(raw.cuts) ? raw.cuts : null
  if (!cutsRaw) throw new Error('AI 답에 컷 목록(cuts)이 없습니다')
  if (cutsRaw.length !== ask.cuts) throw new Error(`초안의 컷이 ${cutsRaw.length}개입니다. ${ask.cuts}컷이어야 합니다`)
  const known = new Map(draftKeys(ref).map((k) => [k.key, k]))
  const plan = bodyPlanFor(ref)
  const notices: string[] = []
  const unknown = new Set<string>()
  const cuts: MotionCut[] = []
  const keys: Record<string, MotionKey> = {}
  cutsRaw.forEach((item, i) => {
    const cut = record(item)
    if (!cut) throw new Error(`${i + 1}번 컷이 객체가 아닙니다`)
    const ms = typeof cut.ms === 'number' && Number.isFinite(cut.ms) ? Math.round(cut.ms) : null
    if (ms === null) throw new Error(`${i + 1}번 컷의 시간(ms)이 숫자가 아닙니다`)
    const kept = Math.min(MS_LIMIT.max, Math.max(MS_LIMIT.min, ms))
    if (kept !== ms) notices.push(`${i + 1}번 컷 시간을 ${kept}ms로 맞췄습니다`)
    const pose = record(cut.pose ?? {})
    if (!pose) throw new Error(`${i + 1}번 컷의 자세(pose)가 객체가 아닙니다`)
    const out: MannequinPose = {}
    for (const [key, value] of Object.entries(pose)) {
      const info = known.get(key)
      if (!info) { unknown.add(key); continue }
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${i + 1}번 컷의 ${key} 값이 숫자가 아닙니다`)
      const inRange = Math.min(info.max, Math.max(info.min, value))
      if (inRange !== value) notices.push(`${i + 1}번 컷 ${info.partLabel} ${info.label}${wordJosa(info.label, '을', '를')} 범위 안 ${inRange}${info.unit === '°' ? '°' : ''}로 맞췄습니다`)
      const rounded = info.unit === '°' ? Math.round(inRange * 10) / 10 : Math.round(inRange * 1000) / 1000
      if (rounded !== 0) out[key] = rounded
    }
    const id = `c${i + 1}`
    const label = typeof cut.label === 'string' && cut.label.trim() ? cut.label.trim().slice(0, 40) : `컷 ${i + 1}`
    // W56b: the weapon's angle from the hand, held in range like a key.
    let weaponAngle = 0
    if (cut.weapon !== undefined && cut.weapon !== null) {
      if (typeof cut.weapon !== 'number' || !Number.isFinite(cut.weapon)) throw new Error(`${i + 1}번 컷의 무기 각도(weapon)가 숫자가 아닙니다`)
      const inRange = Math.min(WEAPON_ANGLE_LIMIT.max, Math.max(WEAPON_ANGLE_LIMIT.min, cut.weapon))
      if (inRange !== cut.weapon) notices.push(`${i + 1}번 컷 무기 각도를 범위 안 ${inRange}°로 맞췄습니다`)
      weaponAngle = Math.round(inRange * 10) / 10
    }
    cuts.push({ id, label, ms: kept, ...(weaponAngle ? { weaponAngle } : {}) })
    keys[id] = { pose: out, ease: 'step' }
  })
  if (unknown.size) throw new Error(`모형에 없는 부위를 썼습니다: ${[...unknown].slice(0, 6).join(', ')}`)
  // A key left out is 0; a 1-cut motion moves from the standing pose.
  const used = new Set(Object.values(keys).flatMap((k) => Object.keys(k.pose)))
  const moves = [...used].some((key) => {
    const values = cuts.map((c) => keys[c.id].pose[key] ?? 0)
    const span = cuts.length === 1 ? Math.abs(values[0]) : Math.max(...values) - Math.min(...values)
    return span >= MOVES[known.get(key)!.unit]
  })
  // W56b: a draft that only swings the weapon still moves.
  const weapons = cuts.map((c) => c.weaponAngle ?? 0)
  const weaponSpan = cuts.length === 1 ? Math.abs(weapons[0]) : Math.max(...weapons) - Math.min(...weapons)
  if (!moves && weaponSpan < MOVES['°']) throw new Error('초안이 거의 움직이지 않습니다. 움직임을 더 크게 적어 다시 요청해 주세요')
  let hit: MotionDoc['hit'] = null
  const hitRaw = record(raw.hit)
  if (hitRaw) {
    const n = hitRaw.cut
    const chain = hitRaw.chain
    if (typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= cuts.length && typeof chain === 'string' && plan.chains[chain]) {
      hit = { cutId: `c${n}`, chain }
    } else {
      notices.push('타격 컷이나 사슬이 몸 틀과 맞지 않아 타격을 비웠습니다')
    }
  }
  const doc: MotionDoc = {
    kind: 'motion', name: ask.name.trim().normalize('NFC'), template: ref.template, templateVersion: ref.templateVersion,
    cuts, keys, loop: ask.loop, travel: 0, hit
  }
  const problem = libraryDocProblem(doc)
  if (problem) throw new Error(`초안을 저장할 수 없습니다: ${problem}`)
  const note = typeof raw.note === 'string' && raw.note.trim() ? raw.note.trim().slice(0, 400) : null
  return { doc, notices, note }
}
