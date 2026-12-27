import { initialArmAngles, portraitView, type ArmInitialPose, type CharacterComposition } from '../../../shared/initialPose'
/**
 * M10a 모형 stage, core side: reading the fit, value edits checked by the same rules as the editor, the first fit
 * over the 04 picture, the fitting checks and the guide PNG.
 */
import { isValueChange, type EditBundle, type ValueChange } from '../../edits'
import { asArray, asInt, asRecord, asString } from '../../../shared/json'
import { blankImage, encodePng, type Rgba } from '../../png'
import { canonicalJson } from '../../hash'
import { bodyPlan, bodyPlanFor, latestBodyPlan, type BodyPlanRef } from '../../../shared/bodyPlan'
import {
  ELEVATION_RANGE, SCALE_RANGE, bodyValueProblem, jointShiftProblem,
  numberText, poseValueProblem, type MannequinEdit, type MannequinPath, type MannequinExtra, type MannequinFit, type MannequinPose, type MannequinTemplate, type MannequinTemplateId, type Vec3
} from '../../../shared/mannequin'
import { editWords, fitToPicture, opaqueBox } from '../../../shared/mannequinHandles'
import { fitBodyToPicture, LEG_ON_PICTURE_MIN, placeOnPicture, shortBody } from '../../../shared/placeOnPicture'
import { bodyValues, guideRgba, partMask, posedModel, projectJoints, screenBounds, type PartMask } from '../../../shared/mannequinModel'
import type { PixelDocument, RigPartLayer } from './document'
import type { MethodContext } from '../../method'
import { renderPixelLayers } from './render'
import { MODEL_PART_ON_PICTURE_MIN, partCounts, plantChainFits } from './mannequinRig'
import { partLabel } from './rigNames'
import { fitPartNames } from '../../../shared/bodyWords'
import { drawPose, initialDrawPose, plantParts } from '../../../shared/drawPose'
import { wordJosa } from '../../../shared/korean'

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
export function parseMannequinFit(value: unknown, what: string, projected = false): MannequinFit {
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
    ...(raw.chinRow != null && { chinRow: asInt(raw.chinRow, `${what}.chinRow`, 0) }),
    body, joints, extras, rest,
    view: { azimuth: finite(view.azimuth, `${what}.view.azimuth`), elevation: finite(view.elevation, `${what}.view.elevation`) },
    scale: finite(raw.scale, `${what}.scale`),
    ground: (() => {
      const g = asRecord(raw.ground, `${what}.ground`)
      return { x: finite(g.x, `${what}.ground.x`), y: finite(g.y, `${what}.ground.y`) }
    })()
  }
  check(viewProblem(fit.view) ?? (projected && fit.scale > 0 && fit.scale < SCALE_RANGE[0] ? null : scaleProblem(fit.scale)))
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
    case 'chinRow': return fit.chinRow ?? null
  }
}

function afterProblem(fit: MannequinFit, path: MannequinPath, after: unknown, height: number): string | null {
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
    case 'chinRow': return after === null || (typeof after === 'number' && Number.isInteger(after) && after >= 0 && after < height) ? null : '턱 선은 그림 안의 한 줄에 놓습니다'
    case 'ground': {
      const g = after as { x?: unknown; y?: unknown } | null
      return g && typeof g === 'object' && [g.x, g.y].every((n) => typeof n === 'number' && Number.isFinite(n)) ? null : '바닥 기준점에는 x, y 숫자를 넣습니다'
    }
  }
}

const PATHS = new Set(['rest', 'body', 'joints', 'view', 'scale', 'ground', 'chinRow'])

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
    const problem = afterProblem(layer.mannequin, path, edit.after, doc.height)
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

/**
 * M50 (m50-design 2판 3번): the 모형's first draft: the plan's 그리기 자세 from the game's view, placed on the picture
 * by `placeOnPicture`. It replaces the old 자동 맞춤 (`initialFit`: 차렷, scaled over the picture's box), which hid the
 * far leg behind the near one from the side.
 */
