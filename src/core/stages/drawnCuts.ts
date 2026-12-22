/**
 * W71 새로 그리기 동작 (design `_lead/w71/design.md`): a rig motion whose cuts an AI draws anew. The app builds each
 * cut's pose picture with the rig (the rig layer, kept hidden: a reference, never the result), and the AI draws the
 * cut on the 「그린 컷」 pixel layer looking at the 기준 그림, the pose picture and the 모형. A cut whose pose picture is
 * the 기준 그림 cell for cell takes the 기준 pixels as they are (사용자 결정 2).
 *
 * `drawn.json` beside the draft keeps, per cut, the pose and picture hashes the cut was drawn with: 「손질함」 and
 * 「자세가 바뀜」 are read by comparing them with the draft (4-2), and the file goes back and forth with undo (`linked`).
 */
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type DrawnCutState, type DrawnCutView, type MotionPicture } from '../../shared/motions'
import type { DrawCutsJob, RunTask } from '../../shared/runs'
import type { AssetHandle } from '../asset'
import type { EditChange } from '../edits'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import type { JsonValue } from '../json'
import { motionSheet } from '../mannequinSheet'
import type { Cel, LayerKind, PixelDocument, PixelLayer, ReferenceLayer, RigPartLayer } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { findRigLayer } from '../methods/pixel/rigChanges'
import { decodePng, encodePng, type Rgba } from '../png'
import { documentHash, StageStore, type DraftFile } from '../stage'
import { holdModelPose } from '../../shared/heldArm'
import { heldArmOf } from './heldArm'
import { motionReferenceImage, type MotionSettings } from './motions'
import { pngUrl } from './pictures'
import { motionModelContext, shortView } from './shortShapes'
import { readPinned } from './state'

export const DRAWN_LAYER_ID = 'drawn'
export const DRAWN_LAYER_NAME = '그린 컷'
export const DRAWN_FILE = 'drawn.json'
const previousId = (cutId: string): string => `previous-cut-${cutId}`

export interface DrawnCut {
  /** `ai`: drawn by a run; `base`: the 기준 pixels (the pose picture is the 기준 그림); `version`: put back from a confirmed 판. */
  by: 'ai' | 'base' | 'version'
  /** `poseHash` of the cut when it was drawn. */
  pose: string
  /** `celHash` of the 「그린 컷」 picture the run (or 기준) put there. */
  cel: string
  runId?: string
  at?: string
  restoredAt?: string
  /** What fitting the AI's picture noticed (size, sheet cell edge, clipped cells, far from the pose). */
  notes?: string[]
}

export interface DrawnRecord {
  version: 1
  cuts: Record<string, DrawnCut>
  /** When this draft was switched from turned parts to drawn cuts. */
  switchedAt?: string
}

const EMPTY: DrawnRecord = { version: 1, cuts: {} }

export const isDrawn = (settings: Pick<MotionSettings, 'picture'>): boolean => settings.picture === 'drawn'
/** A confirmed drawn 판 stays drawn after its motion moved on to new poses (W117). */
export const drawnVersion = (settings: Pick<MotionSettings, 'picture'>, document: PixelDocument): boolean => isDrawn(settings) || !!drawnLayer(document)
export const pictureOf = (settings: Pick<MotionSettings, 'picture' | 'plan'>): MotionPicture | undefined =>
  settings.plan.kind === 'rig' ? settings.picture ?? 'parts' : undefined
/**
 * The layer kinds a motion's cuts are shown and reviewed with: a drawn motion never shows its turned parts, even when a
 * person turned the rig layer on again (W71 리뷰 2: confirming is stopped apart; this keeps them out of what is looked at).
 */
export const cutKinds = (settings: Pick<MotionSettings, 'picture'>): readonly LayerKind[] =>
  isDrawn(settings) ? PREVIEW_KINDS.filter((kind) => kind !== 'rig-part') : PREVIEW_KINDS
export const drawnPath = (stage: StageStore<PixelDocument>): string => join(stage.dir, DRAWN_FILE)

export async function readDrawn(stage: StageStore<PixelDocument>): Promise<DrawnRecord> {
  const path = drawnPath(stage)
  return await exists(path) ? await readJson(path) as DrawnRecord : structuredClone(EMPTY)
}

/** `saveEdit`'s `linked` reads a file's earlier content: a drawn motion's `drawn.json` is written before its first edit. */
export async function ensureDrawnFile(stage: StageStore<PixelDocument>): Promise<void> {
  if (!await exists(drawnPath(stage))) await writeJsonAtomic(drawnPath(stage), EMPTY)
}

export function drawnLayer(doc: PixelDocument): PixelLayer | undefined {
  const layer = doc.layers.find((item) => item.id === DRAWN_LAYER_ID)
  return layer?.kind === 'pixel' ? layer : undefined
}

