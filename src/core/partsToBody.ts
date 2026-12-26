/**
 * M12d (design-m12d 2판 1-1, 5절): a character's confirmed 06 rig read for the body-plan rules (`shared/partsToBody`),
 * and the checks a draft plan's model gets over it: 04 위 겹침, 부위별 벗어남, 떨어진 부위, 이어진 뼈와 사슬.
 */
import { MANNEQUIN_STAGE, characterViewpoint, defaultView, otherSidePart, plainGeometry, type MannequinFit, type MannequinTemplate } from '../shared/mannequin'
import {
  BEND_WORDS, defaultChains, detachedParts, fitFromParts, lowestParts, measureParts, partDefaults, partTargets, type BodyStart, type PartsInput, type PartsPart
} from '../shared/partsToBody'
import { readBodyPlan, registerBodyPlans } from '../shared/bodyPlan'
import { exprValue } from '../shared/mannequinModel'
import type { Vec3Expr } from '../shared/mannequin'
import type { BodyPlanView } from '../shared/mannequinLibrary'
import type { AssetHandle } from './asset'
import type { BlobStore } from './blobs'
import { readCharacterElevation } from './library'
import type { PixelDocument, RigPartLayer, RigSkeleton } from './methods/pixel/document'
import { mannequinChecks, mannequinLayer, ON_PICTURE_MIN } from './methods/pixel/mannequin'
import { modelOverlap } from './methods/pixel/mannequinRig'
import { modelBoneMap } from './methods/pixel/modelPose'
import { findRigLayer } from './methods/pixel/rigChanges'
import { partLabel } from './methods/pixel/rigNames'
import { decodePng, type Rgba } from './png'
import { StageStore, type InputRef } from './stage'
import { bodyBaseDirection, directionDefaults, JOINTS, PARTS, readCharacterSpec, TOUCH } from './stages/character'
import type { BodyGameSize } from '../shared/bodySize'
import { body } from './stages/pictures'
import { readPinned, versionRef } from './stages/state'

/** What one 06 says, with the 04 picture the checks lay the model on. */
export interface PartsSource {
  input: PartsInput
  picture: Rgba
  skeleton: RigSkeleton
  /** The 06 version read. */
  parts: InputRef
  start: BodyStart
  /** W75 size 리뷰 6: the character's game size, so a plan made from its parts fits the next one the same way. */
  gameSize: BodyGameSize | null
}

/** A part name without its side: 「먼 아래팔」 → 「아래팔」 (the plan adds 왼, 오른 to a 좌우 짝). */
function plainLabel(id: string): string {
  return partLabel(id).replace(/^(먼|가까운) /, '')
}

/** The 06 rig layer as the rules read it: each body part's setup shape where the setup cut puts it. */
export async function partsInputFrom(layer: RigPartLayer, frameId: string, blobs: Pick<BlobStore, 'get'>, size: { width: number; height: number }, view: MannequinFit['view']): Promise<PartsInput> {
  const skeleton = layer.skeleton
  if (!skeleton) throw new Error('부위에 관절이 없습니다')
  const placements = layer.frames[frameId] ?? []
  const parts: PartsPart[] = []
  const kept = layer.parts.filter((p) => p.role !== 'fx')
  for (const part of kept) {
    const placement = placements.find((p) => p.partId === part.id)
    const shape = placement && layer.shapes.find((s) => s.id === placement.shapeId)
    const cells: { x: number; y: number }[] = []
    if (placement && shape) {
      const image = decodePng(await blobs.get(shape.image))
      for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) if (image.data[(y * image.width + x) * 4 + 3] > 0) cells.push({ x: placement.x + x, y: placement.y + y })
      }
    }
    const parent = part.parent && kept.some((p) => p.id === part.parent) ? part.parent : null
    parts.push({
      id: part.id, label: plainLabel(part.id), parent, joint: part.joint ?? part.id, bones: part.bones ?? [part.joint ?? part.id],
      ...(part.thickness !== undefined ? { thickness: part.thickness } : {}), cells
    })
  }
  return { width: size.width, height: size.height, skeleton, parts, view }
}

/** The camera the character's 모형 uses, or would use (mannequinDraft): the game view and its last height angle. */
export async function characterView(asset: AssetHandle): Promise<MannequinFit['view']> {
  if (asset.meta.mannequin) {
    const stage = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    const doc = (await stage.readDraft().catch(() => null))?.document ?? (await stage.latestVersion())?.document
    const fit = doc && mannequinLayer(doc)?.layer.mannequin
    if (fit) return { ...fit.view }
  }
  return initialCharacterView(asset)
}