export function drawPoseFit(ref: BodyPlanRef | MannequinTemplateId, view: MannequinFit['view'], picture: Rgba, pose: boolean | ArmInitialPose = false): MannequinFit {
  const plan = typeof ref === 'string' ? latestBodyPlan(ref) : bodyPlanFor(ref)
  if (!plan) throw new Error(`모르는 틀 ${String(ref)}`)
  const fit: MannequinFit = { template: plan.id, templateVersion: plan.version, body: {}, joints: {}, extras: [], rest: typeof pose === 'boolean' ? initialDrawPose(plan, view, pose) : initialArmAngles(plan, view, pose), view, scale: 40, ground: { x: picture.width / 2, y: picture.height } }
  return fitBodyToPicture(fit, picture)
}

/** The design request's 마네킹 picture: 96×96 cells, the model up to 80 tall and 88 wide in its 그리기 자세, each cell 8×8 px (768 px). */
export function drawPoseGuidePng(plan: MannequinTemplate, view: MannequinFit['view'], pose = drawPose(plan, view)): Buffer {
  const size = 96
  let fit: MannequinFit = { template: plan.id, templateVersion: plan.version, body: {}, joints: {}, extras: [], rest: pose, view, scale: 40, ground: { x: size / 2, y: size - 8 } }
  const b = screenBounds(fit, posedModel(fit))
  fit = { ...fit, scale: fit.scale * Math.min(80 / Math.max(1e-6, b.bottom - b.top), 88 / Math.max(1e-6, b.right - b.left)) }
  const b2 = screenBounds(fit, posedModel(fit))
  fit = { ...fit, ground: { x: fit.ground.x + size / 2 - (b2.left + b2.right) / 2, y: fit.ground.y + (size - 8) - b2.bottom } }
  return guidePng(fit, fit.rest, size, size, { joints: false, zoom: 8 })
}

/** The design request's lines that point at the attached 마네킹 picture by its file name (not reference-1: a profile's). */
export function mannequinDesignRule(file: string, composition?: CharacterComposition): string {
  return [
    `이 캐릭터는 마네킹을 바탕으로 부위로 움직입니다. ${file}의 마네킹을 자세 기준으로 삼습니다. 다른 참고 그림은 생김새만 따르고 자세는 따르지 않습니다.`,
    '- 시점과 보는 방향, 머리·몸통·팔다리의 길이 비율, 두 다리의 각도와 벌림, 무릎이 굽은 방향, 발이 닿는 바닥 줄을 마네킹에 맞춥니다.',
    '- 마네킹의 부위 색, 네모난 모양, 배경은 그림에 옮기지 않습니다. 옷, 머리카락, 장비는 마네킹 위에 입히고 팔다리가 어디 있는지 알아볼 수 있게 둡니다.',
    '- 손잡이를 자연스럽게 쥐고 장비를 쓸 수 있도록 팔의 각도와 팔꿈치가 굽는 방향을 바꿀 수 있습니다.',
    ...(composition?.face === 'absent' ? ['- 마네킹의 머리 위치를 따릅니다. 머리 모양을 유지하고 눈, 코, 입과 얼굴 무늬를 그리지 않습니다. 요청 글에 머리도 없다고 명시하면 머리를 그리지 않습니다.'] : [])
  ].join('\n')
}

export function standardDesignPoseRule(camera: 'side' | 'top-down' | 'quarter', composition?: CharacterComposition): string {
  const direction = camera === 'side' ? '정확한 옆모습입니다. 별도 방향이 없으면 오른쪽을 봅니다. 가슴이나 몸통의 정면이 드러나는 사선 시점은 쓰지 않습니다.' : '지정한 방향을 따릅니다.'
  const portrait = portraitView(composition)
  if (portrait) return portrait.direction
  return [
    '표준 자세',
    `- ${direction} 본체가 닿는 바닥 줄을 분명히 합니다.`,
    '- 두 다리로 서는 캐릭터는 지정한 시점을 유지한 채 다리를 앞뒤로 조금 벌려 가까운 쪽과 먼 쪽 다리를 알아볼 수 있게 합니다.',
    '- 손에 든 장비는 손잡이를 자연스럽게 쥐고 팔과 장비가 몸통 전체를 가리지 않게 둡니다.'
  ].join('\n')
}

/**
 * M50 「그리기 자세에서 다시」 (m50-design 2판 3번 옛 캐릭터): edits that put the model back in its plan's 그리기 자세 for
 * its own view and place it on the picture again. 체형 값 and 관절 위치 stay. The AI fit of an old 차렷 model starts from
 * here, so it does not have to spread the legs anew each time. Empty when the model is already so.
 */