/** The cut's pose: its rig placements (with colour swaps) and the pictures of the shapes they place. No drawing. */
export function poseHash(doc: PixelDocument, cutId: string): string {
  const layer = findRigLayer(doc)
  if (!layer) return ''
  const placements = layer.frames[cutId] ?? []
  const shapes = new Map(layer.shapes.map((shape) => [shape.id, shape.image.hash]))
  return hashJson(placements.map(({ partId, shapeId, x, y, z, swap }) => ({ partId, shape: shapes.get(shapeId) ?? null, x, y, z, swap })) as unknown as JsonValue)
}

export function celHash(doc: PixelDocument, cutId: string): string | null {
  const cel = drawnLayer(doc)?.cels[cutId]
  return cel ? hashJson({ image: cel.image.hash, x: cel.x, y: cel.y } as unknown as JsonValue) : null
}

/** The rig layer hidden (a reference) and an empty 「그린 컷」 layer above it, when there is none. */
export function asDrawnDocument(doc: PixelDocument): PixelDocument {
  const out = structuredClone(doc)
  out.layers = out.layers.map((layer) => layer.kind === 'rig-part' ? { ...layer, visible: false } : layer)
  if (!drawnLayer(out)) {
    const rig = out.layers.findIndex((layer) => layer.kind === 'rig-part')
    const drawn: PixelLayer = { kind: 'pixel', id: DRAWN_LAYER_ID, name: DRAWN_LAYER_NAME, visible: true, cels: {} }
    out.layers.splice(rig + 1, 0, drawn)
  }
  return out
}

/** One cut's pose picture: the rig layer alone, drawn as if it were shown. */
export async function posePicture(asset: AssetHandle, doc: PixelDocument, cutId: string): Promise<Rgba> {
  const layers = doc.layers.filter((layer): layer is RigPartLayer => layer.kind === 'rig-part').map((layer) => ({ ...layer, visible: true }))
  return renderFrame({ ...doc, layers }, { blobs: asset.blobs }, cutId, ['rig-part'])
}

/** The comparison only: show the pose where the draft has no drawn cel. */
export function drawnBeforeDocument(doc: PixelDocument): PixelDocument {
  const cels = drawnLayer(doc)?.cels ?? {}
  return {
    ...doc,
    layers: doc.layers.map((layer) => {
      if (layer.kind !== 'rig-part') return layer
      const frames = Object.fromEntries(Object.entries(layer.frames).filter(([id]) => !cels[id]))
      const cutCleanup = layer.cutCleanup && Object.fromEntries(Object.entries(layer.cutCleanup).filter(([id]) => !cels[id]))
      return { ...layer, visible: true, frames, cutCleanup }
    })
  }
}

const samePixels = (a: Rgba, b: Rgba): boolean => a.width === b.width && a.height === b.height && Buffer.from(a.data).equals(Buffer.from(b.data))

export function cutStatus(doc: PixelDocument, record: DrawnRecord, cutId: string): Omit<DrawnCutView, 'pose'> {
  const entry = record.cuts[cutId]
  const cel = celHash(doc, cutId)
  const state: DrawnCutState = !cel ? 'missing' : entry?.by === 'base' ? 'base' : 'drawn'
  return {
    state,
    handEdited: !!cel && (!entry || entry.cel !== cel),
    poseChanged: !!entry && entry.pose !== poseHash(doc, cutId)
  }
}

export async function cutViews(asset: AssetHandle, doc: PixelDocument, record: DrawnRecord): Promise<DrawnCutView[]> {
  return Promise.all(doc.frames.map(async ({ id }) => ({
    ...cutStatus(doc, record, id),
    runId: record.cuts[id]?.runId,
    restoredAt: record.cuts[id]?.restoredAt,
    pose: pngUrl(encodePng(await posePicture(asset, doc, id)))
  })))
}

/** The cut numbers (1-based) a drawn motion cannot be confirmed or reviewed with: nothing drawn yet. */
export function missingCuts(doc: PixelDocument, record: DrawnRecord): number[] {
  return doc.frames.flatMap(({ id }, i) => cutStatus(doc, record, id).state === 'missing' ? [i + 1] : [])
}

