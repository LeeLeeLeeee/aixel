/**
 * M11a 몸 틀: the body plans the app knows, read by id and version. Every reader of a model, pose set or motion asks
 * here with the document's own `template` and `templateVersion`, so a character made on v1 keeps reading v1 after a
 * v2 exists. The two built-in v1 plans are the old 사람형 and 네발 templates moved into JSON unchanged (design v4 2-2).
 *
 * M11b: plans written as parts (`geometry: 'parts'`: joint kinds, shapes and sizes as sums of body values), the
 * built-in 물고기 and 탈것, six example bodies, and the user plans of each library, set here by the main process (on
 * opening a library) and the window (from the library's list) so the same `bodyPlan(id, version)` reads them
 * everywhere, from the library being worked on.
 */
import humanoidV1 from './bodies/humanoid.v1.json'
import quadrupedV1 from './bodies/quadruped.v1.json'
import crawlerV1 from './bodies/crawler.v1.json'
import fishV1 from './bodies/fish.v1.json'
import vehicleV1 from './bodies/vehicle.v1.json'
import dragonExample from './bodies/examples/dragon.json'
import gorillaExample from './bodies/examples/gorilla.json'
import whaleExample from './bodies/examples/whale.json'
import { readGameSize } from './bodySize'
import sealExample from './bodies/examples/seal.json'
import {
  BODY_GEOMETRIES, CHAIN_KINDS, CONTACT_WAYS, CURL_NAMES, JOINT_KINDS, partTurns, plainGeometry, writtenGeometry,
  type AngleDef, type Axis, type BodyValueDef, type ChainSpec, type ContactWay, type ControlSpec, type Expr, type JointKind,
  type MannequinTemplate, type PartBuild, type PartDef, type ShapeSpec, type Vec3Expr
} from './mannequin'
import { chainLabel, distinguishChainLabels, partLabel } from './partNames'
import { wordJosa } from './korean'
import type { DirectionSetName } from './rig'

/** What a document names its body plan by. */
export interface BodyPlanRef {
  template: string
  templateVersion: number
}

const AXES: readonly Axis[] = ['x', 'y', 'z']

type Raw = Record<string, unknown>
type Fail = (why: string) => never

/** 치수 배율 range (길이, 굵기). */
export const SIZE_RANGE = [0.3, 3] as const

