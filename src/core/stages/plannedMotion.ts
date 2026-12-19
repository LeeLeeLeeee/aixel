/**
 * W99 k4 동작 ②안 (pxdesign 「동작 ②안과 작업 화면」): a new motion is planned by the AI first (`motionPlan` run, no
 * picture), the plan is edited in the cut row, and 「그림 만들기」 draws one sheet from a frozen copy of the plan. The
 * sheet goes through the shared pixel step (`PicturePixels`, injected by main) and its cuts become the draft's cuts.
 * The old drawn path (pose pictures, their fitting, the 70% overlap note) is not used here.
 */
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import type { MotionPose } from '../../shared/motions'
import {
  newPlanCutId, parsePlanAnswer, planKeys, PLAN_FOOT_WORDS,
  type AiMotionPlan, type AiPlanCut, type AiPlanLimits
} from '../../shared/motionPlan'
import type { PicturePixelsInput, PicturePixelsResult } from '../../shared/picturePixels'
import type { StageTarget } from '../../shared/stages'
import { motionIdFor, saveAssetMeta, type AssetHandle } from '../asset'
import { isValueChange, type EditChange, type ValueChange } from '../edits'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import type { JsonValue } from '../json'
import { BASE_PICTURE, motionFrames } from '../methods/pixel'
import type { PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { decodePng, type Rgba } from '../png'
import { readRuleFile } from '../ruleFile'
import { documentHash, StageStore, type DraftFile, type InputRef } from '../stage'
import { withStageLock } from '../stageLock'
import { PARTS, stageAsset } from './character'
import { basisReference, latestReference, motionContext, motionReferenceImage, motionStageId, readMotion, settingsPath, type MotionSettings } from './motions'
import { graphLock, readPinned, versionRef } from './state'

type AssetTarget = Omit<StageTarget, 'stageId'>

/** A plan motion's check of one cut: `block` stops confirming (누락, 잘림, 크기, 등록 밖 색), `note` is for a person to look at. */
export interface PlanCheck { cutId: string; level: 'block' | 'note'; text: string }

export interface PlanRules extends AiPlanLimits {
  /** How far (cells) a cut's height may differ from the 기준 그림's before it is noted. */
  heightTolerance: number
  /** How far (cells) a grounded cut's lowest painted row may be from the 기준's floor row before it is noted. */
  footTolerance: number
}

const RULE_KEYS = ['maxCuts', 'minMs', 'maxMs', 'maxPoseText', 'heightTolerance', 'footTolerance'] as const

export function readPlanRules(resourceRoot: string): PlanRules {
  const file = readRuleFile(resourceRoot, 'motionPlan.json', '동작 계획 규칙')
  if ('error' in file) throw new Error(file.error)
  let raw: unknown
  try { raw = JSON.parse(file.text) } catch { raw = null }
  const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null
  if (!record || RULE_KEYS.some((key) => typeof record[key] !== 'number' || !Number.isInteger(record[key]) || (record[key] as number) < 0) ||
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

/** Sheet columns and rows for `count` cuts (as square as it goes, like the old draw sheet). */
export function sheetLayout(count: number): { columns: number; rows: number } {
  const columns = Math.max(1, Math.ceil(Math.sqrt(count)))
  return { columns, rows: Math.max(1, Math.ceil(count / columns)) }
}

/**
 * 「계획 요청」: the character motion is made at once with an empty plan waiting on the plan run (so the plan is kept
 * with the motion and found again after the app opens again). Built on the 부위's 기준 그림, as a drawn motion is.
 */
export async function createPlannedMotion(target: AssetTarget, input: { name: string; description: string; loop: boolean; reference: AiMotionPlan['reference'] }): Promise<string> {
  const name = input.name.trim().normalize('NFC')
  if (!name || name === BASE_PICTURE || name.length > 80 || /[/\\\u0000-\u001f]|^\.|\.\./.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name)) {
    throw new Error('PNG 파일 이름으로 쓸 수 있는 동작 이름을 입력해 주세요')
  }
  const description = input.description.trim() || name
  if (description.length > 4000) throw new Error('동작 설명은 4000자까지입니다')
  const first = await stageAsset(target)
  return graphLock(first, () => withStageLock(join(first.dir, '.export-lock'), async () => {
    const asset = await stageAsset(target)
    // W99 k4: no 모형 is needed; the 기준 판 is the one the bundle goes out from (`basisReference`).
    const source = await basisReference(asset)
    const base = await latestReference(asset)
    if (!source) throw new Error('기준 그림을 먼저 확정해 주세요')
    const rig = source.stageId === PARTS
    if ([...Object.keys(asset.meta.motions), ...motionFrames(base?.document ?? source.document).map((motion) => motion.name)]
      .some((other) => other.toLowerCase() === name.toLowerCase())) {
      throw new Error('같은 이름의 동작이 있습니다. 다른 이름을 적어 주세요')
    }
    const stageId = motionStageId(motionIdFor(asset.meta, name))
    const stage = new StageStore<PixelDocument>(asset, stageId)
    const settings: MotionSettings = {
      request: { name, description, frameCount: 0, loop: input.loop },
      source: versionRef(asset, source),
      plan: { kind: 'draw', rows: [] },
      aiPlan: { state: 'planning', cuts: [], reference: input.reference, ...(!rig && { basis: 'draw' as const }) }
    }
    await writeJsonAtomic(settingsPath(stage), settings as unknown as JsonValue)
    await saveAssetMeta(asset)
    return stageId
  }))
}

/** The plan run's request: the rules file, the motion and the reference motion's beat, as words. */
export async function planPrompt(resourceRoot: string, settings: MotionSettings, reference: string | null, limits: AiPlanLimits, withModel = false): Promise<string> {
  const guide = await readFile(join(resourceRoot, 'resources', 'stages', 'motion-plan.md'), 'utf8')
  const { request } = settings
  return [
    guide.trim(), '',
    `동작: 「${request.name}」 ${request.description === request.name ? '' : request.description}`.trim(),
    `반복: ${request.loop ? '예' : '아니요'}`,
    `컷 수: 1–${limits.maxCuts}컷, 컷 시간: ${limits.minMs}–${limits.maxMs}ms`,
    ...(reference ? [`참고 동작(따를 필요 없음): ${reference}`] : []),
    ...(settings.aiPlan?.reference.body ? [`몸 종류: ${settings.aiPlan.reference.body}`] : []),
    ...(withModel ? ['모형 그림(model.png): 몸의 비율과 관절 위치 참고용입니다. 모형의 자세를 따를 필요는 없습니다.'] : [])
  ].join('\n')
}

/** Writes the plan run's answer as the motion's plan, when the motion still waits on it. */
export async function savePlanAnswer(stage: StageStore<PixelDocument>, asset: AssetHandle, message: string | null, limits: AiPlanLimits, runId: string, guard: () => void): Promise<void> {
  const answer = parsePlanAnswer(message, limits)
  await graphLock(asset, async () => {
    guard()
    const settings = await readMotion(stage)
    if (!settings.aiPlan) throw new Error('AI 계획으로 만드는 동작이 아닙니다.')
    if (settings.aiPlan.state === 'ready' && settings.aiPlan.cuts.length) throw new Error('이미 계획을 받은 동작입니다. 컷 줄에서 고쳐 주세요.')
    const plan: AiMotionPlan = { ...settings.aiPlan, state: 'ready', ...answer, plannedBy: { runId, at: new Date().toISOString() } }
    await writeJsonAtomic(settingsPath(stage), { ...settings, request: { ...settings.request, frameCount: answer.cuts.length }, plan: { kind: 'draw', rows: planRows(answer.cuts) }, aiPlan: plan } as unknown as JsonValue)
  })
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
    const foot = cut.grounded && (cut.supportFoot === 'left' || cut.supportFoot === 'right') ? cut.supportFoot : undefined
    return { cutId: id, durationMs: cut.durationMs, poseText: cut.poseText.slice(0, limits.maxPoseText * 2), grounded: cut.grounded, ...(foot && { supportFoot: foot }) }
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
 * its frames follow in the same undoable step (times only: no cut needs drawing again).
 */
export async function savePlannedCuts(target: StageTarget, raw: unknown, limits: AiPlanLimits): Promise<void> {
  const { asset, stage: motionStage } = await motionContext(target)
  await graphLock(asset, async () => {
    const settings = await readMotion(motionStage)
    if (!settings.aiPlan || settings.aiPlan.state !== 'ready') throw new Error('고칠 AI 계획이 없습니다')
    const cuts = cleanCuts(raw, settings.aiPlan.cuts, limits)
    const ids = new Set(cuts.map(({ cutId }) => cutId))
    const drawn = settings.aiPlan.drawn && Object.fromEntries(Object.entries(settings.aiPlan.drawn).filter(([id]) => ids.has(id)))
    const next: MotionSettings = {
      ...settings, request: { ...settings.request, frameCount: cuts.length }, plan: { kind: 'draw', rows: planRows(cuts) },
      aiPlan: { ...settings.aiPlan, cuts, ...(drawn && { drawn }) }
    }
    const draft = await motionStage.hasDraft() ? await motionStage.readDraft() : null
    if (!draft) {
      await writeJsonAtomic(settingsPath(motionStage), next as unknown as JsonValue)
      return
    }
    const changes: EditChange[] = documentChanges(draft.document, draftForPlan(draft.document, cuts, settings.request.name, settings.request.loop))
    if (!changes.length) {
      await writeJsonAtomic(settingsPath(motionStage), next as unknown as JsonValue)
      return
    }
    await motionStage.saveEdit({
      author: 'human', reason: '동작 계획 고침', baseHash: documentHash(draft.document), changes,
      linked: [{ name: 'motion.json', after: next as unknown as JsonValue }]
    })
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

/**
 * W99 k4: the foot row a planned motion is sent with (asset.json `motions[name].directionGroundY`, the field the game's
 * layout already keeps per sheet): the bottom of the 기준 판 picture its cuts were placed on (the pixel step's `groundY`).
 * A planned motion has no checked hand or part points, so only this row goes along; other motions send none.
 */
export async function plannedGroundY(asset: AssetHandle, settings: MotionSettings, version: { inputs: readonly InputRef[]; document: PixelDocument }): Promise<number | undefined> {
  if (!settings.aiPlan || !version.inputs[0]) return undefined
  const source = (await readPinned(asset, version.inputs[0])).document
  const y = paintedBox(await motionReferenceImage(asset, source))?.bottom
  return y !== undefined && y < version.document.height ? y : undefined
}

/** The shared pixel step's input for the cuts `send` (a redraw keeps the earlier scale and the cut ids). */
export function planPixelInput(args: {
  plan: AiMotionPlan; send: readonly string[]; loop: boolean; reference: { path: string; hash: string }
  width: number; height: number; base: Rgba; palette: string[]; previousScale?: { step: number; cellStep: number }
}): PicturePixelsInput {
  const box = paintedBox(args.base)
  const cuts = args.plan.cuts.filter(({ cutId }) => args.send.includes(cutId))
  const { columns, rows } = sheetLayout(cuts.length)
  return {
    kind: 'motion', source: args.reference, width: args.width, height: args.height,
    characterHeight: box ? box.bottom - box.top + 1 : args.height, groundY: box ? box.bottom : null,
    palette: { colors: args.palette }, draftMethod: 'area', rows, columns, loop: args.loop,
    cuts: cuts.map((cut, i) => ({ cutId: cut.cutId, cell: i + 1, grounded: cut.grounded, poseText: cut.poseText, ...(cut.supportFoot && { supportFoot: cut.supportFoot }) })),
    ...(args.previousScale && { previousScale: args.previousScale })
  }
}

/** The sheet table of the drawing request (cell, cut, words, footing, time). */
export function sheetTable(plan: AiMotionPlan, send: readonly string[]): string {
  const cuts = plan.cuts.filter(({ cutId }) => send.includes(cutId))
  const { columns, rows } = sheetLayout(cuts.length)
  const lines = cuts.map((cut, i) => {
    const number = plan.cuts.findIndex(({ cutId }) => cutId === cut.cutId) + 1
    const foot = cut.grounded ? `예${cut.supportFoot ? ` · ${PLAN_FOOT_WORDS[cut.supportFoot]} 지지` : ''}` : '아니요(뜸)'
    return `${i + 1} | ${number} | ${cut.poseText.trim()} | ${foot} | ${cut.durationMs}ms`
  })
  return [`${columns}열 × ${rows}행 시트, 칸 ${cuts.length}개.`, '칸 | 동작 컷 | 자세 글 | 디딤 | 시간', ...lines].join('\n')
}

export const PLAN_RESULT_TEXT = {
  missing: '누락 · 그려지지 않음', size: '크기 규격 오류', palette: (n: number) => `등록 밖 색 ${n}칸`, clipped: (n: number) => `잘림 ${n}칸`,
  touches: '칸 경계 닿음', below: (n: number) => `바닥 아래 ${n}칸`, foot: (n: number) => `발 접점 ${n}칸 어긋남`,
  air: '뜬 컷인데 바닥에 닿음', height: (h: number, base: number) => `키 ${h}칸(기준 ${base}칸)`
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

/** What a person looks at in a cut (not judged by overlap with a pose): height and footing against the 기준 그림. */
export function cutPictureNotes(image: Rgba, cut: AiPlanCut, base: Rgba, rules: Pick<PlanRules, 'heightTolerance' | 'footTolerance'>): PlanCheck[] {
  const box = paintedBox(image)
  const ref = paintedBox(base)
  if (!box || !ref) return []
  const out: PlanCheck[] = []
  const height = box.bottom - box.top + 1
  const baseHeight = ref.bottom - ref.top + 1
  if (Math.abs(height - baseHeight) > rules.heightTolerance) out.push({ cutId: cut.cutId, level: 'note', text: PLAN_RESULT_TEXT.height(height, baseHeight) })
  const gap = Math.abs(box.bottom - ref.bottom)
  if (cut.grounded && gap > rules.footTolerance) out.push({ cutId: cut.cutId, level: 'note', text: PLAN_RESULT_TEXT.foot(gap) })
  if (!cut.grounded && box.bottom >= ref.bottom) out.push({ cutId: cut.cutId, level: 'note', text: PLAN_RESULT_TEXT.air })
  return out
}

export const cutPictureChecks = (image: Rgba, cut: AiPlanCut, palette: readonly string[], base: Rgba, rules: Pick<PlanRules, 'heightTolerance' | 'footTolerance'>): PlanCheck[] =>
  [...cutPictureBlocks(image, cut, palette), ...cutPictureNotes(image, cut, base, rules)]

/** What the shared pixel step said of a cut, as the cut's checks (missing, clipped and size stop confirming). */
export function resultChecks(cut: PicturePixelsResult['cuts'][number]): PlanCheck[] {
  const out: PlanCheck[] = []
  const add = (level: PlanCheck['level'], text: string): void => { out.push({ cutId: cut.cutId, level, text }) }
  if (!cut.drawn) add('block', PLAN_RESULT_TEXT.missing)
  if (cut.clipped > 0) add('block', PLAN_RESULT_TEXT.clipped(cut.clipped))
  if (cut.sizeOff) add('block', PLAN_RESULT_TEXT.size)
  if (cut.touches) add('note', PLAN_RESULT_TEXT.touches)
  if (cut.belowFloor) add('note', PLAN_RESULT_TEXT.below(cut.belowFloor))
  for (const warning of cut.warnings) if (cut.drawn || warning !== '빈 칸입니다.') add('note', warning)
  return out
}

/** `plan-checks.json`: per cut, the cel the checks were made on and the shared step's own checks of it. */
export type PlanCheckFile = Record<string, { image: string | null; items: PlanCheck[] }>

export async function readPlanChecks(stage: StageStore<PixelDocument>): Promise<PlanCheckFile> {
  return await exists(planChecksPath(stage)) ? await readJson(planChecksPath(stage)) as PlanCheckFile : {}
}

const celKey = (document: PixelDocument, cutId: string): string | null => {
  for (const layer of document.layers) {
    if (layer.kind === 'pixel' && layer.visible && layer.cels[cutId]) {
      const cel = layer.cels[cutId]
      return `${cel.image.hash}:${cel.x}:${cel.y}`
    }
  }
  return null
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
  const out: PlanCheck[] = []
  for (const cut of plan.cuts) {
    const image = await renderFrame(draft.document, { blobs: asset.blobs }, cut.cutId, PREVIEW_KINDS).catch(() => null)
    const blocks = image ? cutPictureBlocks(image, cut, draft.document.palette) : []
    // A missing cut says 누락 only; a drawn one whose plan changed waits on 「다시 그리기」.
    if (stale.includes(cut.cutId) && !blocks.some(({ text }) => text === PLAN_RESULT_TEXT.missing)) out.push({ cutId: cut.cutId, level: 'block', text: '계획이 바뀜 · 다시 그리기 필요' })
    out.push(...blocks)
    const record = saved[cut.cutId]
    if (record && record.image === celKey(draft.document, cut.cutId)) {
      out.push(...record.items.filter((item) => !out.some((other) => other.cutId === item.cutId && other.text === item.text)))
    }
  }
  return out
}

/**
 * A finished sheet's result for the cuts `send`, put on `base` (the empty planned cuts of a first drawing, or the draft
 * of a redraw). A cut the step left out (`drawn: false`) stays empty under its own id; nothing moves up into its place.
 */
export async function placePlannedResult(asset: AssetHandle, base: PixelDocument, result: PicturePixelsResult, send: readonly string[]): Promise<{ document: PixelDocument; checks: PlanCheckFile }> {
  const document = structuredClone(base)
  const layer = document.layers.find((item) => item.kind === 'pixel' && item.visible)
  if (!layer || layer.kind !== 'pixel') throw new Error('그림을 넣을 보이는 픽셀 레이어가 없습니다.')
  const checks: PlanCheckFile = {}
  const byId = new Map(result.cuts.map((cut) => [cut.cutId, cut]))
  for (const cutId of send) {
    if (!document.frames.some(({ id }) => id === cutId)) throw new Error('결과의 컷이 작업본에 없습니다.')
    const cut = byId.get(cutId)
    if (!cut) throw new Error('공통 처리 결과에 보낸 컷이 빠졌습니다.')
    for (const item of document.layers) if (item.kind === 'pixel' && item.visible) delete item.cels[cutId]
    if (cut.drawn && cut.result) {
      const bytes = await readFile(cut.result)
      const image = decodePng(bytes)
      const full = image.width === document.width && image.height === document.height
      if (!full && (image.width > document.width || image.height > document.height)) throw new Error(`${cutId} 컷의 결과가 캔버스보다 큽니다.`)
      layer.cels[cutId] = { image: await asset.blobs.put(bytes, 'png'), x: full ? 0 : cut.x ?? 0, y: full ? 0 : cut.y ?? 0, z: 0 }
    }
    checks[cutId] = { image: celKey(document, cutId), items: resultChecks(cut) }
  }
  return { document, checks }
}

/** Keys the cuts were drawn from, merged over the earlier ones (a redraw changes only its own cuts). */
export function drawnKeys(plan: AiMotionPlan, loop: boolean, taken: readonly string[]): Record<string, string> {
  const keys = planKeys(plan.cuts, loop)
  return { ...(plan.drawn ?? {}), ...Object.fromEntries(taken.map((id) => [id, keys[id]])) }
}

/** The sent cuts a person painted since the run that drew them (their cel is not the one a run put there). */
export async function handEditedCuts(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument>, cuts: readonly string[]): Promise<string[]> {
  const out = new Set<string>()
  for (const id of [...draft.history.done]) {
    const edit = await stage.readEdit(id)
    if (edit.author !== 'human' || edit.reason === '동작 계획 고침') continue
    for (const change of edit.changes) {
      if (isValueChange(change)) {
        const [top, , field, frame] = change.path
        if (top === 'layers' && field === 'cels' && typeof frame === 'string' && cuts.includes(frame)) out.add(frame)
        // A whole cel table or layer changed by hand: every sent cut may be in it.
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
