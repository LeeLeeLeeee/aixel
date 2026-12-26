/**
 * W99 k4 동작 ②안 (pxdesign 「동작 ②안과 작업 화면」): a new motion is planned by the AI first (`motionPlan` run, no
 * picture), the plan is edited in the cut row, and 「그림 만들기」 draws one sheet from a frozen copy of the plan. The
 * sheet goes through the shared pixel step (`PicturePixels`, injected by main) and its cuts become the draft's cuts.
 * The old drawn path (pose pictures, their fitting, the 70% overlap note) is not used here.
 */
import { join } from 'node:path'
import { HELD_ARM_WORDS } from '../../shared/heldArm'
import { DIRECTION_AZIMUTH, MANNEQUIN_STAGE, type MannequinFit } from '../../shared/mannequin'
import type { MotionPose } from '../../shared/motions'
import {
  newPlanCutId, planKeys, PLAN_FOOT_WORDS, type AiMotionPlan, type AiPlanCut, type AiPlanLimits, type PlanCheck, type PlanPose
} from '../../shared/motionPlan'
import { DIRECTIONS_STAGE, type Direction } from '../../shared/rig'
import type { StageTarget } from '../../shared/stages'
import { type AssetHandle } from '../asset'
import { isValueChange, type EditChange, type ValueChange } from '../edits'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import type { JsonValue } from '../../shared/json'
import type { PixelDocument } from '../methods/pixel/document'
import { mannequinLayer } from '../methods/pixel/mannequin'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { type Rgba } from '../png'
import { readRuleFile } from '../ruleFile'
import { documentHash, StageStore, type DraftFile, type InputRef } from '../stage'
import { characterModel } from './modelOffer'
import { drawnSupport, type FootRecord, turnedWalk, walkMask, walkName, walkNotes } from './walkChecks'
import { heldArmOf } from './heldArm'
import { REWALK_REASON } from './motionPolishState'
import { latestReference, motionContext, motionReferenceImage, producerPath, readMotion, settingsPath, type MotionSettings } from './motions'
import physics from '../../../resources/rules/motionPhysics.json'
import { drawPoses, poseFrames, poseHeights } from './poseSheet'
import { rigLayer } from './rigStages'
import { graphLock, readPinned } from './state'


/** A plan motion's check of one cut: `block` stops confirming (누락, 잘림, 크기, 등록 밖 색), `note` is for a person to look at. */
export type { PlanCheck }

export interface PlanRules extends AiPlanLimits {
  generationLimit: number
  /** How far (cells) a cut's height may differ from the 기준 그림's before it is noted. */
  heightTolerance: number
  /** How far (cells) a grounded cut's lowest painted row may be from the 기준's floor row before it is noted. */
  footTolerance: number
}

const RULE_KEYS = ['generationLimit', 'maxCuts', 'minMs', 'maxMs', 'maxPoseText', 'heightTolerance', 'footTolerance'] as const

export function readPlanRules(resourceRoot: string): PlanRules {
  const file = readRuleFile(resourceRoot, 'motionPlan.json', '동작 계획 규칙')
  if ('error' in file) throw new Error(file.error)
  let raw: unknown
  try { raw = JSON.parse(file.text) } catch { raw = null }
  const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null
  if (!record || record.generationLimit === 0 || RULE_KEYS.some((key) => typeof record[key] !== 'number' || !Number.isInteger(record[key]) || (record[key] as number) < 0) ||
      (record.maxCuts as number) < 1 || (record.minMs as number) > (record.maxMs as number)) {
    throw new Error('동작 계획 규칙 파일의 형식이 올바르지 않습니다.')
  }
  return Object.fromEntries(RULE_KEYS.map((key) => [key, record[key]])) as unknown as PlanRules
}

/** The plan with the draft's own cut times (the editor may change a frame's time; the plan reads it from there). */
export function planWithDraftTimes(plan: AiMotionPlan, document: PixelDocument | null): AiMotionPlan {
  if (!document) return plan
  const own = new Map(document.frames.map(({ id, durationMs }) => [id, durationMs]))
  return { ...plan, cuts: plan.cuts.map((cut) => ({ ...cut, durationMs: own.get(cut.cutId) ?? cut.durationMs })) }
}