/** Checks a body-plan document field by field (a user plan comes from disk) and reads it into the template shape. */
export function readBodyPlan(raw: unknown, what: string): MannequinTemplate {
  const fail: Fail = (why) => {
    throw new Error(`${what}: ${why}`)
  }
  const record = (value: unknown, at: string): Raw => (value && typeof value === 'object' && !Array.isArray(value) ? value as Raw : fail(`${at}: 객체가 아닙니다`))
  const list = (value: unknown, at: string): unknown[] => (Array.isArray(value) ? value : fail(`${at}: 목록이 아닙니다`))
  const text = (value: unknown, at: string): string => (typeof value === 'string' && value ? value : fail(`${at}: 글이 아닙니다`))
  const num = (value: unknown, at: string): number => (typeof value === 'number' && Number.isFinite(value) ? value : fail(`${at}: 숫자가 아닙니다`))
  const plan = record(raw, '문서')
  if (plan.kind !== 'body') fail('몸 틀 문서가 아닙니다')
  const id = text(plan.id, 'id')
  const version = plan.version
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) fail('판 번호가 올바르지 않습니다')
  const written = text(plan.geometry, 'geometry')
  const geometry = plainGeometry(written)
  if (!(BODY_GEOMETRIES as readonly string[]).includes(geometry)) fail(`모양 계산 ${geometry}를 이 앱이 모릅니다`)
  const body: BodyValueDef[] = list(plan.body, 'body').map((item, i) => {
    const b = record(item, `body[${i}]`)
    const def = { id: text(b.id, `body[${i}].id`), label: text(b.label, `body[${i}].label`), min: num(b.min, `body[${i}].min`), max: num(b.max, `body[${i}].max`), value: num(b.value, `body[${i}].value`) }
    if (!(def.min <= def.value && def.value <= def.max)) fail(`체형 값 ${def.label}의 기본값이 범위 밖입니다`)
    return def
  })
  if (new Set(body.map((b) => b.id)).size !== body.length) fail('체형 값 id가 겹칩니다')
  const angle = (value: unknown, at: string): AngleDef => {
    const a = record(value, at)
    const axis = a.axis as Axis
    if (!AXES.includes(axis) || (a.sign !== 1 && a.sign !== -1)) fail(`${at}의 축이나 부호가 올바르지 않습니다`)
    const def: AngleDef = { name: text(a.name, `${at}.name`), label: text(a.label, `${at}.label`), axis, sign: a.sign as 1 | -1, min: num(a.min, `${at}.min`), max: num(a.max, `${at}.max`) }
    if (def.min > def.max) fail(`${at}의 범위가 거꾸로입니다`)
    return def
  }
  const size = (value: unknown, at: string): PartDef['size'] => {
    if (value === undefined) return undefined
    const s = record(value, at)
    const out = { length: num(s.length, `${at}.length`), thick: num(s.thick, `${at}.thick`) }
    if (!(out.length >= SIZE_RANGE[0] && out.length <= SIZE_RANGE[1] && out.thick >= SIZE_RANGE[0] && out.thick <= SIZE_RANGE[1])) fail(`${at}: 치수 배율은 ${SIZE_RANGE[0]}–${SIZE_RANGE[1]}입니다`)
    return out
  }
  const bodyIds = new Set(body.map((b) => b.id))
  const expr = (value: unknown, at: string): Expr => {
    if (typeof value === 'number') return num(value, at)
    const terms = record(value, at)
    for (const [k, n] of Object.entries(terms)) {
      if (k !== '1' && !bodyIds.has(k)) fail(`${at}: 없는 체형 값 ${k}`)
      num(n, `${at}.${k}`)
    }
    return terms as Record<string, number>
  }
  const vec = (value: unknown, at: string): Vec3Expr => {
    const v = record(value, at)
    return { x: expr(v.x, `${at}.x`), y: expr(v.y, `${at}.y`), z: expr(v.z, `${at}.z`) }
  }
  const sidePairList = (value: unknown): MannequinTemplate['sidePairs'] => list(value, 'sidePairs').map((item, i) => {
    const p = record(item, `sidePairs[${i}]`)
    return { left: text(p.left, `sidePairs[${i}].left`), right: text(p.right, `sidePairs[${i}].right`), word: text(p.word, `sidePairs[${i}].word`) }
  })

  const curl = (p: Raw, at: string, way: Way, angles: readonly AngleDef[], side: PartDef['side']): Pick<PartDef, 'curl'> => {
    if (p.curl === undefined) return {}
    if (p.curl !== true) fail(`${at}.curl: true만 적습니다`)
    if (angles.some(({ name }) => (CURL_NAMES as readonly string[]).includes(name))) fail(`${at}: 각도 이름이 벤드와 겹칩니다`)
    return { curl: curlTurns(way, side !== null) }
  }

  let parts: PartDef[]
  let slots: Record<string, string>
  let chainKinds: ChainSpec[]
  let contacts: string[]
  let contactWays: Record<string, ContactWay> | undefined
  let sidePairs: MannequinTemplate['sidePairs'] | null = null
  if (geometry === 'parts') {
    // Parts written once for the left side (`pair`), joint kinds filling the angles, sizes as sums of body values.
    parts = []
    slots = {}
    for (const [i, item] of list(plan.parts, 'parts').entries()) {
      const at = `parts[${i}]`
      const p = record(item, at)
      // M11f: a part without a kind writes its angles out in full (a part moved from a built-in v1 plan keeps them).
      const kind = p.kind === undefined ? null : p.kind as JointKind
      if (kind !== null && !JOINT_KINDS.includes(kind)) fail(`${at}: 모르는 관절 종류 ${String(p.kind)}`)
      const shapes = list(p.shapes, `${at}.shapes`).map((s, j) => shape(record(s, `${at}.shapes[${j}]`), `${at}.shapes[${j}]`, vec, expr, fail))
      if (!shapes.length) fail(`${at}: 모양이 없습니다`)
      const build: PartBuild = { joint: vec(p.joint, `${at}.joint`), tip: vec(p.tip, `${at}.tip`), shapes }
      const pid = text(p.id, `${at}.id`)
      const pair = p.pair === true
      if (pair && !/_l(?=_|$)/.test(pid)) fail(`${at}: 좌우 짝 부위 id에는 _l이 들어갑니다`)
      const label = text(p.label, `${at}.label`)
      const move = p.move === undefined ? (pair ? 0.03 : 0.05) : num(p.move, `${at}.move`)
      const overrides = p.angles === undefined ? [] : list(p.angles, `${at}.angles`).map((a, j) => record(a, `${at}.angles[${j}]`))
      const angles = kind === null ? overrides.map((a, j) => angle(a, `${at}.angles[${j}]`)) : kindAngles(kind, build).map((a) => {
        const o = overrides.find((x) => x.name === a.name)
        return o ? angle({ ...a, ...o }, `${at}.angles.${a.name}`) : a
      })
      const unknown = overrides.find((o) => !angles.some((a) => a.name === o.name))
      if (unknown) fail(`${at}: ${String(unknown.name)}${wordJosa(String(unknown.name), '은', '는')} ${kind} 관절의 각도가 아닙니다`)
      if (new Set(angles.map((a) => a.name)).size !== angles.length) fail(`${at}: 각도 이름이 겹칩니다`)
      const parent = p.parent === null || p.parent === undefined ? null : text(p.parent, `${at}.parent`)
      const sz = size(p.size, `${at}.size`)
      const rightSize = pair ? size(p.rightSize, `${at}.rightSize`) ?? sz : sz
      const slot = p.slot === undefined ? null : text(p.slot, `${at}.slot`)
      const sides: [PartDef['side'], (s: string) => string, string][] = pair
        ? [['l', (s) => s, `왼 ${label}`], ['r', rightName, `오른 ${label}`]]
        : [[null, (s) => s, label]]
      for (const [side, name, sideLabel] of sides) {
        const partSize = side === 'r' ? rightSize : sz
        parts.push({
          id: name(pid), label: sideLabel, parent: parent && side === 'r' && parts.some((q) => q.id === name(parent)) ? name(parent) : parent,
          side, angles, ...curl(p, at, reach(build), angles, side), move, ...(kind ? { kind } : {}), build, ...(partSize ? { size: partSize } : {})
        })
        if (slot) slots[name(pid)] = side === 'r' ? name(slot) : slot
      }
    }
    chainKinds = list(plan.chains, 'chains').flatMap((item, i) => {
      const c = record(item, `chains[${i}]`)
      const spec = chain(c, `chains[${i}]`, text, list, num, fail)
      return c.pair === true ? [spec, mirrorChain(spec)] : [spec]
    })
    contactWays = {}
    for (const [i, item] of list(plan.contacts, 'contacts').entries()) {
      const c = record(item, `contacts[${i}]`)
      const way = c.way as ContactWay
      if (!CONTACT_WAYS.includes(way)) fail(`contacts[${i}]: 모르는 닿는 방식 ${String(c.way)}`)
      const part = text(c.part, `contacts[${i}].part`)
      contactWays[part] = way
      if (c.pair === true) contactWays[rightName(part)] = way
    }
    contacts = Object.entries(contactWays).filter(([, way]) => way === 'plant').map(([part]) => part)
    if (plan.sidePairs !== undefined) sidePairs = sidePairList(plan.sidePairs)
  } else {
    // The built-in v1 plans (and user plans copied from them): every part, angle and side written out as it was.
    parts = list(plan.parts, 'parts').map((item, i) => {
      const at = `parts[${i}]`
      const p = record(item, at)
      const side = p.side === null ? null : p.side === 'l' || p.side === 'r' ? p.side : fail(`${at}.side: l, r, null 중 하나입니다`)
      const sz = size(p.size, `${at}.size`)
      const pid = text(p.id, `${at}.id`)
      const angles = list(p.angles, `${at}.angles`).map((a, j) => angle(a, `${at}.angles[${j}]`))
      return {
        id: pid, label: text(p.label, `${at}.label`), parent: p.parent === null ? null : text(p.parent, `${at}.parent`), side,
        angles, ...curl(p, at, builtInReach(pid), angles, side), move: num(p.move, `${at}.move`), ...(sz ? { size: sz } : {})
      }
    })
    chainKinds = Object.entries(record(plan.chains, 'chains')).map(([name, pair]) => {
      const two = list(pair, `chains.${name}`)
      if (two.length !== 2) fail(`chains.${name}: 두 부위입니다`)
      return { kind: 'limb', name, parts: [text(two[0], `chains.${name}[0]`), text(two[1], `chains.${name}[1]`)] }
    })
    contacts = list(plan.contacts, 'contacts').map((c, i) => text(c, `contacts[${i}]`))
    contactWays = contacts.some((part) => part === 'hand_l' || part === 'hand_r')
      ? Object.fromEntries(contacts.map((part) => [part, 'plant']))
      : undefined
    slots = Object.fromEntries(Object.entries(record(plan.slots, 'slots')).map(([k, s]) => [k, text(s, `slots.${k}`)]))
    sidePairs = sidePairList(plan.sidePairs)
  }

  const seen = new Set<string>()
  for (const part of parts) {
    if (seen.has(part.id)) fail(`부위 ${part.id}가 두 번 있습니다`)
    if (part.parent !== null && !seen.has(part.parent)) fail(`부위 ${part.id}의 부모 ${part.parent}가 앞에 없습니다`)
    seen.add(part.id)
  }
  if (!parts.length || parts.filter((p) => p.parent === null).length !== 1) fail('맨 위 부위는 하나입니다')
  if (parts.length > 254) fail('부위는 254개까지입니다')
  // An app from before 벤드 reads such a plan only by a geometry it does not know, so the two always go together.
  if (written !== writtenGeometry(geometry, parts.some((p) => p.curl))) fail('벤드와 모양 계산 이름이 맞지 않습니다')
  const pairs = sidePairs ?? derivedSidePairs(parts)
  const chainParts = chainKinds.flatMap((c) => ('part' in c ? [c.part] : [...c.parts, ...(c.kind === 'wing' ? c.web : [])]))
  const named = [...chainParts, ...contacts, ...Object.keys(contactWays ?? {}), ...Object.keys(slots), ...Object.values(slots), ...pairs.flatMap((p) => [p.left, p.right])]
  const missing = named.find((pid) => !seen.has(pid))
  if (missing) fail(`없는 부위 ${missing}를 가리킵니다`)
  for (const c of chainKinds) chainProblem(c, parts, fail)
  if (new Set(chainKinds.map((c) => c.name)).size !== chainKinds.length) fail('사슬 이름이 겹칩니다')
  const chains = Object.fromEntries(chainKinds.flatMap((c) => (c.kind === 'limb' ? [[c.name, c.parts]] : []))) as Record<string, [string, string]>
  const controls = plan.controls === undefined ? [] : readControls(list(plan.controls, 'controls'), parts, record, text, num, fail)
  const namedControls = distinguishChainLabels([...controls, ...chainBends(chainKinds, parts, controls)])
  const from = plan.from === undefined || plan.from === null ? null : (() => {
    const f = record(plan.from, 'from')
    return { id: text(f.id, 'from.id'), version: num(f.version, 'from.version') }
  })()
  const ground = plan.ground === undefined ? undefined : plan.ground === 'floor' || plan.ground === 'none' ? plan.ground : fail('ground: floor나 none입니다')
  const gameSize = readGameSize(plan.gameSize, fail)
  return {
    id, label: text(plan.label, 'label'), version: version as number, geometry, body, parts, chains, contacts, slots, sidePairs: pairs,
    ...(geometry === 'parts' ? { chainKinds } : {}),
    ...(contactWays ? { contactWays } : {}),
    ...(ground ? { ground } : {}),
    ...(plan.from !== undefined ? { from } : {}),
    ...(namedControls.length ? { controls: namedControls } : {}),
    ...(gameSize ? { gameSize } : {})
  }
}