export function drawPoseEdits(fit: MannequinFit, picture: Rgba): MannequinEdit[] {
  const pose = drawPose(bodyPlanFor(fit), fit.view)
  const placed = placeOnPicture({ ...fit, rest: pose }, picture)
  const edits: MannequinEdit[] = []
  for (const key of new Set([...Object.keys(fit.rest), ...Object.keys(pose)])) {
    const before = fit.rest[key] ?? null
    const after = pose[key] ?? 0
    if ((before ?? 0) !== after) edits.push({ path: ['rest', key], before, after })
  }
  if (placed.scale !== fit.scale) edits.push({ path: ['scale'], before: fit.scale, after: placed.scale })
  if (placed.ground.x !== fit.ground.x || placed.ground.y !== fit.ground.y) edits.push({ path: ['ground'], before: fit.ground, after: placed.ground })
  return edits
}

export { placeOnPicture } from '../../../shared/placeOnPicture'

export interface MannequinCheck {
  id: 'proportions' | 'overlap' | 'top' | 'bottom' | 'canvas' | 'legs-hidden' | 'legs-off' | 'legs-fit' | 'parts-off'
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
  const geometry = model.template.geometry
  const heads = new Set<number>()
  if (geometry !== 'humanoid-v1') {
    const headParts = model.template.parts.filter(({ id, kind }) => kind === 'head' || (!kind && id === 'head'))
    for (const { id } of headParts) {
      const index = mask.parts.indexOf(id)
      if (index !== -1) heads.add(index + 1)
    }
  }
  let headTop = Infinity, drawnHeadTop = Infinity
  const headColumns = new Set<number>()
  let mTop = Infinity, mBottom = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const part = mask.cells[y * width + x]
      if (!part) continue
      const px = x + left, py = y + top
      if (px < 0 || py < 0 || px >= picture.width || py >= picture.height) {
        outside++
        continue
      }
      inside++
      mTop = Math.min(mTop, py)
      mBottom = Math.max(mBottom, py)
      const onPaint = picture.data[(py * picture.width + px) * 4 + 3] > 0
      if (onPaint) onPicture++
      if (!heads.has(part)) continue
      headTop = Math.min(headTop, py)
      if (!onPaint || headColumns.has(px)) continue
      headColumns.add(px)
      // Follow the paint attached to the head in this column, ignoring isolated paint above it.
      let edge = py
      while (edge > 0 && picture.data[((edge - 1) * picture.width + px) * 4 + 3] > 0) edge--
      drawnHeadTop = Math.min(drawnHeadTop, edge)
    }
  }
  const checks: MannequinCheck[] = [canvasText(outside, inside)]
  // How much of the model lies on painted cells. The model is a thin figure under the clothes, hair and tools, so the
  // share of the picture it covers says little; the share of the model off the picture shows a wrong view or joint.
  const share = inside ? Math.round((onPicture / inside) * 100) : 0
  checks.push({ id: 'overlap', level: 'warn', ok: share >= ON_PICTURE_MIN,
    text: share >= ON_PICTURE_MIN ? `모형 칸의 ${share}%가 손질 그림 위에 있습니다`
      : `모형 칸의 ${share}%만 손질 그림 위에 있습니다. 보는 방향, 크기, 관절 위치를 확인해 주세요` })
  const box = opaqueBox(picture)
  if (box && mBottom >= 0) {
    const target = shortBody(fit, picture, box)
    if (target) {
      const { head, torso, leg } = bodyValues(model.template, fit.body)
      const height = head + torso + leg + 0.1
      const ok = Math.abs(head / height - target.head) < 0.12 && Math.abs(leg / height - target.leg) < 0.12
      checks.push({ id: 'proportions', level: 'warn', ok, text: ok ? '머리와 다리 비율이 손질 그림과 비슷합니다'
        : '머리나 다리의 길이가 그림과 다릅니다. 「손질 그림에 맞추기」로 비율을 맞춰 주세요' })
    }
    // Humanoids and models without paint overlapping the head use the top rows of the whole model and picture.
    const topDiff = geometry !== 'humanoid-v1' && Number.isFinite(drawnHeadTop) ? headTop - drawnHeadTop : mTop - box.top
    checks.push({ id: 'top', level: 'warn', ok: Math.abs(topDiff) <= 1, text: topDiff === 0 ? '머리 꼭대기가 손질 그림과 같은 줄' : `머리 꼭대기가 손질 그림보다 ${Math.abs(topDiff)}칸 ${topDiff < 0 ? '위' : '아래'}` })
    const bottomDiff = mBottom - box.bottom
    const bottom = geometry === 'parts' ? '바닥 줄' : '발 줄'
    checks.push({ id: 'bottom', level: 'warn', ok: Math.abs(bottomDiff) <= 1, text: bottomDiff === 0 ? `${bottom}이 손질 그림과 같은 줄` : `${bottom}이 손질 그림보다 ${Math.abs(bottomDiff)}칸 ${bottomDiff < 0 ? '위' : '아래'}` })
  }
  checks.push(...legChecks(fit, picture))
  return checks
}

