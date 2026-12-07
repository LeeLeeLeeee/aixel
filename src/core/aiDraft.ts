import { rm, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { CellPoint } from '../shared/stages'
import type { OverlapCell, OverlapPick, RunCell } from '../shared/runs'
import type { AssetHandle } from './asset'
import type { EditBundle } from './edits'
import { readJson, writeJsonAtomic } from './fsx'
import type { MethodContext } from './method'
import type { CellEdit, CellsChange } from './methods/pixel/cells'
import { parsePixelDocument, type Cel, type FxLayer, type PixelDocument, type PixelLayer } from './methods/pixel/document'
import { layerGrid } from './methods/pixel/grid'
import { PREVIEW_KINDS, renderFrame } from './methods/pixel/render'
import { encodePng } from './png'
import { documentHash, StageStore } from './stage'

/**
 * The AI draft (plan 4-6): one run writes only to its own copy of a stage draft, kept beside the stage at
 * `stages/<stageId>/ai/<runId>/` (its own draft.json, edits and lock; the asset's blobs are shared). The copy's
 * starting document is kept as `base.json`, so the result can be split into the AI's cells, the person's cells
 * meanwhile, and the cells both changed (겹친 칸).
 */
export function aiDraftStageId(stageId: string, runId: string): string {
  if (!/^[\w.-]+$/.test(runId)) throw new Error(`실행 ID에 쓸 수 없는 글자가 있습니다: ${runId}`)
  return `${stageId}/ai/${runId}`
}

export function openAiDraft(asset: AssetHandle, stageId: string, runId: string): StageStore<PixelDocument> {
  return new StageStore<PixelDocument>(asset, aiDraftStageId(stageId, runId))
}

function basePath(store: StageStore<PixelDocument>): string {
  return join(store.dir, 'base.json')
}

/** Makes the run's copy from `base` and returns its hash (the result's `baseHash`). */
export async function createAiDraft(asset: AssetHandle, stageId: string, runId: string, base: PixelDocument): Promise<string> {
  const store = openAiDraft(asset, stageId, runId)
  const draft = await store.createDraft(base, `run:${runId}`)
  await writeJsonAtomic(basePath(store), { document: draft.document })
  return documentHash(draft.document)
}

export async function readAiBase(asset: AssetHandle, stageId: string, runId: string): Promise<PixelDocument> {
  const raw = await readJson(basePath(openAiDraft(asset, stageId, runId)))
  if (raw === null || typeof raw !== 'object' || !('document' in raw)) throw new Error('AI 작업본의 시작 문서(base.json)가 올바르지 않습니다')
  return parsePixelDocument(raw.document)
}

/** Throws the copy away (accepted, discarded, failed or canceled runs); the run record stays elsewhere. */
export async function removeAiDraft(asset: AssetHandle, stageId: string, runId: string): Promise<void> {
  const dir = openAiDraft(asset, stageId, runId).dir
  await rm(dir, { recursive: true, force: true })
  // The `ai/` folder goes too once no run's copy is left in it.
  await rmdir(dirname(dir)).catch(() => undefined)
}

// ---------- comparing ----------

export interface RunComparison {
  /** Cells only the AI changed. */
  aiCells: RunCell[]
  /** Cells only the person changed meanwhile. */
  mineCount: number
  /** Cells both changed to different colours. */
  overlaps: OverlapCell[]
  /** Why the AI draft cannot be taken into the stage draft as cells (a layer the person removed, a resized canvas). */
  problems: string[]
}

type CelLayer = PixelLayer | FxLayer

function celLayers(doc: PixelDocument): CelLayer[] {
  return doc.layers.filter((l): l is CelLayer => l.kind === 'pixel' || l.kind === 'fx')
}

function sameCel(a: Cel | undefined, b: Cel | undefined): boolean {
  if (!a || !b) return a === b
  return a.image.hash === b.image.hash && a.x === b.x && a.y === b.y && a.z === b.z
}

/**
 * Splits what changed since the copy, cell by cell, per layer and frame (only pixel and fx layers hold cells).
 * `base` is the copy's start, `ai` the AI draft now, `mine` the stage draft now.
 */
export async function compareRun(base: PixelDocument, ai: PixelDocument, mine: PixelDocument, ctx: MethodContext): Promise<RunComparison> {
  const out: RunComparison = { aiCells: [], mineCount: 0, overlaps: [], problems: [] }
  if (ai.width !== base.width || ai.height !== base.height || mine.width !== base.width || mine.height !== base.height) {
    out.problems.push(`캔버스 크기가 달라 칸으로 견줄 수 없습니다(처음 ${base.width}×${base.height}, AI ${ai.width}×${ai.height}, 지금 ${mine.width}×${mine.height})`)
    return out
  }
  const baseLayers = new Map(celLayers(base).map((l) => [l.id, l]))
  const mineLayers = new Map(celLayers(mine).map((l) => [l.id, l]))
  const frames = base.frames.map((f) => f.id)
  for (const aiLayer of celLayers(ai)) {
    const baseLayer = baseLayers.get(aiLayer.id)
    if (!baseLayer) {
      out.problems.push(`AI 작업본에 처음에 없던 레이어가 있습니다: ${aiLayer.name}`)
      continue
    }
    const mineLayer = mineLayers.get(aiLayer.id)
    for (const frameId of frames) {
      const aiSame = sameCel(aiLayer.cels[frameId], baseLayer.cels[frameId])
      const mineSame = mineLayer ? sameCel(mineLayer.cels[frameId], baseLayer.cels[frameId]) : false
      if (aiSame && mineSame) continue
      if (!mineLayer) {
        if (!aiSame) out.problems.push(`그사이 레이어 ${aiLayer.name}을(를) 지워 AI가 고친 칸을 넣을 곳이 없습니다`)
        continue
      }
      const [b, a, m] = await Promise.all([layerGrid(base, ctx, baseLayer, frameId), layerGrid(ai, ctx, aiLayer, frameId), layerGrid(mine, ctx, mineLayer, frameId)])
      for (let i = 0; i < b.cells.length; i++) {
        const was = b.cells[i]
        const aiNow = a.cells[i]
        const mineNow = m.cells[i]
        const aiChanged = aiNow !== was
        const mineChanged = mineNow !== was
        if (!aiChanged && !mineChanged) continue
        const cell = { layerId: aiLayer.id, frameId, x: i % b.width, y: Math.floor(i / b.width), base: was, ai: aiNow }
        if (aiChanged && !mineChanged) out.aiCells.push(cell)
        else if (mineChanged && !aiChanged) out.mineCount++
        else if (aiNow !== mineNow) out.overlaps.push({ ...cell, mine: mineNow })
      }
    }
  }
  // Layers the person changed that the AI draft does not have count as the person's cells too.
  const aiIds = new Set(celLayers(ai).map((l) => l.id))
  for (const mineLayer of mineLayers.values()) {
    const baseLayer = baseLayers.get(mineLayer.id)
    if (aiIds.has(mineLayer.id)) continue
    for (const frameId of frames) {
      if (baseLayer && sameCel(mineLayer.cels[frameId], baseLayer.cels[frameId])) continue
      const m = await layerGrid(mine, ctx, mineLayer, frameId)
      const b = baseLayer ? await layerGrid(base, ctx, baseLayer, frameId) : null
      out.mineCount += m.cells.filter((c, i) => c !== (b ? b.cells[i] : null)).length
    }
  }
  return out
}

/** `painted` redo: changed cells outside the painted area, as composite cells (one per place). */
export function outsidePainted(cells: { x: number; y: number }[], painted: CellPoint[]): CellPoint[] {
  const inside = new Set(painted.map((p) => `${p.x},${p.y}`))
  const seen = new Set<string>()
  const out: CellPoint[] = []
  for (const c of cells) {
    const key = `${c.x},${c.y}`
    if (inside.has(key) || seen.has(key)) continue
    seen.add(key)
    out.push({ x: c.x, y: c.y })
  }
  return out
}

// ---------- taking the result in ----------

const cellKey = (c: { layerId: string; frameId: string; x: number; y: number }): string => `${c.layerId}|${c.frameId}|${c.x}|${c.y}`

export interface TakeRunInput {
  stage: StageStore<PixelDocument>
  base: PixelDocument
  ai: PixelDocument
  ctx: MethodContext
  runId: string
  /** The stage draft hash the person looked at; a draft changed since is refused under the stage lock. */
  draftHash: string
  picks: OverlapPick[]
  reason: string
  /** Runs under the stage lock before anything is written (the run must still be acceptable). */
  guard?: () => void
}

/**
 * Puts the AI's cells into the stage draft as one edit bundle by the run: every AI-only cell, and each overlap
 * the person picked `ai` for. The person's own cells stay. Missing picks refuse it; so does a stage draft that
 * changed since `draftHash` (the core checks it under the lock, with each cell's colour as `before`).
 */
export async function takeRun(input: TakeRunInput): Promise<{ bundle: EditBundle | null; taken: number }> {
  const draft = await input.stage.readDraft()
  const mine = draft.document
  if (documentHash(mine) !== input.draftHash) throw new Error('결과를 본 뒤 작업본이 바뀌었습니다. 결과를 다시 보고 받아들여 주세요')
  const cmp = await compareRun(input.base, input.ai, mine, input.ctx)
  if (cmp.problems.length > 0) throw new Error(`AI 작업본을 칸으로 넣을 수 없습니다: ${cmp.problems.join(' / ')}`)
  const picks = new Map(input.picks.map((p) => [cellKey(p), p.keep]))
  const missing = cmp.overlaps.filter((o) => !picks.has(cellKey(o)))
  if (missing.length > 0) {
    const shown = missing.slice(0, 5).map((o) => `(${o.x},${o.y})`).join(', ')
    throw new Error(`겹친 칸 ${missing.length}개를 아직 고르지 않았습니다: ${shown}${missing.length > 5 ? ' …' : ''}. 칸마다 내 것이나 AI 것을 골라 주세요`)
  }
  // `before` is the stage draft's colour now: the base colour where the person did not touch the cell.
  const take = [
    ...cmp.aiCells.map((c) => ({ ...c, before: c.base })),
    ...cmp.overlaps.filter((o) => picks.get(cellKey(o)) === 'ai').map((o) => ({ ...o, before: o.mine }))
  ]
  if (take.length === 0) return { bundle: null, taken: 0 }
  const groups = new Map<string, CellsChange>()
  for (const c of take) {
    const key = `${c.layerId}|${c.frameId}`
    const change = groups.get(key) ?? { type: 'cells', layerId: c.layerId, frameId: c.frameId, cells: [] as CellEdit[] }
    change.cells.push({ x: c.x, y: c.y, before: c.before, after: c.ai })
    groups.set(key, change)
  }
  const saved = await input.stage.saveEdit({
    author: `run:${input.runId}`,
    reason: input.reason,
    baseHash: input.draftHash,
    changes: [...groups.values()],
    guard: input.guard
  })
  return { bundle: saved?.bundle ?? null, taken: take.length }
}

/** The first frame drawn as a PNG data URL, for the before/after slider. */
export async function previewDataUrl(doc: PixelDocument, ctx: MethodContext): Promise<string> {
  const image = await renderFrame(doc, ctx, doc.frames[0].id, PREVIEW_KINDS)
  return `data:image/png;base64,${encodePng(image).toString('base64')}`
}