/**
 * M11f (design 2-6, 리뷰 2): each 여러 마디 사슬's 휨, made when the plan is read so it follows the chain as it is edited
 * or removed. Value 1 bends each part's first angle by the chain's 나누기 (고르게 1:1:1, 끝으로 갈수록 크게 1:2:3) as far
 * as the first part to reach its range end allows; −1 bends the other way, held in each range. A control the plan
 * writes with the same id wins.
 */
function chainBends(chains: readonly ChainSpec[], parts: readonly PartDef[], own: readonly ControlSpec[]): ControlSpec[] {
  const id = (name: string): string => `${name}_bend`
  const segments = chains.filter((c): c is Extract<ChainSpec, { kind: 'segments' }> => c.kind === 'segments')
  const out: ControlSpec[] = []
  for (const c of segments) {
    const cid = id(c.name)
    if (!CONTROL_ID.test(cid) || own.some((o) => o.id === cid)) continue
    const angles = c.parts.map((pid) => parts.find((p) => p.id === pid)?.angles.find((a) => a.name !== 'spin'))
    if (angles.some((a) => !a || a.max <= 0)) continue
    const weight = c.parts.map((_, i) => (c.spread === 'tip' ? i + 1 : 1))
    const k = Math.min(...angles.map((a, i) => (a as AngleDef).max / weight[i]))
    const at = Object.fromEntries(c.parts.map((pid, i) => [`${pid}.${(angles[i] as AngleDef).name}`, Math.round(weight[i] * k * 10) / 10]))
    const other = /_l(?=_|$)/.test(c.name) ? rightName(c.name) : /_r(?=_|$)/.test(c.name) ? c.name.replace(/_r(?=_|$)/, '_l') : null
    const mirror = other && segments.some((o) => o.name === other) ? id(other) : null
    const names = c.parts.map((pid) => parts.find((p) => p.id === pid)?.label ?? partLabel(pid))
    out.push({ id: cid, label: `${chainLabel(c.name, names)} 휨`, min: -1, max: 1, at, chain: c.name, ...(mirror ? { mirror } : {}) })
  }
  return out
}