export async function initialCharacterView(asset: AssetHandle, touch?: PixelDocument): Promise<MannequinFit['view']> {
  const { camera } = characterViewpoint(await directionDefaults(asset), asset.meta)
  const picture = touch ?? (await new StageStore<PixelDocument>(asset, TOUCH).latestVersion())?.document
  const view = defaultView(camera, await bodyBaseDirection(asset, picture))
  // W166: the game's angle is for its characters seen from above; one drawn from the side is seen level in any game.
  if (camera === 'side') return view
  const gameId = asset.meta.profile?.gameId
  const picked = gameId ? await readCharacterElevation(asset.lib, gameId) : null
  return picked === null ? view : { ...view, elevation: picked }
}

/** 2판 2-12: the words `partsSourceProblem` gives a character whose 05 was jointed from the 모형. */
export const FROM_MODEL_WHY = '이 캐릭터는 모형에서 관절을 채웠습니다. 모형 단계의 「모형 맞추기」에서 「이 캐릭터용 몸 틀 만들기」를 눌러 주세요'

/** Why 「부위로 몸 틀 초안 만들기」 cannot start for this character now, or null (design 1-1). */
export async function partsSourceProblem(asset: AssetHandle): Promise<string | null> {
  const { meta } = asset
  if (meta.kind !== 'character' || meta.method !== 'pixel' || !meta.partRig) return '부위로 움직이는 픽셀 캐릭터만 부위로 몸 틀을 만듭니다'
  const rig = await new StageStore<PixelDocument>(asset, PARTS).latestVersion()
  if (!rig) return '부위를 확정하면 만들 수 있습니다'
  const joints = rig.inputs.find((input) => input.stageId === JOINTS)
  const pinned = joints && (await readPinned(asset, joints)).inputs.some((input) => input.stageId === MANNEQUIN_STAGE)
  // M13e: the 모형 editor's 「이 캐릭터용 몸 틀 만들기」 is on for these (planView), so the words name it.
  if (pinned) return FROM_MODEL_WHY
  if (!findRigLayer(rig.document)?.skeleton) return '부위에 관절이 없습니다'
  return null
}

export async function readPartsSource(asset: AssetHandle): Promise<PartsSource> {
  const problem = await partsSourceProblem(asset)
  if (problem) throw new Error(problem)
  const rig = (await new StageStore<PixelDocument>(asset, PARTS).latestVersion())!
  const layer = findRigLayer(rig.document)!
  const joints = rig.inputs.find((input) => input.stageId === JOINTS)
  const touchRef = joints && (await readPinned(asset, joints)).inputs.find((input) => input.stageId === TOUCH)
  const touch = touchRef ? await readPinned(asset, touchRef) : await new StageStore<PixelDocument>(asset, TOUCH).latestVersion()
  if (!touch) throw new Error('손질을 먼저 확정해 주세요')
  const picture = await body(asset, touch.document)
  const input = await partsInputFrom(layer, rig.document.frames[0].id, asset.blobs, { width: rig.document.width, height: rig.document.height }, await characterView(asset))
  const partRig = asset.meta.partRig
  const start: BodyStart = partRig === 'biped' ? { template: 'humanoid' } : partRig === 'quadruped' ? { template: 'quadruped' } : null
  const size = (await readCharacterSpec(asset)).defaults.bodySize
  const gameSize = size ? { measure: size.measure, times: size.times } : null
  return { input, picture, skeleton: layer.skeleton!, parts: versionRef(asset, rig), start, gameSize }
}

export interface PartsDraftCheck {
  id: 'overlap' | 'partsOff' | 'detached' | 'bones' | 'chains'
  ok: boolean
  text: string
}

export interface PartsDraftReport {
  checks: PartsDraftCheck[]
  /** One line for the 06 card (design 1-3 2번). */
  summary: string
}

/**
 * The checks of design 5절 1–3 on a draft plan's model (the plan registered under `fit.template`): 04 위 겹침 70%,
 * every part half on the picture, no child joint off its parent, every 06 part's bones and every 05 IK chain met.
 */