/** The checks a drawn draft stops confirming on (3-2 「그림 있음」, 「자세 그림 숨김」), in the person's words. */
export function drawnBlocks(doc: PixelDocument, record: DrawnRecord, views: DrawnCutView[]): string[] {
  const missing = missingCuts(doc, record)
  const firstByCel = new Map<string, { number: number; pose: string }>()
  const duplicates = doc.frames.flatMap(({ id }, i) => {
    const cel = celHash(doc, id)
    if (!cel) return []
    const { pose } = views[i]
    const first = firstByCel.get(cel)
    if (!first) firstByCel.set(cel, { number: i + 1, pose })
    return first && first.pose !== pose ? [`컷 ${i + 1} 그림이 컷 ${first.number}의 그림과 같습니다`] : []
  })
  return [
    ...(missing.length ? [`아직 안 그린 컷 ${missing.map((n) => `${n}번`).join(', ')}이 있습니다. 컷을 그린 뒤 확정합니다.`] : []),
    ...duplicates,
    ...(findRigLayer(doc)?.visible ? ['자세 그림 레이어가 켜져 있습니다. 자세 그림은 참고용이라 결과에 넣지 않습니다. 레이어를 숨긴 뒤 확정합니다.'] : [])
  ]
}

/**
 * 사용자 결정 2: the cuts whose pose picture is the 기준 그림 cell for cell get the 기준 pixels as their 「그린 컷」
 * (`cuts`: those to look at; every cut with nothing drawn when left out). Returns the document and the new entries.
 */
export async function fillBaseCuts(asset: AssetHandle, source: PixelDocument, doc: PixelDocument, cuts?: string[]): Promise<{ document: PixelDocument; entries: Record<string, DrawnCut> }> {
  const out = asDrawnDocument(doc)
  const layer = drawnLayer(out)!
  const base = await motionReferenceImage(asset, source)
  const entries: Record<string, DrawnCut> = {}
  for (const { id } of out.frames) {
    if (cuts ? !cuts.includes(id) : layer.cels[id]) continue
    const pose = await posePicture(asset, out, id)
    if (!samePixels(pose, base)) continue
    layer.cels[id] = { image: await asset.blobs.put(encodePng(pose), 'png'), x: 0, y: 0, z: 0 }
    entries[id] = { by: 'base', pose: poseHash(out, id), cel: celHash(out, id)! }
  }
  return { document: out, entries }
}

/** A whole new drawn draft (first build, a rebuild on a new 기준): rig hidden, 기준 cuts filled; its `drawn.json`. */
export async function newDrawnDraft(asset: AssetHandle, source: PixelDocument, doc: PixelDocument): Promise<{ document: PixelDocument; record: DrawnRecord }> {
  const { document, entries } = await fillBaseCuts(asset, source, doc)
  return { document, record: { version: 1, cuts: entries } }
}

// ── a 「컷 그리기」 run ──────────────────────────────────────────────────────────

/** What a drawing run sends, fixed when it starts (the snapshot keeps it). */
export interface DrawnRun {
  cuts: string[]
  /** Per sent cut: the pose and picture it had when sent; the result goes in only when they are still the same. */
  sent: Record<string, { pose: string; cel: string | null }>
  reason: string | null
}

/** The cuts a run asks to draw: `drawCuts` (컷 그리기) or a drawn motion's 「고른 컷만 다시 요청」. */
export function drawnJob(task: RunTask): (DrawCutsJob & { reason: string | null }) | null {
  if (task.kind === 'stage' && task.drawCuts) return { ...task.drawCuts, reason: null }
  if (task.kind === 'redo' && task.redo.kind === 'cuts') return { cuts: task.redo.frameIds, overwriteHand: task.redo.overwriteHand, reason: task.redo.reason.trim() || null }
  return null
}

export async function prepareDrawnRun(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument> | null, job: DrawCutsJob & { reason: string | null }): Promise<DrawnRun> {
  if (!draft) throw new Error('컷을 그릴 동작 작업본이 없습니다. 먼저 자세 그림을 지어 주세요.')
  const doc = draft.document
  const { cuts } = job
  if (!cuts.length || new Set(cuts).size !== cuts.length || cuts.some((id) => !doc.frames.some((frame) => frame.id === id))) {
    throw new Error('그릴 컷을 골라 주세요.')
  }
  const rig = findRigLayer(doc)
  if (!rig) throw new Error('자세 그림을 지은 리그 레이어가 없습니다.')
  if (rig.parts.some((part) => part.role === 'fx')) throw new Error('이펙트 부위가 있는 동작은 컷을 새로 그리지 않습니다.')
  const record = await readDrawn(stage)
  const hand = cuts.flatMap((id) => cutStatus(doc, record, id).handEdited ? [doc.frames.findIndex((frame) => frame.id === id) + 1] : [])
  if (hand.length && !job.overwriteHand) {
    throw new Error(`손질한 컷 ${hand.map((n) => `${n}번`).join(', ')}이 들어 있습니다. 「손질한 컷도 다시 그리기」를 켜거나 그 컷을 빼 주세요.`)
  }
  return {
    cuts: doc.frames.map(({ id }) => id).filter((id) => cuts.includes(id)),
    sent: Object.fromEntries(cuts.map((id) => [id, { pose: poseHash(doc, id), cel: celHash(doc, id) }])),
    reason: job.reason
  }
}