/** A control or part id: small letters, digits and `_`. */
const CONTROL_ID = /^[a-z][a-z0-9_]{0,39}$/

/**
 * M11f 조절값 (design 2-6, 리뷰 3): each control's range holds 0 (a key without it), its `at` names part angles, a
 * 좌우 짝 written once (`pair`) gets its right twin with the angles moved to the right parts, and `mirror` points both ways.
 */
function readControls(
  items: unknown[], parts: readonly PartDef[], record: (v: unknown, at: string) => Raw, text: (v: unknown, at: string) => string,
  num: (v: unknown, at: string) => number, fail: Fail
): ControlSpec[] {
  const angleOf = (key: string): AngleDef | undefined => {
    const dot = key.lastIndexOf('.')
    const part = parts.find((p) => p.id === key.slice(0, dot))
    return part && partTurns(part).find((a) => a.name === key.slice(dot + 1))
  }
  const out: ControlSpec[] = []
  for (const [i, item] of items.entries()) {
    const at = `controls[${i}]`
    const c = record(item, at)
    const id = text(c.id, `${at}.id`)
    if (!CONTROL_ID.test(id)) fail(`${at}: 조절값 id는 영문 소문자, 숫자, _입니다`)
    const label = text(c.label, `${at}.label`)
    const min = num(c.min, `${at}.min`)
    const max = num(c.max, `${at}.max`)
    if (!(min <= 0 && 0 <= max && min < max)) fail(`조절값 ${label}: 범위는 0을 품습니다(최소 ≤ 0 ≤ 최대)`)
    const angles = Object.entries(record(c.at, `${at}.at`)).map(([key, deg]) => [key, num(deg, `${at}.at.${key}`)] as const)
    if (!angles.length) fail(`조절값 ${label}: 움직이는 각도가 없습니다`)
    const missing = angles.find(([key]) => !angleOf(key))
    if (missing) fail(`조절값 ${label}: 없는 관절 각도 ${missing[0]}`)
    const spec: ControlSpec = { id, label, min, max, at: Object.fromEntries(angles) }
    if (c.pair === true) {
      if (!/_l(?=_|$)/.test(id)) fail(`${at}: 좌우 짝 조절값 id에는 _l이 들어갑니다`)
      // Written once like a paired part: 「날개 접기」 → 「왼 날개 접기」 and 「오른 날개 접기」.
      const right = rightName(id)
      const word = label.replace(/^왼 /, '')
      out.push({ ...spec, label: `왼 ${word}`, mirror: right })
      out.push({ id: right, label: `오른 ${word}`, min, max, at: Object.fromEntries(angles.map(([key, deg]) => mirrorAngleKey(parts, key, deg))), mirror: id })
    } else {
      if (c.mirror !== undefined) spec.mirror = text(c.mirror, `${at}.mirror`)
      out.push(spec)
    }
  }
  const ids = new Set(out.map((c) => c.id))
  if (ids.size !== out.length) fail('조절값 id가 겹칩니다')
  for (const c of out) {
    if (c.mirror === undefined) continue
    const other = out.find((o) => o.id === c.mirror)
    if (!other || other.mirror !== c.id) fail(`조절값 ${c.label}: 짝 ${c.mirror}가 이 조절값을 짝으로 두지 않습니다`)
  }
  return out
}

/** `wing_l_2.bend` → `wing_r_2.bend`; a middle part's turn across the body changes sign (the flip's rule). */
export function mirrorAngleKey(parts: readonly PartDef[], key: string, deg: number): [string, number] {
  const dot = key.lastIndexOf('.')
  const part = key.slice(0, dot)
  const name = key.slice(dot + 1)
  const def = parts.find((p) => p.id === part)
  if (def?.side === 'l' && parts.some((p) => p.id === rightName(part))) return [`${rightName(part)}.${name}`, deg]
  if (def?.side === 'r') return [`${part.replace(/_r(?=_|$)/, '_l')}.${name}`, deg]
  // A middle part's turn about y or z changes sign in the mirror (x → −x); one about x keeps it (as `poseKeys`).
  const axis = def && partTurns(def).find((a) => a.name === name)?.axis
  return [key, axis && axis !== 'x' && deg !== 0 ? -deg : deg]
}

/** `wing_l_1` → `wing_r_1`, `fin_l` → `fin_r`. */
export function rightName(id: string): string {
  return id.replace(/_l(?=_|$)/, '_r')
}

/** Design 4-1: every left part whose parent is a middle part, with its right twin; the word is its label without 「왼」. */
function derivedSidePairs(parts: readonly PartDef[]): MannequinTemplate['sidePairs'] {
  return parts.flatMap((p) => {
    if (p.side !== 'l') return []
    const parent = parts.find((q) => q.id === p.parent)
    const right = rightName(p.id)
    if (!parent || parent.side !== null || !parts.some((q) => q.id === right)) return []
    return [{ left: p.id, right, word: p.label.replace(/^왼 /, ' ') }]
  })
}

function shape(s: Raw, at: string, vec: (v: unknown, at: string) => Vec3Expr, expr: (v: unknown, at: string) => Expr, fail: Fail): ShapeSpec {
  const mark = s.mark === true ? { mark: true } : {}
  switch (s.kind) {
    case 'box': return { kind: 'box', center: vec(s.center, `${at}.center`), size: vec(s.size, `${at}.size`), ...mark }
    case 'capsule': return { kind: 'capsule', a: vec(s.a, `${at}.a`), b: vec(s.b, `${at}.b`), r: expr(s.r, `${at}.r`) }
    case 'sphere': return { kind: 'sphere', center: vec(s.center, `${at}.center`), r: expr(s.r, `${at}.r`), ...mark }
    case 'cylinder': return { kind: 'cylinder', a: vec(s.a, `${at}.a`), b: vec(s.b, `${at}.b`), r: expr(s.r, `${at}.r`), ...mark }
    case 'flat': {
      if (!Array.isArray(s.points) || s.points.length < 3 || s.points.length > 6) fail(`${at}.points: 꼭짓점은 3–6개입니다`)
      return { kind: 'flat', points: (s.points as unknown[]).map((p, i) => vec(p, `${at}.points[${i}]`)), thick: expr(s.thick, `${at}.thick`), ...mark }
    }
    default: return fail(`${at}: 모르는 모양 ${String(s.kind)}`)
  }
}