export function partsDraftReport(plan: MannequinTemplate, fit: MannequinFit, source: Pick<PartsSource, 'input' | 'picture' | 'skeleton'>): PartsDraftReport {
  const checks: PartsDraftCheck[] = []
  const overlap = mannequinChecks(fit, source.picture).find((c) => c.id === 'overlap')
  const share = Number(/(\d+)%/.exec(overlap?.text ?? '')?.[1] ?? 0)
  checks.push({ id: 'overlap', ok: share >= ON_PICTURE_MIN, text: overlap?.text ?? '모형이 손질 그림 위에 없습니다' })
  const off = modelOverlap(fit, source.picture).off
  checks.push({ id: 'partsOff', ok: off.length === 0, text: off.length ? `손질 그림 위에 절반이 안 놓인 부위 ${off.length}개: ${off.map((p) => `${p.label} ${p.share}%`).join(', ')}` : '부위마다 절반 넘게 손질 그림 위에 있습니다' })
  const detached = detachedParts(fit, plan)
  checks.push({ id: 'detached', ok: detached.length === 0, text: detached.length ? `부모에서 떨어진 부위 ${detached.length}개: ${detached.map((p) => `${p.label} ${p.cells}칸`).join(', ')}` : '떨어진 부위가 없습니다' })
  const map = modelBoneMap(source.skeleton, fit)
  const unmet = source.input.parts.filter((p) => !p.bones.some((bone) => map.has(bone)))
  const total = source.input.parts.length
  checks.push({ id: 'bones', ok: unmet.length === 0, text: unmet.length ? `몸 틀 부위에 이어지지 않은 부위 ${unmet.length}개: ${unmet.map((p) => p.label).join(', ')}` : `부위 ${total}개가 모두 몸 틀 부위에 이어집니다` })
  const chains = Object.entries(source.skeleton.ik).filter(([, chain]) => {
    const [a, b] = chain.bones.map((bone) => map.get(bone))
    return !a || !b || !Object.values(plan.chains).some(([up, lo]) => up === a && lo === b)
  }).map(([name]) => name)
  checks.push({ id: 'chains', ok: chains.length === 0, text: chains.length ? `몸 틀에 같은 두 마디 사슬이 없는 05 IK 사슬: ${chains.map((name) => plainLabel(name) || name).join(', ')}` : '05 IK 사슬마다 같은 두 마디 사슬이 있습니다' })
  const contacts = Object.keys(plan.contactWays ?? {}).length || plan.contacts.length
  const chainCount = plan.chainKinds?.length ?? Object.keys(plan.chains).length
  const summary = `초안: 부위 ${plan.parts.length}개, 사슬 ${chainCount}개, 닿는 곳 ${contacts}개 · 모형 칸 ${share}%가 손질 그림 위 · 떨어진 부위 ${detached.length}개 · 이어진 부위 ${total - unmet.length}/${total}`
  return { checks, summary }
}

/** One colour per 06 part (body_read_parts' picture; the list names them in the same order). */
export const COLOURS: [number, number, number][] = [
  [230, 25, 75], [60, 180, 75], [255, 225, 25], [0, 130, 200], [245, 130, 48], [145, 30, 180], [70, 240, 240], [240, 50, 230],
  [210, 245, 60], [250, 190, 190], [0, 128, 128], [170, 110, 40], [128, 0, 0], [128, 128, 0], [0, 0, 128], [128, 128, 128]
]

const colourName = (i: number): string => `rgb(${COLOURS[i % COLOURS.length].join(',')})`
const cell = (p: { x: number; y: number }): string => `(${p.x},${p.y})`
const n3 = (n: number): string => String(Math.round(n * 1000) / 1000)

/** body_read_parts' text: what the rules read from 06 and what they choose when the AI leaves a value out. */
export function partsText(view: Pick<BodyPlanView, 'id' | 'hash' | 'document'>, source: PartsSource): string[] {
  const measured = measureParts(source.input)
  const chains = defaultChains(source.input, measured)
  const defaults = partDefaults(measured, chains, lowestParts(measured))
  const lines = [
    `몸 틀 「${String(view.document.label)}」(${view.id}) · 문서 해시(baseHash): ${view.hash} · ${source.start ? `틀에서 시작: ${source.start.template}` : '빈 몸에서 시작'}`,
    `06 ${source.parts.version}판, 캔버스 ${source.input.width}×${source.input.height}, 1키 = ${n3(measured.unit)}칸, 보는 방향 방위각 ${source.input.view.azimuth}° 높이각 ${source.input.view.elevation}°`,
    '06 부위(그림 색은 이 순서). 길이와 굵기는 키 단위, 몸 틀 id의 near/far는 l로 읽습니다:'
  ]
  measured.parts.forEach((m) => {
    const i = source.input.parts.findIndex((p) => p.id === m.id)
    const d = defaults[m.planId]
    const rule = d ? ` · 규칙 기본값: 뻗는 쪽 ${d.reach}, 관절 ${d.kind}${d.bend ? ` ${BEND_WORDS[d.bend]} 굽힘` : ''}, 모양 ${d.shape}, 깊이 ${d.depth}` : ''
    lines.push(`- ${m.id} → ${m.planId} 「${m.label}」 색 ${colourName(i)} · 부모 ${m.planParent ?? '없음(맨 위)'} · 관절 ${cell(m.joint)} 끝 ${cell(m.tip)} · 길이 ${n3(m.length)} 굵기 ${n3(m.thick)}${m.lowest ? ' · 맨 아랫줄' : ''}${m.side ? ` · ${m.side}` : ''}${rule}`)
  })
  lines.push(`규칙 사슬: ${chains.map((c) => `${c.name}(${c.kind}: ${c.parts.join(', ')})`).join(' · ') || '없음'}`)
  lines.push(`규칙 닿는 곳(맨 아랫줄): ${lowestParts(measured).join(', ') || '없음'}`)
  if (source.start) {
    const template = readBodyPlan(view.document, '작업본')
    const own = new Set(template.parts.map((p) => p.id))
    lines.push(`틀에 없어 더할 부위: ${measured.order.filter((id) => !own.has(id)).join(', ') || '없음'}`)
    lines.push('틀에서 시작: body_propose의 parts는 틀에 없어 더할 부위만 고릅니다. 틀 부위의 치수, 사슬, 닿는 곳, 뻗는 쪽, 붙는 자리, 깊이는 body_edit로 고칩니다.')
  }
  lines.push(sizeLine(view.document))
  return lines
}

