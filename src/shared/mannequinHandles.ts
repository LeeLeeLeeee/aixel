/**
 * M10a: what the 모형 editor's handles and fields turn into. A turned part becomes its angle values (clamped to the
 * template's ranges, so a drag stops at the end), and a changed fit becomes the value edits the core checks again.
 */
import { bodyPlanFor } from './bodyPlan'
import { Vector3 } from 'three'
import { angleFrame, cameraFor, fitToBox, posedModel, screenBounds, type PosedModel } from './mannequinModel'
import {
  JOINT_SHIFT, ROOT_LABEL, ROOT_MOVE, numberText, partDef, poseKeys, poseValueProblem, rootAngles,
  type BodyValueDef, type MannequinEdit, type MannequinFit, type MannequinPose, type PartDef, type Vec3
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
 * M12c: where the body stands across: the median column of the painted cells in the box's lower half, in cell edges.
 * A book held out, a sword tip below the feet or a tail to one side is a few columns of thin cells; the legs and the
 * lower body are most of them, so the median stays on the body. A picture symmetric across gives the box's middle.
 */
export function footCenter(picture: { width: number; height: number; data: ArrayLike<number> }, box: { left: number; top: number; right: number; bottom: number; includes?(cell: number): boolean }): number {
  const columns = new Array<number>(box.right - box.left + 1).fill(0)
  let total = 0
  for (let y = Math.floor((box.top + box.bottom + 1) / 2); y <= box.bottom; y++) {
    for (let x = box.left; x <= box.right; x++) {
      const cell = y * picture.width + x
      if (box.includes ? !box.includes(cell) : picture.data[cell * 4 + 3] === 0) continue
      columns[x - box.left]++
      total++
    }
  }
  // The cell at a running count (0-based), so an even count averages the two middle cells.
  const at = (n: number): number => {
    let seen = 0
    for (let i = 0; i < columns.length; i++) {
      seen += columns[i]
      if (seen > n) return box.left + i
    }
    return box.right
  }
  return (at(Math.floor((total - 1) / 2)) + at(Math.floor(total / 2))) / 2 + 0.5
}

/**
 * 「04에 맞추기」: the scale and floor height over the picture's painted box, and across, the model's middle over the
 * body's (`footCenter`) instead of the box's. A picture symmetric across fits as before.
 */
export function fitToPicture(fit: MannequinFit, picture: { width: number; height: number; data: ArrayLike<number> }): Pick<MannequinFit, 'scale' | 'ground'> | null {
  const box = opaqueBox(picture)
  if (!box) return null
  const placed = fitToBox(fit, box)
  const across = footCenter(picture, box) - (box.left + box.right + 1) / 2
  return insideCanvas({ ...fit, ...placed, ground: { ...placed.ground, x: placed.ground.x + across } }, picture.width, picture.height)
}

/**
 * M29: the placed model kept on the canvas, so a new model never starts blocked by 「캔버스 밖」. A model wider or taller
 * than the canvas (a fish fitted by height) is made smaller about its ground point; then it is moved in from the edge it
 * passes (feet drawn near one side).
 */
export function insideCanvas(fit: MannequinFit, width: number, height: number): Pick<MannequinFit, 'scale' | 'ground'> {
  const b = screenBounds(fit, posedModel(fit))
  const k = Math.min(1, width / (b.right - b.left), height / (b.bottom - b.top))
  const scale = Math.floor(fit.scale * k * 1000) / 1000
  const s = scale / fit.scale
  const g = fit.ground
  const [left, right, top, bottom] = [g.x + (b.left - g.x) * s, g.x + (b.right - g.x) * s, g.y + (b.top - g.y) * s, g.y + (b.bottom - g.y) * s]
  const dx = left < 0 ? -left : right > width ? width - right : 0
  const dy = top < 0 ? -top : bottom > height ? height - bottom : 0
  return { scale, ground: { x: round3(g.x + dx), y: round3(g.y + dy) } }
}

/**
 * The value a ring drag gives: the ring turns one angle about its own axis by `turnDeg` (the handle's total turn since
 * the drag began), so only that value changes. With `snap` (Shift) it lands on whole 5°; it always stays in range,
 * and `stopped` says why when the range end held it.
 */
export function ringValue(fit: MannequinFit, part: string | null, name: string, start: number, turnDeg: number, snap: boolean): { rest: MannequinFit['rest']; stopped: string | null } {
  const template = bodyPlanFor(fit)
  const def = part ? partDef(template, part) : null
  const angle = (def ? def.angles : rootAngles()).find((a) => a.name === name)
  const key = `${part ?? 'root'}.${name}`
  if (!angle) return { rest: fit.rest, stopped: null }
  const mirror = def?.side === 'r' && angle.axis !== 'x' ? -1 : 1
  const raw = start + turnDeg / (angle.sign * mirror)
  const stepped = snap ? Math.round(raw / 5) * 5 : Math.round(raw)
  const value = Math.min(angle.max, Math.max(angle.min, stepped))
  return { rest: { ...fit.rest, [key]: value }, stopped: value !== stepped ? poseValueProblem(template, key, stepped) : null }
}

/** How squarely an axis must face the viewer (cosine) for its turn to read as one on the screen. */
const FACING = 0.3

export interface ScreenTurn {
  /** Where the limb points on the screen once the value has changed by `by`: degrees clockwise from up. */
  at: (by: number) => number
  /** Which way it turns as the value grows: 1 clockwise. */
  way: 1 | -1
}

/**
 * W232: how one angle shows on the screen, or null when its turn does not read as one from this view: the axis lies
 * across the view, or the limb runs along the axis so its end does not go round. Neither depends on the angle's own
 * value, so a ring keeps its kind while it is dragged. `flip`: the picture is shown mirrored.
 */
export function screenTurn(fit: MannequinFit, model: PosedModel, pose: MannequinPose, part: string | null, name: string, flip = false): ScreenTurn | null {
  const def = part ? partDef(model.template, part) : null
  const angle = (def ? def.angles : rootAngles()).find((a) => a.name === name)
  const id = part ?? model.template.parts.find((p) => !p.parent)?.id
  const world = id ? model.world.get(id) : undefined
  const tip = part ? model.parts.find((p) => p.id === part)?.tip : new Vector3(0, 1, 0)
  if (!angle || !world || !tip) return null
  const camera = cameraFor(fit.view)
  const mirror = def?.side === 'r' && angle.axis !== 'x' ? -1 : 1
  const axis = new Vector3().setFromMatrixColumn(angleFrame(fit, model, pose, part, name), 'xyz'.indexOf(angle.axis)).normalize().multiplyScalar(angle.sign * mirror)
  const limb = tip.clone().applyMatrix4(world).sub(new Vector3().setFromMatrixPosition(world)).normalize()
  const facing = axis.dot(camera.d)
  // The limb's end goes round the view line only when the axis is nearer to that line than the limb is to the axis.
  if (Math.abs(facing) < Math.max(FACING, Math.abs(axis.dot(limb)) + 0.1)) return null
  const side = flip ? -1 : 1
  return {
    at: (by) => {
      const turned = limb.clone().applyAxisAngle(axis, by * Math.PI / 180)
      return Math.atan2(turned.dot(camera.r) * side, turned.dot(camera.u)) * 180 / Math.PI
    },
    way: facing * side > 0 ? -1 : 1
  }
}

/** The change of value that turns the limb by `turned` screen degrees (clockwise +), within `min`–`max`. */
export function turnedBy({ at, way }: ScreenTurn, turned: number, min: number, max: number): number {
  const start = at(0)
  // A tilted axis turns unevenly on the screen, but always the same way and once round for once round.
  const shown = (by: number): number => by + (((way * (at(by) - start) - by) % 360 + 540) % 360 - 180)
  let [low, high] = [min, max]
  for (let i = 0; i < 24; i++) {
    const middle = (low + high) / 2
    if (shown(middle) < turned * way) low = middle
    else high = middle
  }
  return (low + high) / 2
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

/**
 * The body moved by a handle `delta` (키 units) from where it was when the drag began (`start`), kept in `ROOT_MOVE`.
 * The other values come from `base`: the 모형 editor passes the fit it shows now, the 동작 editor the drag's start pose.
 */
export function rootMove(base: MannequinPose, start: MannequinPose, delta: Vec3): { rest: MannequinPose; stopped: string | null } {
  const from = (axis: 'x' | 'y' | 'z'): number => start[`root.${axis}`] ?? 0
  const { rest, stopped } = clampRootMove(base, { x: from('x') + delta.x, y: from('y') + delta.y, z: from('z') + delta.z })
  return { rest, stopped: stopped ? '몸 전체는 옆과 앞뒤로 몸 높이의 ±2배, 바닥에서 0–2배까지 옮깁니다' : null }
}

/**
 * A part's own small move in its parent's frame (`delta`, +x outward on both sides) from where it was when the drag
 * began (`start`), each axis kept within the part's range; a value that lands on 0 is left out. Other values come from
 * `base` (see `rootMove`).
 */
export function partMove(base: MannequinPose, start: MannequinPose, def: PartDef, delta: Vec3): { rest: MannequinPose; stopped: string | null } {
  const rest = { ...base }
  let stopped = false
  for (const axis of ['x', 'y', 'z'] as const) {
    const key = `${def.id}.${axis}`
    const raw = (start[key] ?? 0) + (axis === 'x' && def.side === 'r' ? -delta.x : delta[axis])
    const value = Math.round(Math.min(def.move, Math.max(-def.move, raw)) * 1000) / 1000
    if (Math.abs(raw) > def.move + 1e-9) stopped = true
    if (value === 0) delete rest[key]
    else rest[key] = value
  }
  return { rest, stopped: stopped ? `${def.label} 위치는 몸 높이의 ±${def.move}배 안입니다` : null }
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
  if (!same(from.chinRow, to.chinRow)) edits.push({ path: ['chinRow'], before: from.chinRow ?? null, after: to.chinRow ?? null })
  return edits
}

/** M15a: 체형 steps around the plan's own value, worded by what the value measures (길이, 폭, 굵기 …). */
const BODY_WORDS: [RegExp, string, string][] = [[/폭|너비/, '좁게', '넓게'], [/굵기/, '가늘게', '굵게'], [/두께/, '얇게', '두껍게'], [/높이/, '낮게', '높게'], [/길이|몸길이/, '짧게', '길게'], [/크기/, '작게', '크게']]
export function bodySteps(b: BodyValueDef): { text: string; value: number }[] {
  const [, less, more] = BODY_WORDS.find(([re]) => re.test(b.label)) ?? [null, '작게', '크게']
  const at = (k: number): number => Math.round(Math.min(b.max, Math.max(b.min, b.value * k)) * 1000) / 1000
  const steps = [
    { text: `더 ${less}`, value: at(0.8) }, { text: less, value: at(0.9) }, { text: '기본', value: b.value },
    { text: more, value: at(1.1) }, { text: `더 ${more}`, value: at(1.2) }
  ]
  return steps.filter((step, i) => steps.findIndex((other) => other.value === step.value) === i)
}

export function bodyPercent(b: BodyValueDef, value: number): string {
  return `기본의 ${Math.round((value / b.value) * 100)}%`
}

/** History words for edits: `왼 정강이 굽히기 40°`, `배율 38 외 1개`. */
export function editWords(fit: MannequinFit, edits: MannequinEdit[]): string {
  const template = bodyPlanFor(fit)
  const one = (edit: MannequinEdit): string => {
    const [group, key] = edit.path
    if (group === 'rest') {
      const info = poseKeys(template).find((k) => k.key === key)
      const value = typeof edit.after === 'number' ? numberText(edit.after) : '0'
      return info ? `${info.partLabel} ${info.label} ${value}${info.unit === '°' ? '°' : ' 키'}` : `${key} ${value}`
    }
    if (group === 'body') {
      const field = template.body.find((b) => b.id === key)
      if (!field) return '체형 값 변경'
      const steps = bodySteps(field)
      const name = (v: unknown): string => {
        const value = typeof v === 'number' ? v : field.value
        return steps.find((step) => step.value === value)?.text ?? bodyPercent(field, value)
      }
      return `${field.label} ${name(edit.before)} → ${name(edit.after)}`
    }
    if (group === 'joints') return `${key ? partDef(template, key)?.label ?? key : ROOT_LABEL} 관절 위치`
    if (group === 'view') return '보는 방향'
    if (group === 'scale') return `배율 ${typeof edit.after === 'number' ? numberText(edit.after) : ''}`
    if (group === 'chinRow') return `턱 선 ${edit.after}줄`
    return '바닥 기준점'
  }
  if (!edits.length) return ''
  return edits.length === 1 ? one(edits[0]) : `${one(edits[0])} 외 ${edits.length - 1}개`
}