function chain(c: Raw, at: string, text: (v: unknown, at: string) => string, list: (v: unknown, at: string) => unknown[], num: (v: unknown, at: string) => number, fail: Fail): ChainSpec {
  const kind = c.kind as ChainSpec['kind']
  if (!CHAIN_KINDS.includes(kind)) fail(`${at}: 모르는 사슬 종류 ${String(c.kind)}`)
  const name = text(c.name, `${at}.name`)
  const ids = (v: unknown, w: string): string[] => list(v, w).map((x, i) => text(x, `${w}[${i}]`))
  switch (kind) {
    case 'limb': {
      const two = ids(c.parts, `${at}.parts`)
      if (two.length !== 2) fail(`${at}: 두 마디 사슬은 두 부위입니다`)
      return { kind, name, parts: [two[0], two[1]] }
    }
    case 'segments': {
      const parts = ids(c.parts, `${at}.parts`)
      if (parts.length < 2 || parts.length > 8) fail(`${at}: 여러 마디는 2–8마디입니다`)
      return { kind, name, parts, spread: c.spread === 'tip' ? 'tip' : 'even' }
    }
    case 'wing': return { kind, name, parts: ids(c.parts, `${at}.parts`), web: ids(c.web, `${at}.web`) }
    case 'fin': return { kind, name, parts: ids(c.parts, `${at}.parts`) }
    case 'wheel': {
      const phases = c.phases === undefined ? 0 : num(c.phases, `${at}.phases`)
      if (![0, 2, 3, 4].includes(phases)) fail(`${at}: 무늬 장 수는 0, 2, 3, 4입니다`)
      return { kind, name, part: text(c.part, `${at}.part`), phases: phases as 0 | 2 | 3 | 4, spokes: c.spokes === undefined ? 4 : num(c.spokes, `${at}.spokes`) }
    }
    case 'rigid': return { kind, name, part: text(c.part, `${at}.part`) }
  }
  return fail(`${at}: 모르는 사슬 종류`)
}

/**
 * 리뷰 3, design 2-4: each chain kind's parts. A 여러 마디 is parts each the child of the one before, a 날개 2–3 such
 * parts with 1–2 막 on them, a 지느러미 1–2 such parts; a 두 마디 다리 is a parent and its child.
 */
function chainProblem(c: ChainSpec, parts: readonly PartDef[], fail: Fail): void {
  const parentOf = (id: string): string | null => parts.find((p) => p.id === id)?.parent ?? null
  // U5: refusals name the chain and its parts as the editor shows them, not by id.
  const nameOf = (id: string): string => parts.find((p) => p.id === id)?.label ?? partLabel(id)
  const label = chainLabel(c.name, ('part' in c ? [c.part] : c.parts).map(nameOf))
  const linked = (ids: readonly string[]): boolean => ids.every((id, i) => i === 0 || parentOf(id) === ids[i - 1])
  const count = (ids: readonly string[], min: number, max: number, what: string): void => {
    if (ids.length < min || ids.length > max) fail(`사슬 ${label}: ${what}는 ${min}–${max}개입니다`)
  }
  switch (c.kind) {
    case 'limb':
      if (parentOf(c.parts[1]) !== c.parts[0]) fail(`두 마디 사슬은 부모와 자식인 두 부위입니다: ${c.parts.map(nameOf).join(', ')}`)
      return
    case 'segments':   // 2–8 checked when the chain is read
      if (!linked(c.parts)) fail(`여러 마디 ${label}의 마디는 앞 마디의 자식으로 이어집니다`)
      return
    case 'wing':
      count(c.parts, 2, 3, '날개 마디')
      count(c.web, 1, 2, '날개 막')
      if (!linked(c.parts)) fail(`날개 ${label}의 마디는 앞 마디의 자식으로 이어집니다`)
      if (c.web.some((id) => !c.parts.includes(parentOf(id) ?? ''))) fail(`날개 ${label}의 막은 날개 마디에 붙습니다`)
      return
    case 'fin':
      count(c.parts, 1, 2, '지느러미 부위')
      if (!linked(c.parts)) fail(`지느러미 ${label}의 부위는 앞 부위의 자식으로 이어집니다`)
      return
    case 'wheel': case 'rigid': return
  }
}

function mirrorChain(spec: ChainSpec): ChainSpec {
  const name = rightName(spec.name) === spec.name ? `${spec.name}_r` : rightName(spec.name)
  switch (spec.kind) {
    case 'limb': return { ...spec, name, parts: [rightName(spec.parts[0]), rightName(spec.parts[1])] }
    case 'segments': return { ...spec, name, parts: spec.parts.map(rightName) }
    case 'wing': return { ...spec, name, parts: spec.parts.map(rightName), web: spec.web.map(rightName) }
    case 'fin': return { ...spec, name, parts: spec.parts.map(rightName) }
    case 'wheel': case 'rigid': return { ...spec, name, part: rightName(spec.part) }
  }
}

/**
 * The way the part reaches from its joint (design 2-3: the axes follow it): 'down', 'up', 'forward', 'back' or
 * 'out' (to the side), from its tip with every body value 1. Only the biggest coordinate and its sign count.
 */
type Way = 'down' | 'up' | 'forward' | 'back' | 'out'
function reach(build: PartBuild): Way {
  const at = (e: Expr): number => (typeof e === 'number' ? e : Object.values(e).reduce((s, n) => s + n, 0))
  const x = at(build.tip.x), y = at(build.tip.y), z = at(build.tip.z)
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z)
  if (ax > ay && ax > az) return 'out'
  if (az > ay) return z > 0 ? 'forward' : 'back'
  return y > 0 ? 'up' : 'down'
}

/** What `reach` says of the built-in v1 plans' parts, whose tips are in code (`rawGeometry`). */
function builtInReach(id: string): Way {
  if (/foot|muzzle|chest/.test(id)) return 'forward'
  if (/^(spine|tail)/.test(id)) return 'back'
  return /^(arm|hand|leg|fl|hl)_/.test(id) ? 'down' : 'up'
}