export const isPlanned = (settings: Pick<MotionSettings, 'aiPlan'>): boolean => !!settings.aiPlan
export const planRows = (cuts: readonly AiPlanCut[]): MotionPose[] => cuts.map(({ poseText, durationMs }) => ({ pose: poseText, durationMs, x: 0, y: 0 }))
export const planChecksPath = (stage: StageStore<PixelDocument>): string => join(stage.dir, 'plan-checks.json')

/** Sheet columns and rows for `count` cuts (as square as it goes, like the old draw sheet). `full`: of the grids no wider than two to one, the one with the fewest empty cells. */
export function sheetLayout(count: number, full = false): { columns: number; rows: number } {
  let columns = Math.max(1, Math.ceil(Math.sqrt(count)))
  const rowsOf = (wide: number): number => Math.max(1, Math.ceil(count / wide))
  if (full) for (let wide = columns + 1; wide <= 2 * rowsOf(wide); wide++) if (wide * rowsOf(wide) < columns * rowsOf(columns)) columns = wide
  return { columns, rows: rowsOf(columns) }
}

/**
 * The arm the person set to hold the character's item (「잡는 팔」), as a line of the plan and sheet requests, or null
 * when no arm holds anything. Read from the confirmed 부위 like the 기본 동작 do; a character without one keeps the
 * person's own choice.
 */
export async function heldArmLine(asset: AssetHandle): Promise<string | null> {
  const parts = await latestReference(asset, 'rig')
  const layer = parts ? rigLayer(parts.document) : undefined
  const held = layer?.skeleton ? await heldArmOf(asset, layer) : asset.meta.heldArm ? { arm: asset.meta.heldArm, item: null } : null
  if (!held || held.arm === 'none') return null
  // W142: an arm only picked for the game's items holds nothing yet; told that it does, the AI put the hip pouch in it.
  return held.item ? `잡는 팔: ${HELD_ARM_WORDS[held.arm]} · ${held.item} (이 팔은 컷마다 물건을 쥔 채로 둡니다)`
    : `잡는 팔: ${HELD_ARM_WORDS[held.arm]} (기준 그림에서 이 손에 쥔 물건이 있으면 모든 컷에서 이 손에 쥐고, 없으면 빈손으로 둡니다)`
}

/** The cuts sent by a person, checked for shape only (a plan with problems is kept: the cut row says them). */
function cleanCuts(raw: unknown, before: readonly AiPlanCut[], limits: AiPlanLimits): AiPlanCut[] {
  if (!Array.isArray(raw) || raw.length > limits.maxCuts * 4) throw new Error('계획 컷 목록을 읽지 못했습니다')
  const seen = new Set<string>()
  const known = new Set(before.map(({ cutId }) => cutId))
  return raw.map((item: unknown) => {
    const cut = item && typeof item === 'object' ? item as Record<string, unknown> : {}
    const id = typeof cut.cutId === 'string' && (known.has(cut.cutId) || /^p[0-9a-z]{6}$/.test(cut.cutId)) ? cut.cutId : newPlanCutId([...seen, ...known])
    if (seen.has(id)) throw new Error('같은 컷이 두 번 있습니다')
    seen.add(id)
    if (typeof cut.durationMs !== 'number' || !Number.isFinite(cut.durationMs) || typeof cut.poseText !== 'string' || typeof cut.grounded !== 'boolean') {
      throw new Error('계획 컷마다 시간·자세 글·디딤이 필요합니다')
    }
    const poseKey = before.find((old) => old.cutId === id)?.poseKey
    const foot = cut.grounded && (cut.supportFoot === 'left' || cut.supportFoot === 'right') ? cut.supportFoot : undefined
    return { cutId: id, durationMs: cut.durationMs, poseText: cut.poseText.slice(0, limits.maxPoseText * 2), grounded: cut.grounded, ...(foot && { supportFoot: foot }), ...(poseKey && { poseKey }) }
  })
}

/**
 * The draft's frames, tags and cels following the plan: kept cuts keep their pictures, new ones start empty. `times`:
 * `plan` puts the plan's times on the frames (the cut row's edit), `draft` keeps the frames' own (a result taken).
 */