/** W75: a plan made of parts stands on 디딤 parts, so its 다리 checks are named for them (물개의 앞 지느러미). */
const PLANT_CHECK_LABELS: Partial<Record<MannequinCheck['id'], string>> = {
  bottom: '바닥 줄', 'legs-hidden': '숨은 디딤 부위', 'legs-off': '그림 밖 디딤 부위', 'legs-fit': '디딤 부위 맞춤'
}

/** The name of a 모형 check for this 모형's plan. */
export function mannequinCheckLabel(id: MannequinCheck['id'], fit: MannequinFit): string {
  return (fitPartNames(fit) && PLANT_CHECK_LABELS[id]) || MANNEQUIN_CHECK_LABELS[id]
}

/** Labels of the 모형 checks, for the stage screen and the editor. */
export const MANNEQUIN_CHECK_LABELS: Record<MannequinCheck['id'], string> = {
  proportions: '머리와 다리 비율', canvas: '캔버스 안', overlap: '그림 위 모형', top: '머리 줄', bottom: '발 줄',
  'legs-hidden': '숨은 다리', 'legs-off': '그림 밖 다리', 'legs-fit': '다리 맞춤', 'parts-off': '어긋난 부위'
}

export { MANNEQUIN_REASON_CHECKS } from '../../../shared/mannequin'

/** Below this share of a 디딤 chain on the picture it stops confirming; below LEG_FIT_SHARE it is a notice. */
export { LEG_ON_PICTURE_MIN } from '../../../shared/placeOnPicture'
const LEG_FIT_SHARE = 70

/**
 * M50 (m50-design 2판 5번): the standing legs against the 04 picture. A leg hidden behind the other or mostly off the
 * picture stops confirming when the plan stands on two or more 디딤 parts (a fish or a vehicle only gets notices); a
 * leg 50–70% on the picture and single parts off the picture (손, 발, 꼬리, often moved by a held tool) are notices.
 */