const A = (name: string, label: string, axis: Axis, sign: 1 | -1, min: number, max: number): AngleDef => ({ name, label, axis, sign, min, max })

/** W232: the two 벤드 of a part reaching this way (left side), 앞뒤 and 옆. 180° makes a half circle of the part. */
function curlTurns(way: Way, sided: boolean): [AngleDef, AngleDef] {
  const turn = (name: (typeof CURL_NAMES)[number], to: string, axis: Axis, sign: 1 | -1): AngleDef => A(name, `${to} 벤드`, axis, sign, -180, 180)
  const side = sided ? '바깥으로' : '왼쪽으로'
  switch (way) {
    case 'up': return [turn('curl', '앞으로', 'x', 1), turn('curl_side', side, 'z', -1)]
    case 'down': return [turn('curl', '앞으로', 'x', -1), turn('curl_side', side, 'z', 1)]
    case 'back': return [turn('curl', '위로', 'x', 1), turn('curl_side', side, 'y', -1)]
    case 'forward': return [turn('curl', '아래로', 'x', 1), turn('curl_side', side, 'y', 1)]
    case 'out': return [turn('curl', '위로', 'z', 1), turn('curl_side', '앞으로', 'y', -1)]
  }
}

/** A joint kind's angles for a part reaching this way (left side; the right side mirrors y and z turns). */
function kindAngles(kind: JointKind, build: PartBuild): AngleDef[] {
  const way = reach(build)
  switch (kind) {
    case 'fixed': return []
    case 'bend': return way === 'out' ? [A('bend', '접기', 'y', -1, -150, 150)] : [A('bend', '굽히기', 'x', way === 'back' || way === 'up' ? 1 : -1, -150, 150)]
    case 'head': return [A('nod', '숙이기', 'x', 1, -40, 60), A('tilt', '왼쪽으로 갸웃', 'z', -1, -40, 40), A('turn', '왼쪽 보기', 'y', 1, -80, 80)]
    case 'wheel': return [A('spin', '구르기', 'x', 1, -180, 180), A('steer', '왼쪽으로 꺾기', 'y', 1, -40, 40)]
    case 'wing': return [A('flap', '위로 치기', 'z', 1, -80, 80), A('sweep', '앞으로 젖히기', 'y', -1, -60, 60), A('twist', '앞쪽 들기', 'x', 1, -45, 45)]
    case 'spine':
      if (way === 'down' || way === 'up') return [A('bend', '앞으로 숙이기', 'x', 1, -40, 60), A('side', '왼쪽으로 휘기', 'z', -1, -40, 40), A('twist', '왼쪽으로 비틀기', 'y', 1, -60, 60)]
      return [A('bend', way === 'back' ? '끝을 위로' : '끝을 아래로', 'x', 1, -45, 45), A('side', '끝을 왼쪽으로', 'y', way === 'back' ? -1 : 1, -45, 45), A('twist', '비틀기', 'z', -1, -30, 30)]
    case 'ball':
      switch (way) {
        case 'down': return [A('raise', '앞으로 들기', 'x', -1, -60, 120), A('spread', '옆으로 벌리기', 'z', 1, -20, 90), A('twist', '바깥으로 돌리기', 'y', 1, -90, 90)]
        case 'up': return [A('raise', '앞으로 숙이기', 'x', 1, -60, 90), A('spread', '바깥으로 기울이기', 'z', -1, -20, 90), A('twist', '바깥으로 돌리기', 'y', 1, -90, 90)]
        case 'back': return [A('raise', '위로 들기', 'x', 1, -60, 90), A('spread', '끝을 바깥으로', 'y', -1, -60, 60), A('twist', '비틀기', 'z', -1, -60, 60)]
        case 'forward': return [A('raise', '위로 들기', 'x', -1, -60, 90), A('spread', '끝을 바깥으로', 'y', 1, -60, 60), A('twist', '비틀기', 'z', 1, -60, 60)]
        case 'out': return [A('raise', '위로 들기', 'z', 1, -90, 90), A('spread', '앞으로 젖히기', 'y', -1, -60, 60), A('twist', '비틀기', 'x', 1, -60, 60)]
      }
  }
}

// ── 등록 ────────────────────────────────────────────────────

/** W232: v2 is v1 with a torso that curls. */
const humanoidV2 = {
  ...humanoidV1, version: 2, geometry: writtenGeometry(humanoidV1.geometry, true),
  parts: humanoidV1.parts.map((part) => part.id === 'torso' ? { ...part, curl: true } : part)
}
const quadrupedV2 = {
  ...quadrupedV1, version: 2, geometry: writtenGeometry(quadrupedV1.geometry, true),
  parts: quadrupedV1.parts.map((part) => part.id === 'spine' || part.id === 'chest' ? { ...part, curl: true } : part)
}
const BUILT_IN_SOURCES: readonly Raw[] = [humanoidV1, humanoidV2, quadrupedV1, quadrupedV2, fishV1, vehicleV1, crawlerV1] as Raw[]
const BUILT_IN: readonly MannequinTemplate[] = BUILT_IN_SOURCES.map((raw) => readBodyPlan(raw, `${String(raw.id)}.v${String(raw.version)}.json`))

/** The document of a plan the app has, for a user plan copied from it; null for any other. */
export function builtInBodyPlanSource(id: string, version: number): Raw | null {
  return BUILT_IN_SOURCES.find((raw) => raw.id === id && raw.version === version) ?? null
}
const BUILT_IN_IDS = new Set(BUILT_IN.map((plan) => plan.id))
/**
 * User plans by library (its folder), each by `id@version` (리뷰 1): two libraries can both have a `dragon` v1, so a
 * plan is read from the library being worked on, never from one read before.
 */
const libraryPlans = new Map<string, Map<string, MannequinTemplate>>()
let lastLibrary: string | null = null
let scope: () => string | null = () => lastLibrary
const userPlans = (): Map<string, MannequinTemplate> => libraryPlans.get(scope() ?? '') ?? new Map()
const all = (): MannequinTemplate[] => [...BUILT_IN, ...userPlans().values()]