export function draftForPlan(document: PixelDocument, cuts: readonly AiPlanCut[], name: string, loop: boolean, times: 'plan' | 'draft' = 'plan'): PixelDocument {
  const next = structuredClone(document)
  const ids = new Set(cuts.map(({ cutId }) => cutId))
  const own = new Map(document.frames.map(({ id, durationMs }) => [id, durationMs]))
  next.frames = cuts.map(({ cutId, durationMs }) => ({ id: cutId, durationMs: times === 'draft' ? own.get(cutId) ?? durationMs : durationMs }))
  for (const layer of next.layers) {
    if (layer.kind === 'pixel') layer.cels = Object.fromEntries(Object.entries(layer.cels).filter(([id]) => ids.has(id)))
  }
  next.tags = cuts.length ? [{ name, from: cuts[0].cutId, to: cuts.at(-1)!.cutId, direction: 'forward', repeat: loop ? 0 : 1 }] : []
  return next
}

function documentChanges(before: PixelDocument, after: PixelDocument): ValueChange[] {
  const changes: ValueChange[] = []
  const value = (path: (string | number)[], a: unknown, b: unknown): void => {
    if (JSON.stringify(a) !== JSON.stringify(b)) changes.push({ type: 'value', path, before: a as JsonValue, after: b as JsonValue })
  }
  value(['frames'], before.frames, after.frames)
  value(['tags'], before.tags, after.tags)
  before.layers.forEach((layer, i) => {
    const other = after.layers[i]
    if (layer.kind === 'pixel' && other?.kind === 'pixel') value(['layers', i, 'cels'], layer.cels, other.cels)
  })
  return changes
}

/**
 * The cut row's edits (time, words, footing, add, delete, order). Kept as they are, problems included. With a draft,
 * every edit is one undoable step of the draft (its frames follow; words and footing change the plan only), so undo
 * goes back one edit at a time and never takes a later one with it.
 */
export async function savePlannedCuts(target: StageTarget, raw: unknown, limits: AiPlanLimits, times: 'plan' | 'draft' = 'plan'): Promise<void> {
  const { asset, stage: motionStage } = await motionContext(target)
  await graphLock(asset, async () => {
    const settings = await readMotion(motionStage)
    if (!settings.aiPlan || settings.aiPlan.state !== 'ready') throw new Error('고칠 AI 계획이 없습니다')
    const draft = await motionStage.hasDraft() ? await motionStage.readDraft() : null
    const edited = cleanCuts(raw, settings.aiPlan.cuts, limits)
    // After drawing the editor owns the times. Its latest drag may not have reached the plan row yet.
    const cuts = draft && times === 'draft' ? planWithDraftTimes({ ...settings.aiPlan, cuts: edited }, draft.document).cuts : edited
    if (settings.aiPlan.pose && JSON.stringify(cuts.map(({ cutId }) => cutId)) !== JSON.stringify(settings.aiPlan.cuts.map(({ cutId }) => cutId))) {
      throw new Error('컷 수와 순서는 자세 화면에서 바꿔 주세요.')
    }
    const ids = new Set(cuts.map(({ cutId }) => cutId))
    const drawn = settings.aiPlan.drawn && Object.fromEntries(Object.entries(settings.aiPlan.drawn).filter(([id]) => ids.has(id)))
    const handKept = settings.aiPlan.handKept?.filter((id) => ids.has(id))
    const next: MotionSettings = {
      ...settings, request: { ...settings.request, frameCount: cuts.length }, plan: { kind: 'draw', rows: planRows(cuts) },
      aiPlan: { ...settings.aiPlan, cuts, ...(drawn && { drawn }), ...(handKept && { handKept }) }
    }
    await savePlan(motionStage, settings, next, PLAN_EDIT)
  })
}

const PLAN_EDIT = '동작 계획 고침'
export const POSE_EDIT = '자세 확정'
export const WIDEN_EDIT = '캔버스 넓힘'
/** Edits of the plan, not of a picture. */
const PLAN_EDITS: readonly (string | undefined)[] = [PLAN_EDIT, POSE_EDIT, WIDEN_EDIT]

/** Writes a plan as one undoable step of the draft, whose frames follow it, or alone before anything is drawn. */
export async function savePlan(stage: StageStore<PixelDocument>, before: MotionSettings | null, next: MotionSettings, reason: string): Promise<void> {
  if (JSON.stringify(next) === JSON.stringify(before)) return
  if (!before || !await stage.hasDraft()) {
    await writeJsonAtomic(settingsPath(stage), next as unknown as JsonValue)
    return
  }
  const { document } = await stage.readDraft()
  const changes: EditChange[] = documentChanges(document, draftForPlan(document, next.aiPlan!.cuts, next.request.name, next.request.loop))
  await stage.saveEdit({
    author: 'human', reason, baseHash: documentHash(document), changes,
    linked: [{ name: 'motion.json', after: next as unknown as JsonValue }]
  })
}