interface SheetSpec {
  size: number
  palette: string[]
  ground: 'floor' | 'none'
  groundY?: number
  cuts: { number: number; cutId: string; air: boolean; model: boolean }[]
  neighbours?: { before: string | null; after: string | null }[]
  zoom?: number
}

const cutNumber = (doc: PixelDocument, id: string): number => doc.frames.findIndex((frame) => frame.id === id) + 1

/**
 * Writes the run folder's 1x pictures and `motion.json` (design 7-2) for `python motion.py draw-sheet`. Returns what the
 * prompt names. `held`: a basic motion that keeps the held arm as drawn (`heldStill`).
 */
export async function writeDrawnFiles(asset: AssetHandle, settings: MotionSettings, source: PixelDocument, doc: PixelDocument, record: DrawnRecord, run: DrawnRun, folder: string, held: boolean) {
  const cells = await Promise.all(run.cuts.map(async (cutId) => ({ cutId, png: encodePng(await posePicture(asset, doc, cutId)) })))
  await writeFile(join(folder, 'base.png'), encodePng(await motionReferenceImage(asset, source)))
  for (const [i, cell] of cells.entries()) await writeFile(join(folder, `pose-${i + 1}.png`), cell.png)
  const rigPlan = settings.plan.rig
  const layer = findRigLayer(doc)
  // 2-1 모형 그림: the plan's pose; a cut whose pose a person changed has none (the pose picture alone is followed).
  const models = await modelPictures(asset, settings, held).catch(() => null)
  const modelFor = (id: string): Uint8Array | null => {
    const i = settings.model?.cutIds.indexOf(id) ?? -1
    if (!models || i < 0 || !rigPlan) return null
    const planned = rigPlan.poses[i]
    const now = layer?.poses?.[id]
    return planned && now && hashJson(planned as unknown as JsonValue) === hashJson(now as unknown as JsonValue) ? models[i] ?? null : null
  }
  const spec: SheetSpec = {
    size: Math.ceil(Math.sqrt(cells.length)),
    palette: source.palette,
    ground: rigPlan?.ground ?? 'floor',
    groundY: layer?.skeleton?.groundY,
    cuts: await Promise.all(cells.map(async ({ cutId }, i) => {
      const model = modelFor(cutId)
      if (model) await writeFile(join(folder, `model-${i + 1}.png`), model)
      const index = settings.model?.cutIds.indexOf(cutId) ?? cutNumber(doc, cutId) - 1
      return { number: cutNumber(doc, cutId), cutId, air: !!rigPlan?.cuts[index]?.air, model: !!model }
    }))
  }
  const neighbours = await writeNeighbours(asset, settings, doc, run, cells.map(({ cutId }) => cutId), folder)
  if (neighbours.length) spec.neighbours = neighbours.map(({ before, after }) => ({ before, after }))
  await writeJsonAtomic(join(folder, 'motion.json'), spec as unknown as JsonValue)
  return { spec, cells, neighbours }
}

/** The 모형 picture of every plan cut at the character's canvas size (1x), or null for a motion not made from a 모형. */
export async function modelPictures(asset: AssetHandle, settings: MotionSettings, held: boolean): Promise<Uint8Array[] | null> {
  if (!settings.model) return null
  const ctx = await motionModelContext(asset, settings)
  const source = (await readPinned(asset, settings.source)).document
  const arm = held ? (await heldArmOf(asset, findRigLayer(source) ?? undefined))?.arm ?? 'none' : 'none'
  const sheet = motionSheet(ctx.motion, ctx.fit, settings.dir ?? 'base', { width: ctx.width, height: ctx.height }, {
    zoom: 1, joints: false, ...(arm !== 'none' && { pose: (pose: Record<string, number>) => holdModelPose(pose, ctx.fit.rest, arm) })
  })
  return sheet.cuts
}

/**
 * 2-1 앞뒤 컷: for a redraw of some cuts, the cut before and after each (looping around a loop) that has a picture and is
 * not drawn this time: drawn by an AI, the 기준 그림, or painted by a person (리뷰 7).
 */