/** Whether `id` is a plan the app itself has (a user plan never takes one of these ids). */
export function isBuiltInBodyPlan(id: string): boolean {
  return BUILT_IN_IDS.has(id)
}

/**
 * The confirmed user plan versions of `library` (its folder), replacing what an earlier read of it had; the library
 * read last is the one `bodyPlan` reads where no scope says otherwise (the window's open library).
 */
export function setLibraryBodyPlans(library: string, plans: readonly MannequinTemplate[]): void {
  libraryPlans.set(library, new Map(plans.filter((plan) => !BUILT_IN_IDS.has(plan.id)).map((plan) => [`${plan.id}@${plan.version}`, plan])))
  lastLibrary = library
}

/**
 * The main process: the library the running task opened (`core/library.ts`), so a run in one library keeps reading
 * its plans after the window opens another.
 */
export function setBodyPlanScope(get: () => string | null): void {
  scope = get
}

/** Adds plans to the current library's (the 몸 틀 editor's `~draft-…` previews) until it is read again. */
export function registerBodyPlans(plans: readonly MannequinTemplate[]): void {
  const library = scope() ?? ''
  const map = libraryPlans.get(library) ?? new Map<string, MannequinTemplate>()
  libraryPlans.set(library, map)
  for (const plan of plans) {
    if (!BUILT_IN_IDS.has(plan.id)) map.set(`${plan.id}@${plan.version}`, plan)
  }
}

/** The plan with this id and version, or null when this app (and the open library) does not have it. */
export function bodyPlan(id: string, version: number): MannequinTemplate | null {
  return all().find((plan) => plan.id === id && plan.version === version) ?? null
}

/** Why a document's body plan cannot be read here (unknown id, or a version this app does not have), or null. */
export function bodyPlanProblem(id: unknown, version: unknown): string | null {
  if (typeof id !== 'string' || !all().some((plan) => plan.id === id)) return `모르는 틀 ${String(id)}`
  if (typeof version !== 'number' || !bodyPlan(id, version)) return `이 앱에 없는 몸 틀 ${id} v${String(version)}입니다`
  return null
}

/** The plan a model, pose set or motion was made on; throws when this app does not have it. */
export function bodyPlanFor(ref: BodyPlanRef): MannequinTemplate {
  const plan = bodyPlan(ref.template, ref.templateVersion)
  if (!plan) throw new Error(bodyPlanProblem(ref.template, ref.templateVersion) ?? `모르는 틀 ${ref.template}`)
  return plan
}

/** The newest version of a plan, for a new model or document. */
export function latestBodyPlan(id: string): MannequinTemplate | null {
  return all().filter((plan) => plan.id === id).reduce<MannequinTemplate | null>((best, plan) => (!best || plan.version > best.version ? plan : best), null)
}

/** Ids of the plans a new document may start on (built-in first, then the library's). */
export function bodyPlanIds(): string[] {
  // `~draft-…` plans are the library editor's previews, never a document's plan.
  return [...new Set(all().map((plan) => plan.id))].filter((id) => !id.startsWith('~'))
}

/** 「사람형 v1」: a plan's name with the version a document reads. */
export function bodyPlanName(ref: BodyPlanRef): string {
  const plan = bodyPlan(ref.template, ref.templateVersion)
  return plan ? `${plan.label} ${plan.version}판` : `${ref.template} ${ref.templateVersion}판`
}

/** Whether two documents read the same plan version. */
export function samePlan(a: BodyPlanRef, b: BodyPlanRef): boolean {
  return a.template === b.template && a.templateVersion === b.templateVersion
}

/**
 * M13e 리뷰 중간 2: whether two plan versions are the same body, by what they hold and not by name: 「이 캐릭터용 몸 틀
 * 만들기」 copies a plan unchanged into the character's own v1, and a motion made on the original stays as it was there.
 * W232: which parts curl does not make another body: its joints and sizes are the same, so an old motion plays as before.
 */
export function sameBody(a: BodyPlanRef, b: BodyPlanRef): boolean {
  if (samePlan(a, b)) return true
  const body = (ref: BodyPlanRef): string | null => {
    const plan = bodyPlan(ref.template, ref.templateVersion)
    return plan && bodyText({ ...plan, parts: plan.parts.map(({ curl: _curl, ...part }) => part) })
  }
  const one = body(a)
  return one !== null && one === body(b)
}

/** What a plan holds without its name, version and origin: two with one text are one body that curls in the same parts. */
export function bodyText(plan: MannequinTemplate): string {
  const { id: _id, label: _label, version: _version, from: _from, ...rest } = plan
  return JSON.stringify(rest)
}

/** W232: whether every value a pose on `from` can hold also shows on `to`: the same body, curling at least where it does. */
export function holdsPoses(from: BodyPlanRef, to: BodyPlanRef): boolean {
  if (samePlan(from, to)) return true
  const curls = (ref: BodyPlanRef): string[] => bodyPlan(ref.template, ref.templateVersion)?.parts.filter((p) => p.curl).map((p) => p.id) ?? []
  const on = new Set(curls(to))
  return sameBody(from, to) && curls(from).every((id) => on.has(id))
}

/**
 * W232: the plan that stands for a body whichever of its parts curl: itself when none do, else the same body with none
 * (its own versions, the app's plans, then the library's), else its own first version. 관절 and 부위 are cut from the
 * body's shape, so turning 「벤드」 on or off must not have them cut again.
 */
export function plainBody(ref: BodyPlanRef): BodyPlanRef {
  const straight = (plan: MannequinTemplate): boolean => plan.parts.every((part) => !part.curl)
  const own = bodyPlan(ref.template, ref.templateVersion)
  if (!own || straight(own)) return ref
  const rank = (plan: MannequinTemplate): number => (straight(plan) ? 0 : 4) + (plan.id === ref.template ? 0 : isBuiltInBodyPlan(plan.id) ? 1 : 2)
  const [first] = all().filter((plan) => !plan.id.startsWith('~') && (plan.id === ref.template || straight(plan)) && sameBody({ template: plan.id, templateVersion: plan.version }, ref))
    .sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : a.version - b.version))
  return { template: first.id, templateVersion: first.version }
}