/** The 기준 그림's painted height and lowest row, the scale the plan's cuts are held to. */
export function paintedBox(image: Rgba): { top: number; bottom: number; left: number; right: number } | null {
  let top = -1, bottom = -1, left = image.width, right = -1
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (!image.data[(y * image.width + x) * 4 + 3]) continue
      if (top < 0) top = y
      bottom = y
      left = Math.min(left, x)
      right = Math.max(right, x)
    }
  }
  return top < 0 ? null : { top, bottom, left, right }
}

/** A 기준 그림's floor: the row its feet stand on, and whether it was only guessed from its lowest painted row. */
export interface PlanGround { row: number; guessed: boolean }

/** 06/08 keep their pinned skeleton's floor. Only a plain picture uses the model as a fallback. */
export function groundRow(doc: PixelDocument, picture: Rgba, fit: Pick<MannequinFit, 'ground'> | null): PlanGround | null {
  const inside = (y: number | undefined): y is number => y !== undefined && Number.isInteger(y) && y >= 0 && y < doc.height
  const rig = doc.layers.find((layer) => layer.kind === 'rig-part' && layer.parts.length > 0)
  const bone = rig?.kind === 'rig-part' ? rig.skeleton?.groundY : undefined
  const floor = fit ? Math.ceil(fit.ground.y) - 1 : undefined
  if (inside(bone)) return { row: bone, guessed: false }
  if (inside(floor)) return { row: floor, guessed: false }
  const box = paintedBox(picture)
  return box ? { row: box.bottom, guessed: true } : null
}

/** `groundRow` of the 기준 판 `source` (a 04 one reads the character's confirmed 모형 for its floor point). */
export async function planGround(asset: AssetHandle, source: PixelDocument, picture?: Rgba, dir?: Direction, pose?: PlanPose): Promise<PlanGround | null> {
  if (pose) return { row: pose.floor, guessed: false }
  // W126: 07 placed the direction's picture on this row.
  const placed = dir && source.directions?.placements?.[dir]
  if (placed) return { row: placed.target.bottom - 1, guessed: false }
  const plain = !source.layers.some((layer) => layer.kind === 'rig-part')
  const model = plain && !dir && asset.meta.mannequin ? await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion() : null
  const fit = model ? mannequinLayer(model.document)?.layer.mannequin ?? null : null
  return groundRow(source, picture ?? await motionReferenceImage(asset, source, dir), fit)
}

/**
 * W99 k4: the foot row a planned motion is sent with (asset.json `motions[name].directionGroundY`, the field the game's
 * layout already keeps per sheet): the 기준 판's foot row its cuts' feet were placed on (the pixel step's `groundY`).
 * A planned motion has no checked hand or part points, so only this row goes along; other motions send none.
 */
export async function plannedGroundY(asset: AssetHandle, settings: MotionSettings, version: { inputs: readonly InputRef[]; document: PixelDocument }): Promise<number | undefined> {
  if (!settings.aiPlan || !version.inputs[0]) return undefined
  const y = (await planGround(asset, (await readPinned(asset, version.inputs[0])).document, undefined, settings.dir, settings.aiPlan.pose))?.row
  return y !== undefined && y < version.document.height ? y : undefined
}

/**
 * Each sent cut's neighbours in the plan (a loop's last and first are neighbours): `sent` when it goes in the same
 * sheet (the step's own result is its neighbour), the cut id when it does not, null when there is none.
 */
export function planNeighbours(plan: AiMotionPlan, send: readonly string[], loop: boolean): Record<string, { before: string | null | 'sent'; after: string | null | 'sent' }> {
  const ids = plan.cuts.map(({ cutId }) => cutId)
  const at = (i: number): string | null => {
    const k = loop ? (i + ids.length) % ids.length : i
    return k >= 0 && k < ids.length ? ids[k] : null
  }
  const side = (id: string | null, self: string): string | null | 'sent' => id === null || id === self ? null : send.includes(id) ? 'sent' : id
  return Object.fromEntries(send.map((id) => {
    const i = ids.indexOf(id)
    return [id, { before: side(at(i - 1), id), after: side(at(i + 1), id) }]
  }))
}

