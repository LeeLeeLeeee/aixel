import { rm, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { FinishChange } from '../shared/kinds'
import type { CellPoint } from '../shared/stages'
import type { OverlapCell, OverlapPick, RunCell } from '../shared/runs'
import type { AssetHandle } from './asset'
import type { EditBundle, EditChange } from './edits'
import { canonicalJson } from './hash'
import type { JsonValue } from './json'
import { readJson, writeJsonAtomic } from './fsx'
import type { MethodContext } from './method'
import type { CellEdit, CellsChange } from './methods/pixel/cells'
import { parsePixelDocument, type Cel, type FxLayer, type PixelDocument, type PixelLayer } from './methods/pixel/document'
import { layerGrid } from './methods/pixel/grid'
import { cutNumbers } from './methods/pixel/rigChanges'
import { rigScope } from './methods/pixel/rigScope'
import { PREVIEW_KINDS, renderFrame } from './methods/pixel/render'
import { modelPreview } from './methods/pixel/mannequin'
import { wordJosa } from '../shared/korean'
import { compareFinish, finishTake, readFinish } from './kinds/finishChanges'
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
  /** M5: what the AI changed in the rig (rig layers, ramps, palette). Taken whole, and only when the person's rig is
   * still as the run found it (no merging of rig edits in M5). */
  rig: RigComparison
  /** M6a: what the AI changed in the finishing values (m6a-kinds.md 2-5), or null. Taken whole with the cells, and
   * only when the person's values are still as the run found them. */
  finish: FinishChange | null
}

export interface RigComparison {
  changed: boolean
  /** One plain line: 「부위 2개, 컷 3개가 바뀜」. */
  summary: string
  parts: string[]
  cuts: string[]
  /** Why the rig change cannot go in now (the person changed the rig meanwhile), or null. */
  blocked: string | null
}

/** The rig share of a document: what the rig tools change. */
function rigState(doc: PixelDocument): string {
  const rig = doc.layers.filter((layer) => layer.kind === 'rig-part').map(({ orderOffset: _offset, ...layer }) => layer)
  return canonicalJson({ rig, ramps: doc.ramps ?? null, palette: doc.palette })
}

export function compareRig(base: PixelDocument, ai: PixelDocument, mine: PixelDocument): RigComparison {
  if (rigState(base) === rigState(ai)) return { changed: false, summary: '', parts: [], cuts: [], blocked: null }
  const scope = rigScope(base, ai)
  const parts = [...scope.parts]
  const cuts = [...scope.cuts]
  const words = [parts.length > 0 ? `부위 ${parts.length}개` : '', cuts.length > 0 ? `컷 ${cutNumbers(base, cuts)}` : '', scope.whole ? '문서 전체(램프, 팔레트, 관절)' : '',
    scope.mannequin.length > 0 ? `모형(${scope.mannequin.join(', ')})` : ''].filter(Boolean)
  const blocked = rigState(base) === rigState(mine) ? null : '실행을 시작한 뒤 이 리그를 고쳐서 AI의 리그 편집은 넣을 수 없습니다. 칸만 받거나 실행을 다시 하세요'
  // The particle follows the last word outside brackets: 「부위 2개가」, 「모형(…)이」.
  const text = words.join(', ') || '리그'
  return { changed: true, summary: `${text}${wordJosa(text.replace(/\([^)]*\)$/, ''), '이', '가')} 바뀜`, parts, cuts, blocked }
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
  const out: RunComparison = {
    aiCells: [], mineCount: 0, overlaps: [], problems: [], rig: compareRig(base, ai, mine),
    finish: compareFinish(readFinish(base), readFinish(ai), readFinish(mine))
  }
  if (ai.width !== base.width || ai.height !== base.height || mine.width !== base.width || mine.height !== base.height) {
    out.problems.push(`캔버스 크기가 달라 칸으로 견줄 수 없습니다(처음 ${base.width}×${base.height}, AI ${ai.width}×${ai.height}, 지금 ${mine.width}×${mine.height})`)
    return out
  }
  const baseLayers = new Map(celLayers(base).map((l) => [l.id, l]))
  const mineLayers = new Map(celLayers(mine).map((l) => [l.id, l]))
  const frames = base.frames.map((f) => f.id)
  // Where the person painted on their own (frame, place → layer and colour), to find the AI on another layer there.
  const painted = new Map<string, { layerId: string; colour: string | null }[]>()
  const paint = (layerId: string, frameId: string, x: number, y: number, colour: string | null): void => {
    const key = `${frameId}|${x}|${y}`
    painted.set(key, [...painted.get(key) ?? [], { layerId, colour }])
  }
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
        else if (mineChanged && !aiChanged) {
          out.mineCount++
          paint(aiLayer.id, frameId, cell.x, cell.y, mineNow)
        }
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
      m.cells.forEach((c, i) => {
        if (c === (b ? b.cells[i] : null)) return
        out.mineCount++
        paint(mineLayer.id, frameId, i % m.width, Math.floor(i / m.width), c)
      })
    }
  }
  // W74 fix9 리뷰 1: the AI on one layer and the person on another at one place, in different colours: one hides the
  // other once both are in, so the place is a 겹친 칸 to pick (내 것: the AI cell is left out).
  out.aiCells = out.aiCells.filter((cell) => {
    const other = painted.get(`${cell.frameId}|${cell.x}|${cell.y}`)?.find(({ layerId, colour }) => layerId !== cell.layerId && colour !== cell.ai)
    if (!other) return true
    out.overlaps.push({ ...cell, mine: other.colour, mineLayerId: other.layerId })
    return false
  })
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
  /** Take the cells and drop the AI's rig edit and finishing values (the person changed them meanwhile, promise 7, 2-5). */
  cellsOnly?: boolean
}