async function writeNeighbours(asset: AssetHandle, settings: MotionSettings, doc: PixelDocument, run: DrawnRun, drawn: string[], folder: string) {
  const ids = doc.frames.map(({ id }) => id)
  const layer = drawnLayer(doc)
  const usable = (id: string | undefined): id is string => !!id && !run.cuts.includes(id) && !!layer?.cels[id]
  const at = (i: number): string | undefined => settings.request.loop ? ids[(i + ids.length) % ids.length] : ids[i]
  const rows: { cutId: string; before: string | null; after: string | null; numbers: [number | null, number | null] }[] = []
  for (const id of drawn) {
    const i = ids.indexOf(id)
    const before = at(i - 1)
    const after = at(i + 1)
    const pair = [usable(before) ? before : null, usable(after) ? after : null] as const
    if (!pair[0] && !pair[1]) continue
    const names: (string | null)[] = []
    for (const [side, cut] of [['before', pair[0]], ['after', pair[1]]] as const) {
      if (!cut) { names.push(null); continue }
      const name = `now-${rows.length + 1}-${side}.png`
      const cel = layer!.cels[cut]!
      const only: PixelDocument = { ...doc, layers: [{ ...layer!, cels: { [cut]: cel } }] }
      await writeFile(join(folder, name), encodePng(await renderFrame(only, { blobs: asset.blobs }, cut, ['pixel'])))
      names.push(name)
    }
    rows.push({ cutId: id, before: names[0], after: names[1], numbers: [pair[0] ? ids.indexOf(pair[0]) + 1 : null, pair[1] ? ids.indexOf(pair[1]) + 1 : null] })
  }
  return rows
}

/** The drawing prompt (design 2-3). */
export async function drawnPrompt(asset: AssetHandle, settings: MotionSettings, doc: PixelDocument, run: DrawnRun, files: Awaited<ReturnType<typeof writeDrawnFiles>>, held: boolean): Promise<string> {
  const { request, plan } = settings
  const { spec, cells, neighbours } = files
  const n = spec.size
  const poseOf = (id: string): string => {
    const i = settings.model?.cutIds.indexOf(id) ?? cutNumber(doc, id) - 1
    return plan.rows[i]?.pose ?? ''
  }
  const table = cells.map(({ cutId }, i) => `${i + 1} | ${cutNumber(doc, cutId)} | ${poseOf(cutId)} | ${doc.frames.find((f) => f.id === cutId)?.durationMs ?? 100}ms`).join('\n')
  const noModel = spec.cuts.flatMap((cut, i) => cut.model ? [] : [i + 1])
  const anyModel = spec.cuts.some((cut) => cut.model)
  const short = settings.model?.shapes?.length ? await shortView(asset, settings, doc).catch(() => []) : []
  const shortLines = short.flatMap(({ label, cuts }) => {
    const at = cells.flatMap(({ cutId }, i) => cuts.includes((settings.model?.cutIds.indexOf(cutId) ?? -1) + 1) ? [i + 1] : [])
    return at.length ? [`- ${at.map((k) => `${k}번`).join(', ')} 칸의 ${label}: 꺾여서 짧아 보이거나 다른 쪽에서 본 모양입니다. 제 길이로 그리지 않습니다.`] : []
  })
  const lines = [
    `동작 「${request.name}」: ${request.description}`,
    `반복: ${request.loop ? '예' : '아니요'}`,
    ...(run.reason ? [`고칠 까닭: ${run.reason}`] : []),
    '',
    '시트 순서 | 동작 컷 | 자세와 변화 | 시간',
    table,
    '',
    '붙인 그림',
    '- reference-01-base.png: 이 캐릭터의 기준 그림. 얼굴, 눈, 머리 모양, 옷, 색, 외곽선 굵기, 픽셀 한 칸의 크기는 이 그림을 따릅니다.',
    `- reference-02-pose.png: 컷마다 자세 그림. ${n}열 × ${n}행, 왼쪽 위부터 시트 순서입니다. 남는 칸은 비어 있습니다. 기준 그림의 부위를 돌려 붙여 만들어 자세, 크기, 자리는 맞지만 관절 가장자리가 거칠고 틈이 있습니다.`,
    ...(anyModel ? [`- reference-03-model.png: 같은 배열의 모형. 부위마다 색이 다릅니다. 어느 팔다리가 앞에 오는지, 꺾여서 짧아 보이는 곳이 어떻게 보이는지만 봅니다. 모형의 색과 생김새는 그리지 않습니다. 자세 그림과 다르면 자세 그림을 따릅니다.${noModel.length ? ` ${noModel.map((k) => `${k}번`).join(', ')} 칸은 자세를 사람이 고쳐 모형 그림이 없습니다. 자세 그림만 따릅니다.` : ''}`] : []),
    ...(neighbours.length ? [
      `- reference-04-now.png: 참고용 이웃 컷. ${neighbours.length}줄, 줄마다 「앞 컷 | 빈 칸 | 뒤 컷」입니다. ` +
      neighbours.map(({ cutId, numbers }, row) => `줄 ${row + 1}은 시트 ${cells.findIndex((c) => c.cutId === cutId) + 1}번 칸의 이웃(${numbers.map((x, side) => x ? `${side ? '뒤' : '앞'} ${x}번 컷` : `${side ? '뒤' : '앞'} 없음`).join(', ')})입니다.`).join(' ') +
      ' 이 컷들과 이어져 보이게 그립니다. 이 그림의 컷은 출력 시트에 넣지 않습니다.'
    ] : []),
    '',
    '그릴 것',
    `- reference-02-pose.png와 같은 ${n}열 × ${n}행 배열의 투명 배경 PNG 시트 한 장. 남는 칸은 투명하게 비웁니다.`,
    `- 표에 적힌 ${cells.length}컷을 각각 지정된 칸에 그립니다. 자세가 같아 보여도 컷을 합치지 않습니다.`,
    '- 칸마다 그 칸의 자세 그림과 같은 자세, 같은 크기, 같은 자리로 캐릭터를 새로 그립니다. 발이 놓인 바닥 줄도 같습니다.',
    '- 자세 그림을 베끼지 않습니다. 관절이 끊기거나 각진 곳, 틈, 겹친 외곽선을 한 몸으로 이어 그립니다.',
    '- 생성한 그림을 그대로 저장합니다. 크기, 칸, 팔레트를 맞추는 프로그램을 만들지 않습니다(앱이 맞춥니다). 실행 폴더 밖에는 쓰지 않습니다.',
    ...shortLines,
    ...(held ? ['- 물건을 든 팔은 모든 칸에서 자세 그림과 같은 자세입니다. 흔들지 않습니다.'] : []),
    '- 모든 칸에서 얼굴, 눈, 키, 옷, 든 물건과 그 손, 색은 기준 그림과 같습니다. 기준 그림에 없는 색, 무늬, 장식을 더하지 않습니다.',
    '- 번짐, 그림자, 바닥, 글자, 숫자, 테두리, 배경을 넣지 않습니다.',
    '- out/candidate-1.png에 저장합니다.'
  ]
  return lines.join('\n')
}