export const PLAN_RESULT_TEXT = {
  missing: '누락 · 그려지지 않음', size: '크기 규격 오류 · 편집 메뉴의 「고른 컷만 다시 요청」으로 이 컷을 다시 그려 주세요', palette: (n: number) => `등록 밖 색 ${n}칸`, clipped: (n: number) => `잘림 ${n}칸`,
  over: ([wide, tall]: [number, number]) => `잘림 · 캔버스보다 ${[wide && `가로 ${wide}칸`, tall && `세로 ${tall}칸`].filter(Boolean).join(', ')} 넘침 · ${tall ? '무기나 몸이 캔버스 안에 들어오게 다시 그려 주세요' : '「캔버스 넓히기」를 누르거나 이 컷을 다시 그려 주세요'}`,
  joined: '옆 컷과 그림이 이어져 나누지 못함 · 편집 메뉴의 「고른 컷만 다시 요청」으로 이 컷을 다시 그려 주세요',
  pulled: (n: number) => `캔버스에 맞추려고 옆으로 ${n}칸 옮김 · 재생하면 몸이 밀려 보임`,
  touches: '칸 경계 닿음', below: (n: number) => `바닥 아래 ${n}칸`, foot: (n: number) => `발 접점 ${n}칸 어긋남`,
  air: '뜬 컷인데 바닥에 닿음', height: (h: number, base: number) => `키 ${h}칸(기준 ${base}칸)`,
  noFeet: '발을 찾지 못함 · 맨 아래 줄로 봄', kept: '새 그림 없음 · 이전 컷 유지', ground: '바닥선 · 발을 찾지 못해 기준 그림 맨 아래 줄로 정함'
} as const

/** What stops confirming that the app sees in a cut's picture itself: nothing painted, colors off the palette. */
export function cutPictureBlocks(image: Rgba, cut: AiPlanCut, palette: readonly string[]): PlanCheck[] {
  if (!paintedBox(image)) return [{ cutId: cut.cutId, level: 'block', text: PLAN_RESULT_TEXT.missing }]
  const allowed = new Set(palette.map((color) => color.toLowerCase().slice(0, 7)))
  let off = 0
  for (let i = 0; i < image.data.length; i += 4) {
    if (!image.data[i + 3]) continue
    const hex = `#${[image.data[i], image.data[i + 1], image.data[i + 2]].map((n) => n.toString(16).padStart(2, '0')).join('')}`
    if (!allowed.has(hex)) off++
  }
  return off && allowed.size ? [{ cutId: cut.cutId, level: 'block', text: PLAN_RESULT_TEXT.palette(off) }] : []
}

/**
 * What a person looks at in a cut (not judged by overlap with a pose): height against the 기준 그림, and footing against
 * its foot row (`ground`). `footY`: the cut's own foot row as the shared step found it; without one the lowest painted
 * row stands in for the feet, and the cut says so.
 */
export function cutPictureNotes(image: Rgba, cut: AiPlanCut, base: Rgba, ground: PlanGround | null, rules: Pick<PlanRules, 'heightTolerance' | 'footTolerance'>, footY?: number, compareBaseHeight = true): PlanCheck[] {
  const box = paintedBox(image)
  const ref = paintedBox(base)
  if (!box || !ref) return []
  const out: PlanCheck[] = []
  const note = (text: string): void => { out.push({ cutId: cut.cutId, level: 'note', text }) }
  const height = box.bottom - box.top + 1
  const baseHeight = ref.bottom - ref.top + 1
  if (compareBaseHeight && Math.abs(height - baseHeight) > rules.heightTolerance) note(PLAN_RESULT_TEXT.height(height, baseHeight))
  if (!ground) return out
  const feet = footY ?? box.bottom
  const gap = Math.abs(feet - ground.row)
  if (cut.grounded && gap > rules.footTolerance) note(PLAN_RESULT_TEXT.foot(gap))
  if (!cut.grounded && feet >= ground.row) note(PLAN_RESULT_TEXT.air)
  if (footY === undefined && (cut.grounded || feet >= ground.row)) note(PLAN_RESULT_TEXT.noFeet)
  return out
}

