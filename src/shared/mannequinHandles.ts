/**
 * M10a: what the 모형 editor's handles and fields turn into. A turned part becomes its angle values (clamped to the
 * template's ranges, so a drag stops at the end), and a changed fit becomes the value edits the core checks again.
 */
import { Euler, Matrix4 } from 'three'
import {
  JOINT_SHIFT, MANNEQUIN_TEMPLATES, ROOT_LABEL, ROOT_MOVE, numberText, partDef, poseKeys, poseValueProblem,
  type AngleDef, type MannequinEdit, type MannequinFit, type PartDef, type Vec3
} from './mannequin'

/** The opaque cells' box of a picture, or null for an empty one. */
export function opaqueBox(picture: { width: number; height: number; data: ArrayLike<number> }): { left: number; top: number; right: number; bottom: number } | null {
  let left = Infinity, top = Infinity, right = -1, bottom = -1
  for (let y = 0; y < picture.height; y++) {
    for (let x = 0; x < picture.width; x++) {
      if (picture.data[(y * picture.width + x) * 4 + 3] === 0) continue
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
  }
  return right < 0 ? null : { left, top, right, bottom }
}

/**
 * The angle values a rotation means for a part (`angleMatrix` read backwards): the rotation is split in the order the
 * angles apply, an axis the part does not turn about is dropped. Not clamped.
 */
export function turnValues(angles: readonly AngleDef[], side: PartDef['side'], rotation: Matrix4): Record<string, number> {
  const axes = angles.map(({ axis }) => axis)
  const order = [...axes, ...(['x', 'y', 'z'] as const).filter((axis) => !axes.includes(axis))].join('').toUpperCase()
  const euler = new Euler().setFromRotationMatrix(new Matrix4().extractRotation(rotation), order as 'XYZ')
  const out: Record<string, number> = {}
  for (const angle of angles) {
    const mirror = side === 'r' && angle.axis !== 'x' ? -1 : 1
    out[angle.name] = (euler[angle.axis] * 180) / Math.PI / (angle.sign * mirror)
  }
  return out
}

/**
 * Each angle moved by whole turns to lie within 180° of where the drag had it, so a handle pulled past a range end
 * stays at that end instead of coming round to the other side.
 */
export function followTurn(raw: Record<string, number>, previous: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [name, value] of Object.entries(raw)) {
    const last = previous[name]
    out[name] = last === undefined ? value : value + 360 * Math.round((last - value) / 360)
  }
  return out
}

/** A handle's values put into their ranges, with the first refusal text when one stopped at the end. */
export function clampTurn(fit: MannequinFit, part: string | null, raw: Record<string, number>): { rest: MannequinFit['rest']; stopped: string | null } {
  const template = MANNEQUIN_TEMPLATES[fit.template]
  const prefix = part ?? 'root'
  const rest = { ...fit.rest }
  let stopped: string | null = null
  for (const [name, value] of Object.entries(raw)) {
    const key = `${prefix}.${name}`
    const info = poseKeys(template).find((k) => k.key === key)
    if (!info) continue
    const rounded = Math.round(value)
    const clamped = Math.min(info.max, Math.max(info.min, rounded))
    if (clamped !== rounded && !stopped) stopped = poseValueProblem(template, key, rounded)
    rest[key] = clamped
  }
  return { rest, stopped }
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000

/** A joint shift moved by a handle, each axis kept within ±JOINT_SHIFT. */
export function clampShift(shift: Vec3): { shift: Vec3; stopped: boolean } {
  const c = (n: number): number => round3(Math.min(JOINT_SHIFT, Math.max(-JOINT_SHIFT, n)))
  const out = { x: c(shift.x), y: c(shift.y), z: c(shift.z) }
  return { shift: out, stopped: out.x !== round3(shift.x) || out.y !== round3(shift.y) || out.z !== round3(shift.z) }
}

/** The root moved by a handle, kept in `ROOT_MOVE`. */
export function clampRootMove(rest: MannequinFit['rest'], move: Vec3): { rest: MannequinFit['rest']; stopped: boolean } {
  const out = { ...rest }
  let stopped = false
  for (const axis of ['x', 'y', 'z'] as const) {
    const [min, max] = ROOT_MOVE[axis]
    const value = round3(move[axis])
    const clamped = Math.min(max, Math.max(min, value))
    if (clamped !== value) stopped = true
    out[`root.${axis}`] = clamped
  }
  return { rest: out, stopped }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** The edits that take `from` to `to`, field by field (a pose value, a body value, a joint shift, the view…). */
export function fitEdits(from: MannequinFit, to: MannequinFit): MannequinEdit[] {
  const edits: MannequinEdit[] = []
  for (const group of ['rest', 'body', 'joints'] as const) {
    const a = from[group] as Record<string, unknown>
    const b = to[group] as Record<string, unknown>
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      if (!same(a[key], b[key])) edits.push({ path: [group, key], before: a[key] ?? null, after: b[key] ?? null })
    }
  }
  if (!same(from.view, to.view)) edits.push({ path: ['view'], before: from.view, after: to.view })
  if (from.scale !== to.scale) edits.push({ path: ['scale'], before: from.scale, after: to.scale })
  if (!same(from.ground, to.ground)) edits.push({ path: ['ground'], before: from.ground, after: to.ground })
  return edits
}

/** History words for edits: `왼 정강이 굽히기 40°`, `배율 38 외 1개`. */
export function editWords(fit: MannequinFit, edits: MannequinEdit[]): string {
  const template = MANNEQUIN_TEMPLATES[fit.template]
  const one = (edit: MannequinEdit): string => {
    const [group, key] = edit.path
    if (group === 'rest') {
      const info = poseKeys(template).find((k) => k.key === key)
      const value = typeof edit.after === 'number' ? numberText(edit.after) : '0'
      return info ? `${info.partLabel} ${info.label} ${value}${info.unit === '°' ? '°' : ' 키'}` : `${key} ${value}`
    }
    if (group === 'body') return `${template.body.find((b) => b.id === key)?.label ?? key} ${typeof edit.after === 'number' ? numberText(edit.after) : '기본값'}`
    if (group === 'joints') return `${key ? partDef(template, key)?.label ?? key : ROOT_LABEL} 관절 위치`
    if (group === 'view') return '보는 방향'
    if (group === 'scale') return `배율 ${typeof edit.after === 'number' ? numberText(edit.after) : ''}`
    return '바닥 기준점'
  }
  if (!edits.length) return ''
  return edits.length === 1 ? one(edits[0]) : `${one(edits[0])} 외 ${edits.length - 1}개`
}
