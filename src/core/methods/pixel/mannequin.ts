/**
 * M10a 모형 stage, core side: reading the fit, value edits checked by the same rules as the editor, the first fit
 * over the 04 picture, the fitting checks and the guide PNG.
 */
import type { ValueChange } from '../../edits'
import { asArray, asInt, asRecord, asString } from '../../json'
import { blankImage, encodePng, type Rgba } from '../../png'
import { canonicalJson } from '../../hash'
import { bodyPlan, bodyPlanFor, latestBodyPlan, type BodyPlanRef } from '../../../shared/bodyPlan'
import {
  ELEVATION_RANGE, SCALE_RANGE, bodyValueProblem, jointShiftProblem,
  numberText, poseValueProblem, type MannequinEdit, type MannequinPath, type MannequinExtra, type MannequinFit, type MannequinPose, type MannequinTemplateId, type Vec3
} from '../../../shared/mannequin'
import { fitToPicture, opaqueBox } from '../../../shared/mannequinHandles'
import { guideRgba, partMask, posedModel, projectJoints, screenBounds, type PartMask } from '../../../shared/mannequinModel'
import type { PixelDocument, RigPartLayer } from './document'
import type { MethodContext } from '../../method'
import { BODY_KINDS, renderFrame } from './render'

function finite(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${what}: 숫자가 아닙니다`)
  return value
}

function vec3(value: unknown, what: string): Vec3 {
  const raw = asRecord(value, what)
  return { x: finite(raw.x, `${what}.x`), y: finite(raw.y, `${what}.y`), z: finite(raw.z, `${what}.z`) }
}

function templateId(value: unknown, what: string): MannequinTemplateId {
  if (typeof value === 'string' && latestBodyPlan(value)) return value
  throw new Error(`${what}: 모르는 틀 ${String(value)}`)
}

/** Reads `RigPartLayer.mannequin`. Values out of the template's ranges are refused, as every input refuses them. */
export function parseMannequinFit(value: unknown, what: string): MannequinFit {
  const raw = asRecord(value, what)
  const id = templateId(raw.template, `${what}.template`)
  const templateVersion = asInt(raw.templateVersion, `${what}.templateVersion`, 1)
  // The plan of the fit's own version: a character made on v1 keeps reading v1 (design v4 2-9).
  const template = bodyPlan(id, templateVersion)
  if (!template) throw new Error(`${what}: ${templateVersion > latestBodyPlan(id)!.version ? '이 앱보다 새' : '이 앱에 없는'} 틀 판 ${templateVersion}입니다`)
  const check = (problem: string | null): void => {
    if (problem) throw new Error(`${what}: ${problem}`)
  }
  const body: Record<string, number> = {}
  for (const [id, n] of Object.entries(asRecord(raw.body, `${what}.body`))) {
    if (n === null) continue
    check(bodyValueProblem(template, id, n))
    body[id] = n as number
  }
  const joints: Record<string, Vec3> = {}
  for (const [id, shift] of Object.entries(asRecord(raw.joints, `${what}.joints`))) {
    if (shift === null) continue
    check(jointShiftProblem(template, id, shift))
    joints[id] = vec3(shift, `${what}.joints.${id}`)
  }
  const rest: MannequinPose = {}
  for (const [key, n] of Object.entries(asRecord(raw.rest, `${what}.rest`))) {
    // An undone value that was not there before leaves null at its key.
    if (n === null) continue
    check(poseValueProblem(template, key, n))
    rest[key] = n as number
  }
  const extras = asArray(raw.extras ?? [], `${what}.extras`).map((e, i): MannequinExtra => {
    const at = `${what}.extras[${i}]`
    const extra = asRecord(e, at)
    const role = extra.role === 'equip' || extra.role === 'fx' ? extra.role : null
    if (!role) throw new Error(`${at}.role: equip이나 fx입니다`)
    return { id: asString(extra.id, `${at}.id`), joint: asString(extra.joint, `${at}.joint`), size: vec3(extra.size, `${at}.size`), offset: vec3(extra.offset, `${at}.offset`), role }
  })
  const view = asRecord(raw.view, `${what}.view`)
  const fit: MannequinFit = {
    template: template.id,
    templateVersion,
    body, joints, extras, rest,
    view: { azimuth: finite(view.azimuth, `${what}.view.azimuth`), elevation: finite(view.elevation, `${what}.view.elevation`) },
    scale: finite(raw.scale, `${what}.scale`),
    ground: (() => {
      const g = asRecord(raw.ground, `${what}.ground`)
      return { x: finite(g.x, `${what}.ground.x`), y: finite(g.y, `${what}.ground.y`) }
    })()
  }
  check(viewProblem(fit.view) ?? scaleProblem(fit.scale))
  return fit
}

export function viewProblem(view: MannequinFit['view']): string | null {
  if (view.elevation < ELEVATION_RANGE[0] || view.elevation > ELEVATION_RANGE[1]) return `내려다보는 각도는 ${ELEVATION_RANGE[0]}–${ELEVATION_RANGE[1]}°입니다`
  if (view.azimuth < 0 || view.azimuth >= 360) return '방위각은 0–359°입니다'
  return null
}

export function scaleProblem(scale: number): string | null {
  return scale < SCALE_RANGE[0] || scale > SCALE_RANGE[1] ? `배율은 키 1에 ${SCALE_RANGE[0]}–${SCALE_RANGE[1]}칸입니다` : null
}

/** The 모형 layer: the rig layer that holds a model. */
export function mannequinLayer(doc: PixelDocument): { index: number; layer: RigPartLayer & { mannequin: MannequinFit } } | null {
  const index = doc.layers.findIndex((l) => l.kind === 'rig-part' && l.mannequin !== undefined)
  const layer = doc.layers[index]
  return index < 0 || layer.kind !== 'rig-part' || !layer.mannequin ? null : { index, layer: layer as RigPartLayer & { mannequin: MannequinFit } }
}

/** What one edit sets in the fit: a pose value, a body value, a joint shift, or the view, scale or ground. */
export type { MannequinEdit, MannequinPath } from '../../../shared/mannequin'

function current(fit: MannequinFit, path: MannequinPath): unknown {
  switch (path[0]) {
    case 'rest': return fit.rest[path[1]] ?? null
    case 'body': return fit.body[path[1]] ?? null
    case 'joints': return fit.joints[path[1]] ?? null
    case 'view': return fit.view
    case 'scale': return fit.scale
    case 'ground': return fit.ground
  }
}

function afterProblem(fit: MannequinFit, path: MannequinPath, after: unknown): string | null {
  const template = bodyPlanFor(fit)
  switch (path[0]) {
    case 'rest': return poseValueProblem(template, path[1], after)
    case 'body': return bodyValueProblem(template, path[1], after)
    case 'joints': return jointShiftProblem(template, path[1], after)
    case 'view': {
      const view = after as MannequinFit['view'] | null
      if (!view || typeof view !== 'object' || ![view.azimuth, view.elevation].every((n) => typeof n === 'number' && Number.isFinite(n))) return '방향에는 방위각과 내려다보는 각도를 숫자로 넣습니다'
      return viewProblem(view)
    }
    case 'scale': return typeof after === 'number' && Number.isFinite(after) ? scaleProblem(after) : '배율에는 숫자를 넣습니다'
    case 'ground': {
      const g = after as { x?: unknown; y?: unknown } | null
      return g && typeof g === 'object' && [g.x, g.y].every((n) => typeof n === 'number' && Number.isFinite(n)) ? null : '바닥 기준점에는 x, y 숫자를 넣습니다'
    }
  }
}

const PATHS = new Set(['rest', 'body', 'joints', 'view', 'scale', 'ground'])

/**
 * Value changes for edits of the model, all or nothing: every `before` must be the value now (else someone changed it
 * first), every `after` must be in its range. Handles clamp before they send; numbers and tools are refused here.
 */
export function mannequinChanges(doc: PixelDocument, edits: MannequinEdit[]): ValueChange[] {
  const found = mannequinLayer(doc)
  if (!found) throw new Error('이 작업본에는 모형이 없습니다')
  const { index, layer } = found
  const wrong: string[] = []
  const changes: ValueChange[] = []
  for (const edit of edits) {
    const path = edit.path
    if (!Array.isArray(path) || !PATHS.has(path[0]) || (['rest', 'body', 'joints'].includes(path[0]) ? typeof path[1] !== 'string' || path.length !== 2 : path.length !== 1)) {
      throw new Error('고칠 수 없는 모형 값입니다')
    }
    const now = current(layer.mannequin, path)
    if (canonicalJson(now) !== canonicalJson(edit.before ?? null)) wrong.push(`${path.join('.')}: 지금 ${canonicalJson(now)}`)
    const problem = afterProblem(layer.mannequin, path, edit.after)
    if (problem) throw new Error(problem)
    changes.push({ type: 'value', path: ['layers', index, 'mannequin', ...path], before: (now ?? null) as ValueChange['before'], after: structuredClone(edit.after) as ValueChange['after'] })
  }
  if (wrong.length) throw new Error(`모형 값이 그사이 바뀌어 아무것도 바꾸지 않았습니다: ${wrong.join(', ')}`)
  return changes
}

export { opaqueBox } from '../../../shared/mannequinHandles'

/** A new model for a picture: the plan's defaults, the game view's camera, scaled over the picture's opaque box. */
export function initialFit(ref: BodyPlanRef | MannequinTemplateId, view: MannequinFit['view'], picture: Rgba): MannequinFit {
  // An id alone (tests, the built-in plans) is its newest version; a character names its version (M11b).
  const plan = typeof ref === 'string' ? latestBodyPlan(ref) : bodyPlanFor(ref)
  if (!plan) throw new Error(`모르는 틀 ${String(ref)}`)
  const fit: MannequinFit = { template: plan.id, templateVersion: plan.version, body: {}, joints: {}, extras: [], rest: {}, view, scale: 40, ground: { x: picture.width / 2, y: picture.height } }
  const placed = fitToPicture(fit, picture)
  return placed ? { ...fit, ...placed } : fit
}

export interface MannequinCheck {
  id: 'overlap' | 'top' | 'bottom' | 'canvas'
  level: 'block' | 'warn'
  ok: boolean
  text: string
}

/** Above this many cells the outside count comes from the projected box alone (a model far bigger than any canvas). */
const MASK_LIMIT = 4_000_000

/**
 * How the rest pose lies over the 04 picture (알림), and the one check that stops confirming: the model leaves the
 * canvas. The mask is drawn over the canvas and the model's projected box together, so a model wholly off the canvas
 * still counts every cell.
 */
export function mannequinChecks(fit: MannequinFit, picture: Rgba): MannequinCheck[] {
  const model = posedModel(fit)
  const bounds = screenBounds(fit, model)
  // Cells whose centres the box reaches (the mask draws a cell when the model covers its centre).
  const box0 = { left: Math.ceil(bounds.left - 0.5), right: Math.floor(bounds.right - 0.5), top: Math.ceil(bounds.top - 0.5), bottom: Math.floor(bounds.bottom - 0.5) }
  const left = Math.min(0, box0.left), top = Math.min(0, box0.top)
  const width = Math.max(picture.width - 1, box0.right) - left + 1
  const height = Math.max(picture.height - 1, box0.bottom) - top + 1
  const canvasText = (outside: number, inside: number): MannequinCheck => ({
    id: 'canvas', level: 'block', ok: outside === 0,
    text: outside === 0 ? '모형이 캔버스 안에 있습니다'
      : inside === 0 ? '모형 전체가 캔버스 밖에 있습니다. 몸 전체 옮기기, 배율, 바닥 기준점을 고쳐 주세요'
        : `모형이 캔버스 밖으로 ${outside}칸 나갑니다. 배율이나 바닥 기준점을 고쳐 주세요`
  })
  if (!Number.isFinite(width) || !Number.isFinite(height) || width * height > MASK_LIMIT) {
    const inside = box0.right >= 0 && box0.bottom >= 0 && box0.left < picture.width && box0.top < picture.height ? 1 : 0
    return [canvasText(1, inside)]
  }
  const mask = partMask({ ...fit, ground: { x: fit.ground.x - left, y: fit.ground.y - top } }, model, width, height)
  let outside = 0, inside = 0, onPicture = 0
  let mTop = Infinity, mBottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask.cells[y * width + x]) continue
      const px = x + left, py = y + top
      if (px < 0 || py < 0 || px >= picture.width || py >= picture.height) {
        outside++
        continue
      }
      inside++
      mTop = Math.min(mTop, py)
      mBottom = Math.max(mBottom, py)
      if (picture.data[(py * picture.width + px) * 4 + 3] > 0) onPicture++
    }
  }
  const checks: MannequinCheck[] = [canvasText(outside, inside)]
  // How much of the model lies on painted cells. The model is a thin figure under the clothes, hair and tools, so the
  // share of the picture it covers says little; the share of the model off the picture shows a wrong view or joint.
  const share = inside ? Math.round((onPicture / inside) * 100) : 0
  checks.push({ id: 'overlap', level: 'warn', ok: share >= ON_PICTURE_MIN,
    text: share >= ON_PICTURE_MIN ? `모형 칸의 ${share}%가 04 그림 위에 있습니다`
      : `모형 칸의 ${share}%만 04 그림 위에 있습니다. 보는 방향, 배율, 관절 위치를 확인해 주세요` })
  const box = opaqueBox(picture)
  if (box && mBottom >= 0) {
    const topDiff = mTop - box.top
    const bottomDiff = mBottom - box.bottom
    checks.push({ id: 'top', level: 'warn', ok: Math.abs(topDiff) <= 1, text: topDiff === 0 ? '머리 꼭대기가 04와 같은 줄' : `머리 꼭대기가 04보다 ${Math.abs(topDiff)}칸 ${topDiff < 0 ? '위' : '아래'}` })
    checks.push({ id: 'bottom', level: 'warn', ok: Math.abs(bottomDiff) <= 1, text: bottomDiff === 0 ? '발 줄이 04와 같은 줄' : `발 줄이 04보다 ${Math.abs(bottomDiff)}칸 ${bottomDiff < 0 ? '위' : '아래'}` })
  }
  return checks
}

/**
 * 그림 위 모형: below this share of model cells on painted cells the check reads as a notice to look at. It measures
 * the model on the picture, not the overlap both ways: the model is a thin figure under drawn clothes, hair and tools,
 * so even a fitted model covers only about a third of the painted cells (wick 27%, mouse 36% overlap) while 75–82% of
 * its own cells lie on paint.
 */
export const ON_PICTURE_MIN = 70

export interface GuideOptions {
  joints: boolean
  zoom?: number
  /** The 04 picture under the guide (겹쳐 보기): part colours at half strength over its cells. */
  under?: Rgba
}

function overPicture(rgba: Uint8Array, mask: PartMask, picture: Rgba): void {
  for (let i = 0; i < mask.cells.length; i++) {
    const x = i % mask.width, y = Math.floor(i / mask.width)
    const p = x < picture.width && y < picture.height ? (y * picture.width + x) * 4 : -1
    const pa = p >= 0 ? picture.data[p + 3] : 0
    const ga = rgba[i * 4 + 3]
    const joint = ga > 0 && !mask.cells[i]
    if (joint) continue
    if (!ga) {
      if (pa) rgba.set(picture.data.subarray(p, p + 4), i * 4)
      continue
    }
    if (!pa) {
      rgba[i * 4 + 3] = 160
      continue
    }
    for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.round((rgba[i * 4 + c] + picture.data[p + c]) / 2)
  }
}

/** The guide of a pose: 1x canvas size, or `zoom` times larger cell by cell. */
export function guideImage(fit: MannequinFit, pose: MannequinPose, width: number, height: number, options: GuideOptions): Rgba {
  const model = posedModel(fit, pose)
  const mask: PartMask = partMask(fit, model, width, height)
  const rgba = guideRgba(mask, options.joints ? projectJoints(fit, model) : null)
  if (options.under) overPicture(rgba, mask, options.under)
  const zoom = options.zoom ?? 1
  if (zoom === 1) return { width, height, data: rgba }
  const out = blankImage(width * zoom, height * zoom)
  for (let y = 0; y < out.height; y++) {
    for (let x = 0; x < out.width; x++) {
      const from = (Math.floor(y / zoom) * width + Math.floor(x / zoom)) * 4
      out.data.set(rgba.subarray(from, from + 4), (y * out.width + x) * 4)
    }
  }
  return out
}

/** The 모형 stage's picture: the first frame with the model's guide (joints marked) over it, or null without a model. */
export async function modelPreview(doc: PixelDocument, ctx: MethodContext): Promise<Rgba | null> {
  const found = mannequinLayer(doc)
  if (!found) return null
  const fit = found.layer.mannequin
  const under = await renderFrame({ ...doc, layers: doc.layers.filter((l) => l.kind === 'pixel') }, ctx, doc.frames[0].id, BODY_KINDS)
  return guideImage(fit, fit.rest, doc.width, doc.height, { joints: true, under })
}

export function guidePng(fit: MannequinFit, pose: MannequinPose, width: number, height: number, options: GuideOptions): Buffer {
  return encodePng(guideImage(fit, pose, width, height, options))
}

/** `3칸` style for a joint shift's longest axis, for history lines. */
export function shiftText(shift: Vec3 | null): string {
  if (!shift) return '0'
  return `(${numberText(shift.x)}, ${numberText(shift.y)}, ${numberText(shift.z)})`
}