/** Ignore narrow tips and loose dots beyond the body. Small poses have fewer cells across their outlines. */
export function bodyHeight(image: Rgba, expected: number): number | null {
  const span = expected <= 24 ? 2 : 4
  let top = -1, bottom = -1
  for (let y = 0; y < image.height; y++) {
    let run = 0
    for (let x = 0; x < image.width; x++) {
      run = image.data[(y * image.width + x) * 4 + 3] ? run + 1 : 0
      if (run < span) continue
      if (top < 0) top = y
      bottom = y
      break
    }
  }
  return top < 0 ? null : bottom - top + 1
}

export function poseHeightNote(image: Rgba, cutId: string, expected: number): PlanCheck | null {
  const height = bodyHeight(image, expected)
  // Drawings follow the pose loosely, especially on a small canvas.
  if (height === null || Math.abs(height - expected) <= Math.max(5, expected * 0.20)) return null
  return { cutId, level: 'note', text: `몸 높이 ${height}칸(모형 자세 ${expected}칸)` }
}

/**
 * W233: a drawn cut whose body is not where its pose has it, so it jumps when played. A cape or a weapon moves the middle
 * of every cut alike, so what most cuts share is taken off first. `sheet`: the poses as they were sent, a cell a dot.
 */
export function drawnPlaceNotes(cuts: { cutId: string; image: Rgba | null; air: boolean }[], sheet: Rgba[], cells: number): PlanCheck[] {
  const spot = ({ width, data }: Rgba): { x: number; y: number; bottom: number } | null => {
    let [count, x, y, bottom] = [0, 0, 0, 0]
    for (let i = 0; i < data.length / 4; i++) if (data[i * 4 + 3]) {
      count++
      x += i % width
      bottom = Math.floor(i / width)
      y += bottom
    }
    return count ? { x: x / count, y: y / count, bottom } : null
  }
  const gaps = cuts.flatMap(({ cutId, image, air }, i) => {
    const [drawn, posed] = [image && spot(image), sheet[i] && spot(sheet[i])]
    return drawn && posed ? [{ cutId, air, x: drawn.x - posed.x, y: drawn.y - posed.y, feet: drawn.bottom - posed.bottom }] : []
  })
  if (gaps.length < 3) return []
  const usual = (of: (gap: typeof gaps[number]) => number): number => {
    const all = gaps.map(of).sort((a, b) => a - b)
    return (all[(all.length - 1) >> 1] + all[all.length >> 1]) / 2
  }
  const [x0, y0] = [usual(({ x }) => x), usual(({ y }) => y)]
  return gaps.flatMap(({ cutId, air, x, y, feet }) => {
    const [dx, dy] = [x - x0, y - y0]
    const ways = [Math.abs(dx) > physics.drawnMiddle.value * cells && `${dx > 0 ? '오른쪽' : '왼쪽'}으로 ${Math.round(Math.abs(dx))}칸`,
      Math.abs(dy) > physics.drawnMiddle.value * cells && `${dy > 0 ? '아래' : '위'}로 ${Math.round(Math.abs(dy))}칸`].filter(Boolean)
    return [
      ...(ways.length ? [`몸이 자세보다 ${ways.join(', ')} 벗어남`] : []),
      ...(air && Math.abs(feet) > physics.drawnFeet.value * cells ? [`발이 자세보다 ${Math.abs(feet)}칸 ${feet > 0 ? '낮음' : '높음'}`] : [])
    ].map((text): PlanCheck => ({ cutId, level: 'note', text }))
  })
}

export const cutPictureChecks = (image: Rgba, cut: AiPlanCut, palette: readonly string[], base: Rgba, ground: PlanGround | null, rules: Pick<PlanRules, 'heightTolerance' | 'footTolerance'>, footY?: number, compareBaseHeight = true): PlanCheck[] =>
  [...cutPictureBlocks(image, cut, palette), ...cutPictureNotes(image, cut, base, ground, rules, footY, compareBaseHeight)]

/**
 * `plan-checks.json`: per cut, the cel the checks were made on, the shared step's own checks of it and its foot row.
 * `pulled` (W137): how far the cut was moved aside to fit the canvas. `unfit`: the saved sheet whose picture of this cut
 * does not fit a canvas `width` wide (absent: any), so the sheet is not offered for it again.
 */
export type PlanCheckFile = Record<string, FootRecord & { image: string | null; items: PlanCheck[]; pulled?: number; unfit?: { sheet: string; width?: number } }>

export function currentPlanItems(record: PlanCheckFile[string] | undefined, cutId: string, image: string | null): PlanCheck[] {
  if (!record) return []
  if (record.image === image) return record.items
  if (!record.image || !image) return []
  return [{ cutId, level: 'note', text: '손질한 컷의 특징 미확인' }]
}