/** The reference files a drawing run attaches, those that exist. */
export async function drawnReferences(folder: string): Promise<string[]> {
  const names = ['reference-01-base.png', 'reference-02-pose.png', 'reference-03-model.png', 'reference-04-now.png']
  const found = await Promise.all(names.map(async (name) => await exists(join(folder, name)) ? join(folder, name) : null))
  return found.filter((path): path is string => !!path)
}

interface FitReport {
  step: number
  cellStep: number
  cuts: { number: number; drawn: boolean; sizeOff?: boolean; overlap?: number; clipped?: number; touches?: boolean; belowFloor?: number }[]
}

/**
 * The words of what fitting one cut noticed (3-2 알림: 크기 다름, 칸 넘침, 잘린 칸, 자세와 어긋남). W74f: overlap below 70%
 * (cuts that followed their pose overlapped it 74% or more in the checks).
 */
export function fitNotes(cut: FitReport['cuts'][number]): string[] {
  return [
    ...(cut.sizeOff ? ['크기가 기준과 다릅니다'] : []),
    ...(cut.touches ? ['받은 시트에서 그림이 칸 가장자리에 닿았습니다'] : []),
    ...(cut.clipped ? [`${cut.clipped}칸이 캔버스 밖으로 잘립니다`] : []),
    ...(cut.belowFloor ? [`그림이 높아 캔버스 안에 넣으면 맨 아래가 바닥보다 ${cut.belowFloor}칸 내려갑니다`] : []),
    ...(cut.overlap !== undefined && cut.overlap < 0.7 ? [`자세 그림과 겹친 비율이 ${Math.round(cut.overlap * 100)}%입니다`] : [])
  ]
}

const runNotesDir = (stage: StageStore<PixelDocument>): string => join(stage.dir, 'drawn-runs')
const runNotesPath = (stage: StageStore<PixelDocument>, runId: string): string => join(runNotesDir(stage), `${runId}.json`)

/** What a drawing run's sheet gave: the cuts that got a picture (리뷰 4: an empty cell takes nothing) and the fit notes. */
interface DrawnRunNotes {
  taken: string[]
  notes: Record<string, string[]>
  fitWarnings?: string[]
}

async function readRunNotes(stage: StageStore<PixelDocument>, runId: string): Promise<DrawnRunNotes | null> {
  const path = runNotesPath(stage, runId)
  if (!await exists(path)) return null
  const saved = await readJson(path) as Partial<DrawnRunNotes>
  return Array.isArray(saved.taken) ? { taken: saved.taken, notes: saved.notes ?? {}, fitWarnings: saved.fitWarnings } : null
}

export async function drawnFitWarnings(stage: StageStore<PixelDocument>, runId: string): Promise<string[]> {
  return (await readRunNotes(stage, runId))?.fitWarnings ?? []
}

/** A sheet's receipt survives edits to the cut that it supplied. Only accepted runs use these receipts for retry. */
export async function drawnRunReceipts(stage: StageStore<PixelDocument>): Promise<Record<string, string[]>> {
  const dir = runNotesDir(stage)
  if (!await exists(dir)) return {}
  const files = (await readdir(dir)).filter((name) => name.endsWith('.json'))
  const receipts = await Promise.all(files.map(async (name) => {
    const runId = name.slice(0, -5)
    const receipt = await readRunNotes(stage, runId)
    return receipt ? [[runId, receipt.taken] as const] : []
  }))
  return Object.fromEntries(receipts.flat())
}