/**
 * The draft's size multipliers as written (D5: the AI could not tell what the rules had set before changing one), and
 * where each part reaches and sits now (body_edit `place` turns and moves them).
 */
export function sizeLine(document: Record<string, unknown>): string {
  const parts = Array.isArray(document.parts) ? document.parts as { id?: unknown; size?: { length?: unknown; thick?: unknown } }[] : []
  const sized = parts.filter((p) => p.size).map((p) => `${String(p.id)} 길이 ${n3(Number(p.size!.length ?? 1))} 굵기 ${n3(Number(p.size!.thick ?? 1))}`)
  return [`지금 치수 배율(적지 않은 부위는 1): ${sized.join(', ') || '모두 1'}`, placeLine(document)].filter(Boolean).join('\n')
}

/** Each written part's tip direction (x 옆, y 위, z 앞; a 좌우 짝은 왼쪽) and its joint along its parent (0 관절 – 1 끝). */
function placeLine(document: Record<string, unknown>): string {
  if (plainGeometry(document.geometry) !== 'parts' || !Array.isArray(document.parts)) return ''
  const parts = document.parts as { id: string; parent?: string | null; tip: Vec3Expr; joint: Vec3Expr }[]
  const values = Object.fromEntries((Array.isArray(document.body) ? document.body as { id: string; value: number }[] : []).map((b) => [b.id, b.value]))
  const at = (e: Vec3Expr): number[] => [exprValue(e.x, values), exprValue(e.y, values), exprValue(e.z, values)]
  const r2 = (n: number): string => String(Math.round(n * 100) / 100)
  const lines = parts.map((p) => {
    const tip = at(p.tip)
    const n = Math.hypot(...tip) || 1
    const parent = parts.find((q) => q.id === p.parent)
    const pt = parent ? at(parent.tip) : null
    const len2 = pt ? pt.reduce((a, c) => a + c * c, 0) : 0
    const along = pt && len2 > 1e-12 ? at(p.joint).reduce((a, c, i) => a + c * pt[i], 0) / len2 : null
    return `${p.id} (${tip.map((c) => r2(c / n)).join(',')})${along === null ? '' : ` 붙는 자리 ${r2(along)}`}`
  })
  return `지금 뻗는 쪽(x 옆, y 위, z 앞, 좌우 짝은 왼쪽)과 붙는 자리(부모 관절 0 – 끝 1): ${lines.join(', ')}`
}


/** 한쪽만 그려짐: plan pairs of which 06 shows one side (the hidden one takes the drawn one's angles). */
function oneSide(plan: MannequinTemplate, source: Pick<PartsSource, 'input'>): string[] {
  const targets = partTargets(measureParts(source.input), source.input.view, plan)
  return plan.parts.filter((p) => p.side === 'l').flatMap((p) => {
    const other = otherSidePart(plan.parts, p)
    return other && targets.has(p.id) !== targets.has(other) ? [p.id] : []
  })
}

/** The model fit of a plan (registered under its id) over this 06: 보는 방향, 배율, 바닥, 기준 자세 (design 1-4의 3). */
export function partsFit(plan: MannequinTemplate, source: Pick<PartsSource, 'input'>): MannequinFit {
  return fitFromParts(plan, source.input, oneSide(plan, source))
}

/** A 몸 틀 draft as the window reads it (`~draft-<id>`), registered so its model can be posed. */
export function draftPlan(view: Pick<BodyPlanView, 'id' | 'document'>): MannequinTemplate {
  const plan = readBodyPlan({ ...view.document, id: `~draft-${view.id}`, version: 1 }, '작업본')
  registerBodyPlans([plan])
  return plan
}