export async function readPlanChecks(stage: StageStore<PixelDocument>): Promise<PlanCheckFile> {
  return await exists(planChecksPath(stage)) ? await readJson(planChecksPath(stage)) as PlanCheckFile : {}
}

/** A cut's picture as every visible pixel layer holds it (a cel painted on any of them changes it), or null. */
export const celKey = (document: PixelDocument | undefined, cutId: string): string | null =>
  (document?.layers ?? []).flatMap((layer, i) => {
    if (layer.kind !== 'pixel' || !layer.visible || !layer.cels[cutId]) return []
    const cel = layer.cels[cutId]
    return [`${i}:${cel.image.hash}:${cel.x}:${cel.y}${cel.dither?.length ? ':' + JSON.stringify(cel.dither) : ''}`]
  }).join('|') || null

export async function walkBasis(asset: AssetHandle, ref: InputRef, dir?: Direction, pose?: PlanPose) {
  const source = await readPinned(asset, ref)
  let direction = dir ?? source.document.directions?.base
  if (!direction && asset.meta.directionSet) {
    const pictures = await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).latestVersion()
    direction = pictures?.document.directions?.base
  }
  if (!direction && asset.meta.mannequin) {
    const { fit } = await characterModel(asset, source)
    direction = (Object.keys(DIRECTION_AZIMUTH) as Direction[]).find(key => DIRECTION_AZIMUTH[key] === fit.view.azimuth)
  }
  if (!direction) return null
  const ground = await planGround(asset, source.document, undefined, dir, pose)
  return ground && !ground.guessed ? { direction, floor: ground.row } : null
}

/**
 * Every cut's checks on the draft now: what stops confirming is read from each picture, the rest (the shared step's
 * and the notes 받기 or 「다시 검사」 wrote) while the cut is still that picture. A cut waiting on 「다시 그리기」 (its
 * plan changed) says so and stops confirming.
 */
export async function planChecks(asset: AssetHandle, stage: StageStore<PixelDocument>, settings: MotionSettings, draft: DraftFile<PixelDocument>, stale: readonly string[]): Promise<PlanCheck[]> {
  const plan = settings.aiPlan
  if (!plan) return []
  const saved = await readPlanChecks(stage)
  const walking = walkName.test(settings.request.name) || walkName.test(plan.reference.name)
  const basis = walking && plan.cuts.some(cut => cut.supportFoot && saved[cut.cutId]?.footY !== undefined)
    ? await walkBasis(asset, draft.origin?.inputs[0] ?? settings.source, settings.dir, plan.pose).catch(() => null) : null
  const pose = plan.pose
  const posed = pose && await poseFrames(asset, pose).then(async ({ doc, frames }) => ({
    heights: new Map(poseHeights(pose, frames, draft.document).map((height, i) => [doc.cuts[i].id, height])),
    sheet: new Map((await drawPoses(pose, frames, draft.document, 1)).map((image, i) => [doc.cuts[i].id, image]))
  })).catch(() => null)
  const heights = posed?.heights
  const frames = []
  const out: PlanCheck[] = []
  const drawn = await Promise.all(plan.cuts.map(async (cut) => {
    const image = await renderFrame(draft.document, { blobs: asset.blobs }, cut.cutId, PREVIEW_KINDS, walking).catch(() => null)
    const mask = walking && image ? walkMask(cut.cutId, image) : null
    const record = saved[cut.cutId]
    const current = record?.image === celKey(draft.document, cut.cutId) && !stale.includes(cut.cutId)
    return { cut, image, mask, support: mask && basis && current ? drawnSupport(mask, cut, record, basis.floor, basis.direction) : null }
  }))
  const turned = turnedWalk(drawn.map(({ cut, support }) => ({ supportFoot: cut.supportFoot, opposite: support?.opposite })))
  for (const { cut, image, mask, support } of drawn) {
    if (mask) frames.push(mask)
    const blocks = image ? cutPictureBlocks(image, cut, draft.document.palette) : []
    // A missing cut says 누락 only; a drawn one whose plan changed waits on 「다시 그리기」.
    if (stale.includes(cut.cutId) && !blocks.some(({ text }) => text === PLAN_RESULT_TEXT.missing)) out.push({ cutId: cut.cutId, level: 'block', text: '계획이 바뀜 · 다시 그리기 필요' })
    out.push(...blocks)
    const record = saved[cut.cutId]
    const key = celKey(draft.document, cut.cutId)
    const expected = heights && heights.get(cut.cutId)
    const size = image && expected && !stale.includes(cut.cutId) && poseHeightNote(image, cut.cutId, expected)
    if (size) out.push(size)
    const items = currentPlanItems(record, cut.cutId, key).filter(({ text }) =>
      !expected || (text !== PLAN_RESULT_TEXT.size && !/^키 \d+칸/.test(text)))
    const swapped = support?.opposite && !turned ? support : null
    const replaced = swapped && basis && record.footY === swapped.raised
      ? PLAN_RESULT_TEXT.foot(Math.abs(basis.floor - swapped.raised)) : null
    if (swapped && cut.supportFoot) out.push({
      cutId: cut.cutId, level: 'note', text: '디딤발이 계획과 반대',
      redrawReason: `계획대로 ${PLAN_FOOT_WORDS[cut.supportFoot]}로 바닥을 딛도록 고쳐 주세요.`
    })
    for (const item of items) {
      if (item.level === 'note' && item.text === replaced) continue
      if (!out.some(other => other.cutId === item.cutId && other.text === item.text)) out.push(item)
    }
  }
  if (posed) {
    const seen = drawn.filter(({ cut }) => posed.sheet.has(cut.cutId))
    out.push(...drawnPlaceNotes(seen.map(({ cut, image }) => ({ cutId: cut.cutId, image: stale.includes(cut.cutId) ? null : image, air: !cut.grounded })),
      seen.map(({ cut }) => posed.sheet.get(cut.cutId)!), pose!.fit.scale))
  }
  out.push(...walkNotes(frames, settings.request.loop))
  return out
}