export function legChecks(fit: MannequinFit, picture: Rgba): MannequinCheck[] {
  const counts = partCounts(fit, picture)
  const chains = plantChainFits(fit, picture, counts)
  if (!chains.length) return []
  const plan = bodyPlanFor(fit)
  const level = plantParts(plan).length >= 2 ? 'block' : 'warn'
  // A leg the plan's own 그리기 자세 also hides in this view (a seal's far flipper under the body) cannot be fitted to
  // show: it is a notice, not a block.
  const hiddenAnyway = chains.some((c) => c.hidden)
    ? new Set(plantChainFits({ ...fit, rest: drawPose(plan, fit.view) }, picture).filter((c) => c.hidden).map((c) => c.name + c.side))
    : new Set<string>()
  const unavoidable = chains.filter((c) => c.hidden && hiddenAnyway.has(c.name + c.side))
  const hidden = chains.filter((c) => c.hidden && !unavoidable.includes(c))
  const off = chains.filter((c) => !c.hidden && c.share < LEG_ON_PICTURE_MIN)
  const loose = chains.filter((c) => !c.hidden && c.share >= LEG_ON_PICTURE_MIN && c.share < LEG_FIT_SHARE)
  // W75: a plan made of parts (물개) stands on 디딤 parts it names itself, not on legs.
  const limbs = plan.geometry !== 'parts'
  const word = !limbs ? '디딤 부위' : chains.length === 2 ? '두 다리' : '다리'
  const onPicture = limbs ? '그림의 다리에' : '그림에'
  const checks: MannequinCheck[] = [
    {
      id: 'legs-hidden', level, ok: hidden.length === 0,
      text: hidden.length === 0 ? `${word}가 모두 보입니다`
        : `${hidden.map((c) => c.partner ? `${c.label}${wordJosa(c.label, '이', '가')} ${c.partner} 뒤에 숨어` : `${c.label}${wordJosa(c.label, '이', '가')} 숨어`).join(', ')} 안 보입니다. ${word}를 벌려 ${onPicture} 맞춰 주세요.`
    },
    {
      id: 'legs-off', level, ok: off.length === 0,
      text: off.length === 0 ? `${word}가 그림 위에 있습니다`
        : `${off.map((c) => `${c.label}의 ${c.share}%만`).join(', ')} 그림 위에 있습니다. 모형 ${limbs ? '다리' : '디딤 부위'}를 ${onPicture} 맞춰 주세요.`
    }
  ]
  const notes = [
    ...unavoidable.length ? [`${unavoidable.map((c) => c.label).join(', ')}${wordJosa(unavoidable.map((c) => c.label).join(', '), '은', '는')} 이 방향에서 그리기 자세로도 가려져 안 보입니다.`] : [],
    ...loose.length ? [`${loose.map((c) => `${c.label} ${c.share}%`).join(', ')}가 그림 위에 있습니다. ${limbs ? '다리' : '디딤 부위'} 각도를 확인해 주세요.`] : []
  ]
  if (notes.length) checks.push({ id: 'legs-fit', level: 'warn', ok: false, text: notes.join(' ') })
  const legParts = new Set(chains.flatMap((c) => c.parts))
  const parts = counts.mask.parts.flatMap((id, i) => {
    const share = counts.shown[i] ? Math.round((counts.on[i] / counts.shown[i]) * 100) : 100
    return !legParts.has(id) && counts.shown[i] >= 4 && share < MODEL_PART_ON_PICTURE_MIN ? [`${partLabel(id, fitPartNames(fit))} ${share}%`] : []
  })
  if (parts.length) checks.push({ id: 'parts-off', level: 'warn', ok: false, text: `그림과 어긋나는 부위: ${parts.join(', ')}. 든 물건 때문이면 그대로 둡니다.` })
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
  /** Parts to leave out. */
  without?: ReadonlySet<string>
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
  const posed = posedModel(fit, pose)
  const model = options.without ? { ...posed, parts: posed.parts.filter(({ id }) => !options.without!.has(id)) } : posed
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

/** The editor and stage show the same history, including body edits saved before the chips had names here. */
export function modelEditReason(fit: MannequinFit, edit: EditBundle): string {
  if (edit.reason.startsWith('이 캐릭터용 몸 틀 만들기: ')) return '이 캐릭터용 몸 틀 1판을 만들었습니다'
  const first = edit.changes[0]
  if (edit.author !== 'human' || !first || !isValueChange(first)) return edit.reason
  const [layers, , model, group, id] = first.path
  if (layers !== 'layers' || model !== 'mannequin' || group !== 'body' || typeof id !== 'string') return edit.reason
  const field = bodyPlanFor(fit).body.find((b) => b.id === id)
  if (!field) return edit.reason
  const after = typeof first.after === 'number' ? numberText(first.after) : '기본값'
  const more = edit.changes.length > 1 ? ` 외 ${edit.changes.length - 1}개` : ''
  if (edit.reason !== `${field.label} ${after}${more}`) return edit.reason
  return editWords(fit, [{ path: ['body', id], before: first.before, after: first.after }]) + more
}

/** The 모형 stage's picture: the first frame with the model's guide (joints marked) over it, or null without a model. */
export async function modelPreview(doc: PixelDocument, ctx: MethodContext): Promise<Rgba | null> {
  const found = mannequinLayer(doc)
  if (!found) return null
  const fit = found.layer.mannequin
  const under = await renderPixelLayers(doc, ctx, doc.frames[0].id)
  return guideImage(fit, fit.rest, doc.width, doc.height, { joints: true, under })
}

export function guidePng(fit: MannequinFit, pose: MannequinPose, width: number, height: number, options: GuideOptions): Buffer {
  return encodePng(guideImage(fit, pose, width, height, options))
}