/** The part-rig bodies that name their plan by `partRig` (M10a), not `meta.bodyPlan`. */
const RIG_PLANS: Record<string, string> = { biped: 'humanoid', quadruped: 'quadruped' }

/**
 * The plan an asset's 모형 is made on (M11b, design v4 8): `meta.bodyPlan` for a `custom` part character (its id and the
 * version it was made with) and for a character without a part rig that chose one with its 모형 (M12c), the newest
 * 사람형 or 네발 for `biped` and `quadruped`, none otherwise.
 */
export function assetBodyPlan(meta: { partRig?: string; bodyPlan?: { id: string; version: number } }): BodyPlanRef | null {
  // M12d: a 두발 or 네발 character drafted its own plan from its 06 (「확정하고 캐릭터에 쓰기」): that plan comes first.
  if (meta.bodyPlan && (meta.partRig === 'custom' || !meta.partRig || !isBuiltInBodyPlan(meta.bodyPlan.id))) return { template: meta.bodyPlan.id, templateVersion: meta.bodyPlan.version }
  if (meta.partRig === 'custom' || !meta.partRig) return null
  const id = meta.partRig ? RIG_PLANS[meta.partRig] : undefined
  const plan = id ? latestBodyPlan(id) : null
  return plan ? { template: plan.id, templateVersion: plan.version } : null
}

/** Why a new character cannot take this plan as its 몸 구조, or null. */
export function characterPlanProblem(plan: { id: string; version: number }): string | null {
  if (Object.values(RIG_PLANS).includes(plan.id)) return `${plan.id}는 부위 리그 두발이나 네발로 고릅니다`
  if (plan.id.startsWith('~') || !bodyPlan(plan.id, plan.version)) return `이 앱에 없는 몸 틀 ${plan.id} ${plan.version}판입니다. 라이브러리의 「몸 틀」에서 판을 확정해 주세요`
  return null
}

/** M12c: why a character without a part rig cannot take this plan for its 모형 (사람형 and 네발 included), or null. */
export function modelPlanProblem(plan: { id: string; version: number }): string | null {
  if (plan.id.startsWith('~') || !bodyPlan(plan.id, plan.version)) return `이 앱에 없는 몸 틀 ${plan.id} ${plan.version}판입니다. 라이브러리의 「몸 틀」에서 판을 확정해 주세요`
  return null
}

/** M12c 「부위 리그 더하기」: the part rig a 모형's plan gives, as a new character would take it (사람형 두발, 네발, else 직접 구성). */
export function rigForPlan(id: string): 'biped' | 'quadruped' | 'custom' {
  return id === RIG_PLANS.biped ? 'biped' : id === RIG_PLANS.quadruped ? 'quadruped' : 'custom'
}

/**
 * W91 ④: the body kind, 모형 stage and direction set a new character takes from the character it starts from (its 시안 in
 * 「시작할 그림」, or 「지금 기준으로 새로 만들기」), as a new character is made. A library plan the character uses (one
 * picked when made, or its own plan from 「이 캐릭터용 몸 틀 만들기」 or its 06, M12d/M13e) goes along at the version it
 * uses; 사람형 and 네발 go as their part rig (a 모형 named on a character with no rig included). Confirmed results (모형,
 * joints, parts) are not part of it: the new picture is set up again.
 */
export interface StartBody {
  partRig?: 'biped' | 'quadruped' | 'custom'
  bodyPlan?: { id: string; version: number }
  mannequin: boolean
  directionSet?: DirectionSetName
}

export function startBodyOf(meta: { partRig?: 'biped' | 'quadruped' | 'custom'; bodyPlan?: { id: string; version: number }; mannequin?: true; directionSet?: DirectionSetName }): StartBody {
  const plan = meta.bodyPlan
  const rig = plan ? rigForPlan(plan.id) : meta.partRig
  const body = rig === 'custom' && plan ? { bodyPlan: { id: plan.id, version: plan.version } } : rig ? { partRig: rig } : {}
  return { ...body, mannequin: !!meta.mannequin && !!rig, ...(meta.directionSet ? { directionSet: meta.directionSet } : {}) }
}

// ── 예시 ────────────────────────────────────────────────────

export interface BodyExample {
  id: string
  label: string
  /** What the example shows. */
  note: string
  /** The plan document a user plan starts from (its `id`, `version` and `from` are set on copy). */
  plan: Raw
}

/** The six bodies M11b was checked with (design 5-1), opened in the library as user plans. */
export const BODY_EXAMPLES: readonly BodyExample[] = [
  { id: 'dragon', label: '용', note: '네발에 목 세 마디, 꼬리 다섯 마디, 날개 둘', plan: dragonExample as Raw },
  { id: 'gorilla', label: '고릴라', note: '사람형에서 팔 길이와 어깨 폭 범위를 넓힘', plan: gorillaExample as Raw },
  { id: 'fish', label: '물고기', note: '내장 물고기 틀 그대로', plan: fishV1 as Raw },
  { id: 'whale', label: '고래', note: '물고기 나무에 꼬리 판을 눕히고 몸을 길게', plan: whaleExample as Raw },
  { id: 'seal', label: '물개', note: '물고기 나무에 두 마디 앞 지느러미와 뒤 지느러미', plan: sealExample as Raw },
  { id: 'car', label: '자동차', note: '내장 탈것 틀 그대로', plan: vehicleV1 as Raw }
]

const ASSET_EXAMPLE_FEATURES: Record<string, string> = {
  dragon: '네 다리와 두 날개, 긴 목과 꼬리가 있습니다.',
  gorilla: '넓은 어깨와 주먹을 바닥에 짚을 수 있는 긴 팔이 있습니다.',
  whale: '긴 몸과 좌우로 펼쳐진 꼬리지느러미가 있습니다.',
  seal: '두 마디로 굽히는 앞지느러미와 뒤지느러미가 있습니다.'
}

export const ASSET_BODY_EXAMPLES = BODY_EXAMPLES.flatMap((example) => {
  const features = ASSET_EXAMPLE_FEATURES[example.id]
  return features ? [{ ...example, features }] : []
})
