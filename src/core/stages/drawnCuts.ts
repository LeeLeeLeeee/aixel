/**
 * W71 새로 그리기 동작 (design `_lead/w71/design.md`): a rig motion whose cuts an AI draws anew. The app builds each
 * cut's pose picture with the rig (the rig layer, kept hidden: a reference, never the result), and the AI draws the
 * cut on the 「그린 컷」 pixel layer looking at the 기준 그림, the pose picture and the 모형. A cut whose pose picture is
 * the 기준 그림 cell for cell takes the 기준 pixels as they are (사용자 결정 2).
 *
 * `drawn.json` beside the draft keeps, per cut, the pose and picture hashes the cut was drawn with: 「손질함」 and
 * 「자세가 바뀜」 are read by comparing them with the draft (4-2), and the file goes back and forth with undo (`linked`).
 */
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { type DrawnCutState, type DrawnCutView, type MotionPicture } from '../../shared/motions'
import type { DrawCutsJob, RunTask } from '../../shared/runs'
import type { AssetHandle } from '../asset'
import type { EditChange } from '../edits'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import type { JsonValue } from '../../shared/json'
import { motionSheet } from '../mannequinSheet'
import type { LayerKind, PixelDocument, PixelLayer, ReferenceLayer, RigPartLayer } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { findRigLayer } from '../methods/pixel/rigChanges'
import { encodePng, type Rgba } from '../png'
import { documentHash, StageStore } from '../stage'
import { holdModelPose } from '../../shared/heldArm'
import { heldArmOf } from './heldArm'
import { motionReferenceImage, type MotionSettings } from './motions'
import { pngUrl } from './pictures'
import { motionModelContext } from './shortShapes'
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

const cutNumber = (doc: PixelDocument, id: string): number => doc.frames.findIndex((frame) => frame.id === id) + 1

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