/**
 * After `python motion.py draw-fit`: apply each occupied cell to its cut as listed in the saved sheet spec.
 * The notes go to the stage folder by run, for `acceptDrawnRun`.
 */
export async function readDrawnResult(asset: AssetHandle, stage: StageStore<PixelDocument>, run: DrawnRun, folder: string, runId: string | undefined): Promise<PixelDocument> {
  const report = JSON.parse(await readFile(join(folder, 'import.json'), 'utf8')) as FitReport
  const spec = JSON.parse(await readFile(join(folder, 'motion.json'), 'utf8')) as SheetSpec
  const current = (await stage.readDraft()).document
  const document = asDrawnDocument(current)
  const layer = drawnLayer(document)!
  const pictures: (Cel | null)[] = []
  for (const [i, cut] of report.cuts.entries()) {
    if (!cut.drawn) { pictures.push(null); continue }
    const bytes = await readFile(join(folder, `frame-${i + 1}.png`))
    const image = decodePng(bytes)
    if (image.width !== document.width || image.height !== document.height) {
      throw new Error(`${i + 1}번 칸이 캔버스 크기와 다릅니다.`)
    }
    pictures.push({ image: await asset.blobs.put(bytes, 'png'), x: 0, y: 0, z: 0 })
  }
  const notes: Record<string, string[]> = {}
  const fitWarnings: string[] = []
  const taken: string[] = []
  const cellOf = new Map(spec.cuts.map(({ cutId }, i) => [cutId, i]))
  for (const id of run.cuts) {
    const cell = cellOf.get(id)
    if (cell === undefined) continue
    const picture = pictures[cell]
    if (!picture) continue
    layer.cels[id] = picture
    taken.push(id)
    const cut = report.cuts[cell]
    const said = fitNotes(cut)
    if (said.length) notes[id] = said
    if (cut.clipped || cut.touches || cut.sizeOff || cut.belowFloor) fitWarnings.push(`${cutNumber(current, id)}번 컷 · ${said.join(' · ')}`)
  }
  if (!pictures.some(Boolean)) throw new Error('받은 시트의 모든 칸이 비었습니다.')
  if (runId) await writeJsonAtomic(runNotesPath(stage, runId), { taken, notes, fitWarnings } as unknown as JsonValue)
  return document
}

/**
 * 리뷰 6: the result screen's 「적용 후」 picture, made like accepting: the newest draft with only the cuts the run drew.
 * A result without its run notes (not a drawing run) is shown as it is.
 */
export async function drawnAfterDocument(asset: AssetHandle, stageId: string, runId: string, result: PixelDocument): Promise<PixelDocument> {
  const stage = new StageStore<PixelDocument>(asset, stageId)
  const saved = await readRunNotes(stage, runId)
  const got = drawnLayer(result)
  if (!saved || !got || !await stage.hasDraft()) return result
  const next = asDrawnDocument((await stage.readDraft()).document)
  const layer = drawnLayer(next)!
  for (const id of saved.taken) if (got.cels[id] && next.frames.some((frame) => frame.id === id)) layer.cels[id] = got.cels[id]!
  return next
}

/**
 * Takes a drawing run's cuts (4-4 7): on the newest draft, not the one the run started from, so cuts a person painted
 * meanwhile stay. The cuts with returned pictures must still have the pose and picture they were sent with. One edit: the cuts' pictures,
 * an 「이전 그림」 reference per cut that had one, and `drawn.json`.
 */