/**
 * Puts the AI's cells into the stage draft as one edit bundle by the run: every AI-only cell, and each overlap
 * the person picked `ai` for, with the AI's rig edit and finishing values when the person left those alone. The
 * person's own cells stay. Missing picks refuse it; so does a stage draft that changed since `draftHash` (the core
 * checks it under the lock, with each cell's colour and the finishing values as `before`).
 */
export async function takeRun(input: TakeRunInput): Promise<{ bundle: EditBundle | null; taken: number; rig: boolean; finish: boolean; skipped: number }> {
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
  const wanted = [
    ...cmp.aiCells.map((c) => ({ ...c, before: c.base })),
    ...cmp.overlaps.filter((o) => picks.get(cellKey(o)) === 'ai').map((o) => ({ ...o, before: o.mineLayerId ? o.base : o.mine }))
  ]
  const withRig = cmp.rig.changed && !input.cellsOnly
  if (withRig && cmp.rig.blocked) throw new Error(cmp.rig.blocked)
  // Without the AI's palette edit, a cell in a colour only that edit added cannot go in.
  const take = withRig ? wanted : wanted.filter((c) => c.ai === null || mine.palette.includes(c.ai))
  const skipped = wanted.length - take.length
  const rigChanges = withRig ? rigTakeChanges(mine, input.ai) : []
  if (cmp.finish && !cmp.finish.takeable && !input.cellsOnly) throw new Error(cmp.finish.why ?? 'AI가 정한 마무리 값을 넣을 수 없습니다')
  const finishChange = input.cellsOnly ? null : finishTake(readFinish(input.base), readFinish(input.ai), mine)
  const valueChanges = finishChange ? [...rigChanges, finishChange] : rigChanges
  if (take.length === 0 && valueChanges.length === 0) return { bundle: null, taken: 0, rig: false, finish: false, skipped }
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
    // Palette first, so cells in a colour the AI's ramp edit added are inside the palette when they go in.
    changes: [...valueChanges, ...groups.values()],
    guard: input.guard
  })
  return { bundle: saved?.bundle ?? null, taken: take.length, rig: rigChanges.length > 0, finish: finishChange !== null, skipped }
}

const json = (value: unknown): JsonValue => structuredClone(value) as JsonValue

/** The AI's rig layers, ramps and palette put over the person's (which still equal the run's start). */
function rigTakeChanges(mine: PixelDocument, ai: PixelDocument): EditChange[] {
  const out: EditChange[] = []
  if (canonicalJson(mine.palette) !== canonicalJson(ai.palette)) out.push({ type: 'value', path: ['palette'], before: json(mine.palette), after: json(ai.palette) })
  if (canonicalJson(mine.ramps ?? null) !== canonicalJson(ai.ramps ?? null)) out.push({ type: 'value', path: ['ramps'], before: json(mine.ramps ?? null), after: json(ai.ramps ?? null) })
  for (const layer of ai.layers) {
    if (layer.kind !== 'rig-part') continue
    const index = mine.layers.findIndex((l) => l.id === layer.id)
    if (index < 0) throw new Error(`그사이 부위 레이어 ${layer.name}을(를) 지워 AI의 리그 편집을 넣을 곳이 없습니다`)
    const { orderOffset: _offset, ...rig } = layer
    const orderOffset = mine.layers[index].orderOffset
    const after = { ...rig, ...(orderOffset === undefined ? {} : { orderOffset }) }
    if (canonicalJson(mine.layers[index]) === canonicalJson(after)) continue
    out.push({ type: 'value', path: ['layers', index], before: json(mine.layers[index]), after: json(after) })
  }
  return out
}

/** The shown frame drawn as a PNG data URL, for the before/after slider. */
export async function previewDataUrl(doc: PixelDocument, ctx: MethodContext, frameId = doc.frames[0].id): Promise<string> {
  // 모형: the guide over the picture, so the slider shows what the run changed in the model.
  const image = await modelPreview(doc, ctx) ?? await renderFrame(doc, ctx, frameId, PREVIEW_KINDS)
  return `data:image/png;base64,${encodePng(image).toString('base64')}`
}