/** Keys the cuts were drawn from, merged over the earlier ones (a redraw changes only its own cuts). */
export function drawnKeys(plan: AiMotionPlan, loop: boolean, taken: readonly string[]): Record<string, string> {
  const keys = planKeys(plan.cuts, loop)
  return { ...(plan.drawn ?? {}), ...Object.fromEntries(taken.map((id) => [id, keys[id]])) }
}

/**
 * The sent cuts a person painted since the run that drew them (their cel is not the one a run put there), and the
 * painted cuts kept on a new 기준 그림 (`handKept`).
 */
export async function handEditedCuts(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument>, cuts: readonly string[]): Promise<string[]> {
  const out = new Set<string>((await readMotion(stage)).aiPlan?.handKept ?? [])
  for (const id of [...draft.history.done]) {
    const edit = await stage.readEdit(id)
    if (edit.reason === REWALK_REASON) {
      out.clear()
      continue
    }
    if (edit.author.startsWith('run:')) {
      const path = producerPath(stage, edit.author.slice(4))
      const record = await exists(path) ? await readJson(path) as { taken?: string[] } : null
      for (const cut of record?.taken ?? []) out.delete(cut)
      continue
    }
    if (edit.author !== 'human' || PLAN_EDITS.includes(edit.reason)) continue
    for (const change of edit.changes) {
      if (isValueChange(change)) {
        const [top, , field, frame] = change.path
        if (top === 'layers' && (field === 'cels' || field === 'frames' || field === 'cutCleanup') &&
          typeof frame === 'string' && cuts.includes(frame)) out.add(frame)
        // Adding an empty or reference layer also rewrites the entire list. Only protect changed pictures.
        if (top === 'layers' && change.path.length === 1) {
          const picture = (layers: JsonValue, id: string) => JSON.stringify((layers as unknown as PixelDocument['layers'])
            .flatMap((layer) => layer.kind === 'pixel' && layer.visible && layer.cels[id] ? [layer.cels[id]] : []))
          for (const cut of cuts) if (picture(change.before, cut) !== picture(change.after, cut)) out.add(cut)
          continue
        }
        if (top === 'layers' && (field === undefined || (field === 'cels' && frame === undefined))) for (const cut of cuts) out.add(cut)
        continue
      }
      const frame = 'frameId' in change && typeof change.frameId === 'string' ? change.frameId : null
      if (frame === null) for (const cut of cuts) out.add(cut)
      else if (cuts.includes(frame)) out.add(frame)
    }
  }
  return cuts.filter((id) => out.has(id))
}