export async function acceptDrawnRun(asset: AssetHandle, stage: StageStore<PixelDocument>, run: DrawnRun, result: PixelDocument, runId: string, guard?: () => void): Promise<boolean> {
  const got = drawnLayer(result)
  const saved = await readRunNotes(stage, runId)
  // 리뷰 4: only the cuts that got a picture; a cut whose cell came back empty keeps its picture and record (and so a
  // painted cut stays painted). Without the run notes, a cut counts when its picture is not the one sent.
  const taken = run.cuts.filter((id) => got?.cels[id] && (saved ? saved.taken.includes(id) : celHash(result, id) !== run.sent[id]?.cel))
  if (!taken.length) return false
  const current = (await stage.readDraft()).document
  const changed = taken.filter((id) => {
    const sent = run.sent[id]
    return !sent || poseHash(current, id) !== sent.pose || celHash(current, id) !== sent.cel
  })
  if (changed.length) {
    throw new Error(`보낸 뒤 ${changed.map((id) => `${cutNumber(current, id)}번`).join(', ')} 컷을 고쳐 결과를 넣지 않았습니다. 다시 그려 주세요.`)
  }
  const next = asDrawnDocument(current)
  const layer = drawnLayer(next)!
  const at = new Date().toISOString()
  const notes = saved?.notes ?? {}
  const record = await readDrawn(stage)
  const entries: Record<string, DrawnCut> = { ...record.cuts }
  const references: ReferenceLayer[] = []
  for (const id of taken) {
    const old = layer.cels[id]
    const restoredAt = record.cuts[id]?.restoredAt
    if (old) references.push({ kind: 'reference', id: previousId(id), name: `이전 그림 · ${cutNumber(next, id)}번 컷`, visible: false, frameId: id, image: old.image, x: old.x, y: old.y })
    layer.cels[id] = got!.cels[id]!
    entries[id] = {
      by: 'ai', pose: poseHash(next, id), cel: celHash(next, id)!, runId, at,
      ...(restoredAt && { restoredAt }), ...(notes[id]?.length ? { notes: notes[id] } : {})
    }
  }
  const replaced = new Set(references.map(({ id }) => id))
  next.layers = [...next.layers.filter((item) => !replaced.has(item.id)), ...references]
  const changes: EditChange[] = [{ type: 'value', path: ['layers'], before: current.layers as unknown as JsonValue, after: next.layers as unknown as JsonValue }]
  await ensureDrawnFile(stage)
  await stage.saveEdit({
    author: `run:${runId}`, reason: '컷 그리기', baseHash: documentHash(current), changes, guard,
    linked: [{ name: DRAWN_FILE, after: { ...record, cuts: entries } as unknown as JsonValue }]
  })
  return true
}

/**
 * 「새로 그리기로 바꾸기」 (사용자 결정 4, design 6): one edit hides the rig layer, adds the empty 「그린 컷」 layer, fills
 * the cuts that are the 기준 그림 and sets `picture: 'drawn'`; undo takes the motion back to turned parts.
 */
/** Why a motion cannot become a drawn one, or null. */
export function switchProblem(settings: MotionSettings, doc: PixelDocument | null): string | null {
  if (settings.plan.kind !== 'rig') return '캐릭터 리그 동작만 새로 그리기로 바꿀 수 있습니다.'
  if (isDrawn(settings)) return '이미 새로 그리는 동작입니다.'
  if (settings.plan.rig?.reconstructed) return '부위 리그 폴더에서 되살린 동작은 새로 그리기로 바꾸지 못합니다. 보이는 부위 그림으로 바닥 닿음을 판정하기 때문입니다.'
  if (!doc) return '바꿀 동작 작업본이 없습니다. 먼저 동작을 지어 주세요.'
  if (findRigLayer(doc)?.parts.some((part) => part.role === 'fx')) return '이펙트 부위가 있는 동작은 새로 그리기로 바꾸지 못합니다.'
  return null
}

export async function switchToDrawn(asset: AssetHandle, stage: StageStore<PixelDocument>, settings: MotionSettings, settingsFile: string, seenDraftHash: string | null, source: PixelDocument): Promise<void> {
  const draft = await stage.hasDraft() ? await stage.readDraft() : null
  const problem = switchProblem(settings, draft?.document ?? null)
  if (problem) throw new Error(problem)
  if (documentHash(draft!.document) !== seenDraftHash) throw new Error('보고 있던 작업본이 바뀌었습니다. 다시 보고 바꿔 주세요.')
  const before = draft!.document
  const { document, entries } = await fillBaseCuts(asset, source, before)
  await ensureDrawnFile(stage)
  const changes: EditChange[] = [{ type: 'value', path: ['layers'], before: before.layers as unknown as JsonValue, after: document.layers as unknown as JsonValue }]
  await stage.saveEdit({
    author: 'human', reason: '새로 그리기로 바꾸기', baseHash: documentHash(before), changes,
    linked: [
      { name: settingsFile, after: { ...settings, picture: 'drawn' } as unknown as JsonValue },
      { name: DRAWN_FILE, after: { version: 1, cuts: entries, switchedAt: new Date().toISOString() } as unknown as JsonValue }
    ]
  })
}

/** The 「그린 컷」 words of every cut, for a run's summary or a note: 「그림 5컷 · 기준 그대로 1컷 · 아직 안 그림 0컷」. */
export function drawnCounts(doc: PixelDocument, record: DrawnRecord): string {
  const states = doc.frames.map(({ id }) => cutStatus(doc, record, id))
  const count = (state: DrawnCutState): number => states.filter((s) => s.state === state).length
  const hand = states.filter((s) => s.handEdited).length
  return [`그림 ${count('drawn')}컷`, `기준 그대로 ${count('base')}컷`, `아직 안 그림 ${count('missing')}컷`, ...(hand ? [`손질함 ${hand}컷`] : [])].join(' · ')
}
