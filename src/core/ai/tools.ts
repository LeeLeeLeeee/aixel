import { z } from 'zod'
import { openAsset, type AssetHandle } from '../asset'
import { isValueChange, type Author } from '../edits'
import { openLibrary } from '../library'
import type { MethodContext } from '../method'
import type { CellEdit, CellsChange } from '../methods/pixel/cells'
import { checkPixelDocument } from '../methods/pixel/checks'
import type { FxLayer, PixelDocument, PixelLayer } from '../methods/pixel/document'
import { setFrameDurations, tagsOf } from '../methods/pixel/frameChanges'
import { gridFromRgba } from '../methods/pixel/grid'
import { copyRect, floodFill, pasteEdits, replaceColor, type Grid } from '../methods/pixel/tools'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { encodePng, type Rgba } from '../png'
import { documentHash, StageStore } from '../stage'
import type { RunKey } from './keys'
import { finishTools } from './finishTools'
import { autoScale, boundsAround, clampRect, crop, enlarge, layerFrameImage, sideBySide, textGrid, type Backdrop } from './view'

/**
 * Who is calling: the run key and whether it is still live. A cut key stops the call before it writes: the
 * check runs again under the stage lock, just before the draft is written. `track` wraps each save so cutting
 * the key off can wait for a save already under way.
 */
export interface ToolContext {
  key: RunKey
  isLive(): boolean
  track?<T>(work: () => Promise<T>): Promise<T>
  /** Told about each refused call (the run record lists them: 열쇠 밖 에셋, 팔레트 밖 색, …). */
  onError?(tool: string, message: string): void
}

export interface ToolImage {
  label: string
  png: Buffer
}

export interface ToolOutput {
  text: string
  images: ToolImage[]
  /** Set by pixel_checks: a check that stops confirming failed. */
  blocking?: boolean
}

export interface AiTool {
  name: string
  title: string
  description: string
  readOnly: boolean
  input: z.ZodRawShape
  run(ctx: ToolContext, args: unknown): Promise<ToolOutput>
}

function defineTool<S extends z.ZodRawShape>(tool: {
  name: string
  title: string
  description: string
  readOnly: boolean
  input: S
  run(ctx: ToolContext, args: z.infer<z.ZodObject<S>>): Promise<ToolOutput>
}): AiTool {
  const schema = z.object(tool.input).strict()
  return { ...tool, run: (ctx, args) => tool.run(ctx, schema.parse(args ?? {})) }
}

// ---------- shared arguments ----------

const hex = z
  .string()
  .transform((s) => s.trim().toLowerCase())
  .refine((s) => /^#[0-9a-f]{6}$/.test(s), '색은 #rrggbb 꼴입니다')
const colorOrClear = z.union([hex, z.null()])
const int = z.number().int()
const rectArg = z.object({ x: int.min(0), y: int.min(0), width: int.min(1), height: int.min(1) }).strict()
const assetArg = z.string().optional().describe('에셋 ID. 열쇠에 에셋이 하나면 비워도 됩니다')
const frameArg = z.string().optional().describe('컷 ID(프레임 ID). 비우면 첫 컷')
const baseHashArg = z.string().min(1).describe('pixel_read나 직전 편집 결과가 준 문서 해시. 그사이 문서가 바뀌었으면 거절됩니다')
const reasonArg = z.string().trim().min(1).describe('고치는 이유(한국어 한 줄). 기록에 남습니다')

const MAX_GRID_CELLS = 128 * 128

// ---------- access ----------

interface Target {
  asset: AssetHandle
  /** The draft the key may touch: the run's AI draft when the key names one, else the stage draft. */
  stage: StageStore<PixelDocument>
  /** The stage itself, for its confirmed versions (read only). */
  versions: StageStore<PixelDocument>
  ctx: MethodContext
}

function author(key: RunKey): Author {
  return `run:${key.runId}`
}

function assertLive(ctx: ToolContext): void {
  if (!ctx.isLive()) throw new Error('끊긴 열쇠입니다. 이 실행은 더 고칠 수 없습니다')
}

/** Opens an asset the key allows (promise 8). Anything outside the key is refused before any file is read. */
async function target(ctx: ToolContext, assetId: string | undefined): Promise<Target> {
  assertLive(ctx)
  const { key } = ctx
  const id = assetId ?? (key.assets.length === 1 ? key.assets[0] : undefined)
  if (!id) throw new Error(`에셋 ID를 적어 주세요. 이 열쇠의 에셋: ${key.assets.join(', ')}`)
  if (!key.assets.includes(id)) throw new Error(`열쇠 밖 에셋입니다: ${id}`)
  const asset = await openAsset(await openLibrary(key.libraryRoot), id)
  if (asset.meta.method !== 'pixel') throw new Error(`픽셀 에셋이 아닙니다(${asset.meta.method})`)
  const versions = new StageStore<PixelDocument>(asset, key.stageId)
  const stage = key.aiDraft ? new StageStore<PixelDocument>(asset, key.aiDraft) : versions
  if (!(await stage.hasDraft())) {
    throw new Error(key.aiDraft ? `${asset.meta.name}: 이 실행의 AI 작업본이 없습니다(버렸거나 받아들인 실행)` : `${asset.meta.name}: ${key.stageId} 단계에 작업본이 없습니다`)
  }
  return { asset, stage, versions, ctx: { blobs: asset.blobs } }
}

function requireEdit(ctx: ToolContext): void {
  if (ctx.key.permission !== 'edit') throw new Error('이 열쇠는 읽기만 됩니다')
}

function frameOf(doc: PixelDocument, frameId: string | undefined): string {
  const id = frameId ?? doc.frames[0].id
  if (!doc.frames.some((f) => f.id === id)) throw new Error(`없는 프레임: ${id}. 있는 프레임: ${doc.frames.map((f) => f.id).join(', ')}`)
  return id
}

/** The cut an edit tool changes: it must exist and, when the key names cuts, be one of them. */
function editFrame(ctx: ToolContext, doc: PixelDocument, frameId: string | undefined): string {
  if (ctx.key.scope?.cells === false) throw new Error('이 실행은 그림 칸을 바꿀 수 없습니다.')
  const cuts = ctx.key.cuts
  const id = frameOf(doc, frameId ?? (cuts ? doc.frames.find((f) => cuts.includes(f.id))?.id : undefined))
  assertCut(ctx, doc, id)
  return id
}

function assertCut(ctx: ToolContext, doc: PixelDocument, frameId: string): void {
  const cuts = ctx.key.cuts
  if (!cuts || cuts.includes(frameId)) return
  const allowed = cuts.map((id) => `${doc.frames.findIndex((f) => f.id === id) + 1}번(${id})`).join(', ')
  throw new Error(`이 실행은 컷 ${allowed}만 고칩니다. ${doc.frames.findIndex((f) => f.id === frameId) + 1}번 컷(${frameId})은 잠겨 있습니다`)
}

/** Cut list for reading: place, cut ID, time and the motions it belongs to. */
function describeCuts(doc: PixelDocument): string {
  return doc.frames
    .map((f, i) => {
      const tags = tagsOf(doc, f.id)
      return `${i + 1}. ${f.id} · ${f.durationMs}ms${tags.length > 0 ? ` · 동작 ${tags.join(', ')}` : ''}`
    })
    .join('\n')
}

/** A confirmed version, read only. Versions are never written by any tool (promise 7). */
async function versionDoc(t: Target, version: number): Promise<PixelDocument> {
  const versions = await t.versions.listVersions()
  if (!versions.includes(version)) throw new Error(`${t.versions.stageId}에 v${version}이 없습니다. 있는 판: ${versions.map((v) => `v${v}`).join(', ') || '없음'}`)
  return (await t.versions.readVersion(version)).document
}

function png(image: Rgba): Buffer {
  return encodePng(image)
}

function describeLayers(doc: PixelDocument): string {
  return doc.layers
    .map((l, i) => {
      const what = l.kind === 'pixel' || l.kind === 'fx' ? `프레임 ${Object.keys(l.cels).join(',') || '없음'}` : l.kind === 'reference' ? '편집 안 함' : `부위 ${l.parts.length}`
      return `${i}. ${l.id} "${l.name}" ${l.kind}${l.visible ? '' : ' (숨김)'} · ${what}`
    })
    .reverse()
    .join('\n')
}

function editableLayers(doc: PixelDocument): (PixelLayer | FxLayer)[] {
  return doc.layers.filter((l): l is PixelLayer | FxLayer => l.kind === 'pixel' || l.kind === 'fx')
}

/** The layer read when none is named: top first, preferring one drawn in this frame, then shown, then pixel over fx. */
function defaultLayer(doc: PixelDocument, frameId: string): string | undefined {
  const score = (l: PixelLayer | FxLayer): number => (l.cels[frameId] ? 4 : 0) + (l.kind === 'pixel' ? 2 : 0) + (l.visible ? 1 : 0)
  return [...editableLayers(doc)].reverse().sort((a, b) => score(b) - score(a))[0]?.id
}

async function layerGrid(doc: PixelDocument, ctx: MethodContext, layerId: string, frameId: string): Promise<Grid> {
  return gridFromRgba(await layerFrameImage(doc, ctx, layerId, frameId))
}

// ---------- the edit path every changing tool takes ----------

/**
 * Applies one AI edit bundle to the stage draft and answers with the changed frame before and after
 * (promise 5). All cells apply or none (promise 3); before colours and the base hash are checked by the core
 * (promises 1, 2); palette is enforced by the document rule (promise 7).
 */
async function applyCells(
  ctx: ToolContext,
  t: Target,
  doc: PixelDocument,
  args: { layer: string; frameId: string; baseHash: string; reason: string },
  cells: CellEdit[],
  scale: number | undefined
): Promise<ToolOutput> {
  if (cells.length === 0) return { text: `바꿀 칸이 없어 아무것도 하지 않았습니다. 문서 해시 그대로: ${args.baseHash}`, images: [] }
  const change: CellsChange = { type: 'cells', layerId: args.layer, frameId: args.frameId, cells }
  const saved = await save(ctx, () => t.stage.saveEdit({ author: author(ctx.key), reason: args.reason, baseHash: args.baseHash, changes: [change], guard: () => assertLive(ctx) }))
  if (!saved) return { text: `모든 칸이 이미 그 색이라 바뀐 것이 없습니다. 문서 해시 그대로: ${args.baseHash}`, images: [] }
  const { bundle } = saved
  const shown = cells.slice(0, 20).map((c) => `(${c.x},${c.y}) ${c.before ?? '투명'}→${c.after ?? '투명'}`).join(', ')
  const text = [
    `고쳤습니다: ${cells.length}칸 · 레이어 ${args.layer} · 프레임 ${args.frameId}`,
    `편집 ID ${bundle.id} · 이유 「${bundle.reason}」`,
    `새 문서 해시(다음 편집의 baseHash): ${bundle.afterHash}`,
    `바꾼 칸: ${shown}${cells.length > 20 ? ` 외 ${cells.length - 20}칸` : ''}`
  ]
  return withPictures(text, '그림: 왼쪽 바꾸기 전, 오른쪽 바꾼 뒤(합친 그림, 작은 변경은 확대 그림도). 되돌리려면 pixel_undo.', async () => {
    const before = await renderFrame(doc, t.ctx, args.frameId, PREVIEW_KINDS)
    const after = await renderFrame(saved.document, t.ctx, args.frameId, PREVIEW_KINDS)
    const s = scale ?? autoScale(doc.width * 2, doc.height, 768)
    return [{ label: '전후', png: png(sideBySide([enlarge(before, s), enlarge(after, s)], s * 2)) }, ...closeUp(before, after, cells)]
  })
}

/** Every save goes through the key's tracker (when there is one) so a cut-off can wait for it. */
function save<T>(ctx: ToolContext, work: () => Promise<T>): Promise<T> {
  return ctx.track ? ctx.track(work) : work()
}

/** The baseHash must be the document the cells were worked out on, even when they turn out to change nothing. */
function assertBase(doc: PixelDocument, baseHash: string): void {
  if (documentHash(doc) !== baseHash) throw new Error('그사이 작업본이 바뀌었습니다. pixel_read로 다시 읽어 주세요')
}

/**
 * The edit is saved by now, so a failure while drawing the pictures must not read as a failed edit: the text
 * (edit ID, new hash) still goes back, with a note that the pictures are missing.
 */
async function withPictures(text: string[], caption: string, draw: () => Promise<ToolImage[]>): Promise<ToolOutput> {
  try {
    return { text: [...text, caption].join('\n'), images: await draw() }
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    return { text: [...text, `편집은 저장했지만 전후 그림을 만들지 못했습니다(${why}). pixel_preview로 확인해 주세요.`].join('\n'), images: [] }
  }
}

/** When the change is small next to the canvas, a close-up of the changed place before and after too. */
function closeUp(before: Rgba, after: Rgba, cells: CellEdit[]): ToolImage[] {
  const area = boundsAround(cells, 4, before.width, before.height)
  if (area.width * area.height * 2 > before.width * before.height) return []
  const s = autoScale(area.width * 2, area.height, 512)
  const label = `바뀐 곳 확대 x ${area.x}–${area.x + area.width - 1}, y ${area.y}–${area.y + area.height - 1}`
  return [{ label, png: png(sideBySide([enlarge(crop(before, area), s), enlarge(crop(after, area), s)], s)) }]
}

const editShape = {
  asset: assetArg,
  layer: z.string().describe('고칠 레이어 ID(pixel 또는 fx 레이어)'),
  frame: frameArg,
  baseHash: baseHashArg,
  reason: reasonArg,
  scale: int.min(1).max(16).optional().describe('전후 그림 확대 배율')
}

// ---------- the tools ----------

const readTool = defineTool({
  name: 'pixel_read',
  title: '문서 읽기',
  description:
    '작업본 문서를 읽습니다. 크기, 팔레트, 레이어, 프레임, 최근 편집, 문서 해시와 함께 크게 그린 그림과 칸 색 글자 격자를 줍니다. ' +
    '칸을 고치기 전에 고칠 레이어를 layer로 골라 읽고, 격자의 색을 before로 그대로 보냅니다. 큰 그림은 region으로 나눠 읽습니다.',
  readOnly: true,
  input: {
    asset: assetArg,
    layer: z.string().optional().describe('격자로 읽을 레이어 ID. 비우면 이 프레임에 그림이 있는 맨 위 pixel 레이어'),
    frame: frameArg,
    region: rectArg.optional().describe('격자로 읽을 영역(칸 좌표). 비우면 전체'),
    scale: int.min(1).max(16).optional().describe('그림 확대 배율. 비우면 긴 쪽이 512px쯤'),
    version: int.min(1).optional().describe('확정한 판 번호. 주면 작업본 대신 그 판을 읽기만 합니다')
  },
  async run(ctx, args) {
    const t = await target(ctx, args.asset)
    const draft = await t.stage.readDraft()
    const doc = args.version === undefined ? draft.document : await versionDoc(t, args.version)
    const frameId = frameOf(doc, args.frame)
    const layerId = args.layer ?? defaultLayer(doc, frameId)
    const s = args.scale ?? autoScale(doc.width, doc.height)
    const composite = await renderFrame(doc, t.ctx, frameId, PREVIEW_KINDS)
    const history = await recentEdits(t.stage, draft.history.done)
    const head = [
      `${t.asset.meta.name} (${t.asset.meta.assetId}) · 단계 ${t.versions.stageId} · ${args.version === undefined ? (t.stage === t.versions ? '작업본' : '이 실행의 AI 작업본(사본)') : `확정 판 v${args.version}(읽기만)`}`,
      `크기 ${doc.width}×${doc.height} · 팔레트 ${doc.palette.length}색 · 컷 ${doc.frames.length}개(순번. 컷 ID · 시간 · 동작):\n${describeCuts(doc)}`,
      ...(ctx.key.cuts ? [`이 실행이 고칠 수 있는 컷: ${ctx.key.cuts.join(', ')} · 다른 컷은 잠겨 있습니다`] : []),
      args.version === undefined ? `문서 해시(baseHash): ${documentHash(doc)}` : `작업본 문서 해시(baseHash): ${documentHash(draft.document)}`,
      `레이어(위부터):\n${describeLayers(doc)}`,
      `최근 편집(새것부터): ${history || '없음'}`,
      `되돌리기 가능: ${draft.history.done.length}개 · 다시 하기 가능: ${draft.history.undone.length}개`
    ]
    const images: ToolImage[] = [{ label: `합친 그림 ${frameId} ×${s}`, png: png(enlarge(composite, s)) }]
    if (!layerId) {
      head.push('칸으로 고칠 수 있는 레이어(pixel, fx)가 없어 칸 격자는 없습니다.')
      return { text: head.join('\n'), images }
    }
    const others = editableLayers(doc).map((l) => l.id).filter((id) => id !== layerId)
    if (!args.layer && others.length > 0) head.push(`layer를 비워 ${layerId}을(를) 읽었습니다. 다른 레이어는 layer로 골라 읽습니다: ${others.join(', ')}`)
    const layerImage = await layerFrameImage(doc, t.ctx, layerId, frameId)
    const rect = clampRect(args.region, doc.width, doc.height)
    if (rect.width * rect.height > MAX_GRID_CELLS) throw new Error(`격자가 너무 큽니다(${rect.width}×${rect.height}). region으로 128×128 이하씩 나눠 읽어 주세요`)
    head.push(`칸 격자: 레이어 ${layerId} · 프레임 ${frameId} · x ${rect.x}–${rect.x + rect.width - 1}, y ${rect.y}–${rect.y + rect.height - 1}`)
    head.push(textGrid(layerImage, doc.palette, rect))
    images.push({ label: `레이어 ${layerId} ×${s}`, png: png(enlarge(layerImage, s)) })
    return { text: head.join('\n'), images }
  }
})

async function recentEdits(stage: StageStore<PixelDocument>, done: string[]): Promise<string> {
  const ids = done.slice(-5).reverse()
  const bundles = await Promise.all(ids.map((id) => stage.readEdit(id)))
  return bundles.map((b) => `${b.author} 「${b.reason}」`).join(' / ')
}

const setCellsTool = defineTool({
  name: 'pixel_set_cells',
  title: '칸 고치기',
  description:
    '칸마다 지금 색(before)과 바꿀 색(after)을 줍니다. 투명은 null. before가 하나라도 지금과 다르거나 baseHash가 지금 문서와 다르면 아무것도 바꾸지 않습니다. ' +
    '팔레트 밖 색은 거절됩니다. 결과에 바뀐 프레임의 전후 그림과 새 문서 해시가 옵니다.',
  readOnly: false,
  input: {
    ...editShape,
    cells: z
      .array(z.object({ x: int.min(0), y: int.min(0), before: colorOrClear, after: colorOrClear }).strict())
      .min(1)
      .max(4096)
      .describe('고칠 칸 목록. 같은 칸을 두 번 적지 않습니다')
  },
  async run(ctx, args) {
    requireEdit(ctx)
    const t = await target(ctx, args.asset)
    const doc = (await t.stage.readDraft()).document
    const frameId = editFrame(ctx, doc, args.frame)
    assertBase(doc, args.baseHash)
    const seen = new Set<string>()
    for (const c of args.cells) {
      const at = `${c.x},${c.y}`
      if (seen.has(at)) throw new Error(`같은 칸을 두 번 적었습니다: (${at})`)
      seen.add(at)
    }
    return applyCells(ctx, t, doc, { ...args, frameId }, args.cells, args.scale)
  }
})

const replaceColorTool = defineTool({
  name: 'pixel_replace_color',
  title: '색 바꾸기',
  description: '한 레이어에서 from 색인 칸을 모두 to 색으로 바꿉니다. rect를 주면 그 사각형 안만. 투명은 null.',
  readOnly: false,
  input: { ...editShape, from: colorOrClear, to: colorOrClear, rect: rectArg.optional() },
  async run(ctx, args) {
    requireEdit(ctx)
    const t = await target(ctx, args.asset)
    const doc = (await t.stage.readDraft()).document
    const frameId = editFrame(ctx, doc, args.frame)
    assertBase(doc, args.baseHash)
    const grid = await layerGrid(doc, t.ctx, args.layer, frameId)
    const cells = replaceColor(grid, args.from, args.to, clampRect(args.rect, doc.width, doc.height))
    return applyCells(ctx, t, doc, { ...args, frameId }, cells, args.scale)
  }
})

const fillTool = defineTool({
  name: 'pixel_fill',
  title: '채우기',
  description: '(x, y) 칸과 상하좌우로 이어진 같은 색 칸을 모두 color로 채웁니다. 투명으로 지우려면 null.',
  readOnly: false,
  input: { ...editShape, x: int.min(0), y: int.min(0), color: colorOrClear },
  async run(ctx, args) {
    requireEdit(ctx)
    const t = await target(ctx, args.asset)
    const doc = (await t.stage.readDraft()).document
    const frameId = editFrame(ctx, doc, args.frame)
    assertBase(doc, args.baseHash)
    if (args.x >= doc.width || args.y >= doc.height) throw new Error(`캔버스(${doc.width}×${doc.height}) 밖 칸: (${args.x}, ${args.y})`)
    const grid = await layerGrid(doc, t.ctx, args.layer, frameId)
    const cells = floodFill(grid, args.x, args.y, args.color).sort((a, b) => a.y - b.y || a.x - b.x)
    return applyCells(ctx, t, doc, { ...args, frameId }, cells, args.scale)
  }
})

const copyRegionTool = defineTool({
  name: 'pixel_copy_region',
  title: '복사해 붙이기',
  description:
    '같은 에셋 안에서 사각형을 복사해 붙입니다. 원본은 작업본의 다른 레이어·프레임이나 확정한 판(version, 읽기만)입니다. ' +
    '원본의 투명 칸은 붙이지 않습니다. 열쇠 밖 에셋이나 캔버스 밖으로는 복사하지 않습니다.',
  readOnly: false,
  input: {
    ...editShape,
    source: z
      .object({ layer: z.string(), frame: z.string().optional(), version: int.min(1).optional() })
      .strict()
      .describe('복사할 곳. version을 주면 그 확정 판에서'),
    rect: rectArg.describe('복사할 사각형(원본 칸 좌표)'),
    to: z.object({ x: int.min(0), y: int.min(0) }).strict().describe('붙일 자리의 왼쪽 위 칸')
  },
  async run(ctx, args) {
    requireEdit(ctx)
    const t = await target(ctx, args.asset)
    const doc = (await t.stage.readDraft()).document
    const frameId = editFrame(ctx, doc, args.frame)
    assertBase(doc, args.baseHash)
    const sourceDoc = args.source.version === undefined ? doc : await versionDoc(t, args.source.version)
    const sourceFrame = frameOf(sourceDoc, args.source.frame)
    const rect = args.rect
    if (rect.x + rect.width > sourceDoc.width || rect.y + rect.height > sourceDoc.height) {
      throw new Error(`복사할 사각형이 원본 캔버스(${sourceDoc.width}×${sourceDoc.height}) 밖입니다`)
    }
    if (args.to.x + rect.width > doc.width || args.to.y + rect.height > doc.height) {
      throw new Error(`붙일 자리 (${args.to.x}, ${args.to.y})에서 ${rect.width}×${rect.height}가 캔버스(${doc.width}×${doc.height}) 밖으로 나갑니다`)
    }
    const clip = copyRect(await layerGrid(sourceDoc, t.ctx, args.source.layer, sourceFrame), rect)
    const cells = pasteEdits(await layerGrid(doc, t.ctx, args.layer, frameId), clip, args.to)
    return applyCells(ctx, t, doc, { ...args, frameId }, cells, args.scale)
  }
})

const undoTool = defineTool({
  name: 'pixel_undo',
  title: '되돌리기',
  description:
    '이 실행이 한 가장 최근 편집 하나를 되돌립니다. 가장 최근 편집이 다른 사람(사람이나 다른 실행)의 것이면 되돌리지 않습니다. ' +
    'baseHash가 지금 문서와 달라도 거절됩니다.',
  readOnly: false,
  input: { asset: assetArg, baseHash: baseHashArg, scale: int.min(1).max(16).optional() },
  async run(ctx, args) {
    requireEdit(ctx)
    const t = await target(ctx, args.asset)
    const draft = await t.stage.readDraft()
    if (documentHash(draft.document) !== args.baseHash) throw new Error('그사이 작업본이 바뀌었습니다. pixel_read로 다시 읽어 주세요')
    const lastId = draft.history.done.at(-1)
    if (!lastId) throw new Error('되돌릴 편집이 없습니다')
    const last = await t.stage.readEdit(lastId)
    if (last.author !== author(ctx.key)) throw new Error(`가장 최근 편집은 ${last.author}의 「${last.reason}」입니다. 이 실행의 편집만 되돌립니다`)
    if (ctx.key.scope?.cells === false && last.changes.some((c) => !isValueChange(c) || c.path.length !== 1 || c.path[0] !== 'finish')) {
      throw new Error('이 실행은 그림 편집을 되돌릴 수 없습니다.')
    }
    // Checked again under the stage lock: the same bundle, by this run, on the draft read here.
    const expect = { id: lastId, author: author(ctx.key), baseHash: args.baseHash, guard: () => assertLive(ctx) }
    const undone = await save(ctx, () => t.stage.undoEdit(expect))
    if (!undone) throw new Error('되돌릴 편집이 없습니다')
    const next = undone.document
    const frames = [...new Set(last.changes.flatMap((c) => (c.type === 'cells' ? [(c as CellsChange).frameId] : [])))]
    const text = [`되돌렸습니다: 편집 ${undone.bundle.id} 「${undone.bundle.reason}」`, `새 문서 해시(다음 편집의 baseHash): ${documentHash(next)}`]
    return withPictures(text, '그림: 왼쪽 되돌리기 전, 오른쪽 되돌린 뒤.', async () => {
      const s = args.scale ?? autoScale(next.width * 2, next.height, 768)
      const images: ToolImage[] = []
      for (const f of frames) {
        const before = await renderFrame(draft.document, t.ctx, f, PREVIEW_KINDS)
        const after = await renderFrame(next, t.ctx, f, PREVIEW_KINDS)
        images.push({ label: `${f} 되돌리기 전후`, png: png(sideBySide([enlarge(before, s), enlarge(after, s)], s * 2)) })
      }
      return images
    })
  }
})

const durationsTool = defineTool({
  name: 'pixel_set_durations',
  title: '컷 시간 바꾸기',
  description:
    '컷마다 보이는 시간(ms, 1–60000 정수)을 바꿉니다. durations는 { 컷 ID: ms }. 하나라도 잘못되었거나 baseHash가 지금 문서와 다르면 아무것도 바꾸지 않습니다. ' +
    '결과에 전후 시간과 새 문서 해시가 옵니다.',
  readOnly: false,
  input: {
    asset: assetArg,
    durations: z.record(z.string(), int).describe('{ 컷 ID: ms }'),
    baseHash: baseHashArg,
    reason: reasonArg
  },
  async run(ctx, args) {
    requireEdit(ctx)
    if (ctx.key.scope?.cells === false) throw new Error('이 실행은 컷 시간을 바꿀 수 없습니다.')
    const t = await target(ctx, args.asset)
    const doc = (await t.stage.readDraft()).document
    const ids = Object.keys(args.durations)
    if (ids.length === 0) throw new Error('바꿀 컷 시간이 없습니다')
    for (const id of ids) assertCut(ctx, doc, frameOf(doc, id))
    assertBase(doc, args.baseHash)
    if (ctx.key.stageId === '04-frames' && t.asset.meta.kind === 'effect' && Object.values(args.durations).some((ms) => ms < 20)) {
      throw new Error('이펙트의 컷 시간은 20–60000ms로 맞춰 주세요.')
    }
    const changes = setFrameDurations(doc, args.durations)
    if (changes.length === 0) return { text: `모든 컷이 이미 그 시간이라 바뀐 것이 없습니다. 문서 해시 그대로: ${args.baseHash}`, images: [] }
    const saved = await save(ctx, () => t.stage.saveEdit({ author: author(ctx.key), reason: args.reason, baseHash: args.baseHash, changes, guard: () => assertLive(ctx) }))
    if (!saved) return { text: `바뀐 것이 없습니다. 문서 해시 그대로: ${args.baseHash}`, images: [] }
    const lines = ids.map((id) => `${doc.frames.findIndex((f) => f.id === id) + 1}번 컷 ${id}: ${doc.frames.find((f) => f.id === id)?.durationMs}ms → ${args.durations[id]}ms`)
    return {
      text: [`컷 시간을 바꿨습니다(편집 ID ${saved.bundle.id} · 이유 「${saved.bundle.reason}」)`, ...lines, `새 문서 해시(다음 편집의 baseHash): ${saved.bundle.afterHash}`].join('\n'),
      images: []
    }
  }
})

const checksTool = defineTool({
  name: 'pixel_checks',
  title: '검사 위치 읽기',
  description: '작업본(또는 확정 판)을 검사해 문제 칸의 위치를 줍니다: 팔레트 밖 색(확정을 막음), 외톨이 점(알리기만).',
  readOnly: true,
  input: { asset: assetArg, frame: frameArg, version: int.min(1).optional() },
  async run(ctx, args) {
    const t = await target(ctx, args.asset)
    const doc = args.version === undefined ? (await t.stage.readDraft()).document : await versionDoc(t, args.version)
    const frames = args.frame === undefined ? undefined : [frameOf(doc, args.frame)]
    const findings = await checkPixelDocument(doc, t.ctx, frames)
    if (findings.length === 0) return { text: '찾은 문제가 없습니다', images: [] }
    const blocking = findings.filter((f) => f.blocking).length
    const lines = findings.slice(0, 200).map((f) => `${f.blocking ? '막음' : '알림'} ${f.check} ${f.frameId} (${f.x},${f.y}) ${f.label}`)
    return {
      text: [`문제 ${findings.length}개(확정을 막는 것 ${blocking}개)`, ...lines, ...(findings.length > 200 ? [`외 ${findings.length - 200}개`] : [])].join('\n'),
      images: [],
      blocking: blocking > 0
    }
  }
})

const previewTool = defineTool({
  name: 'pixel_preview',
  title: '미리보기',
  description: '합친 그림을 1배와 크게 그린 그림으로 줍니다. 밝은·어두운 배경, 좌우 뒤집어 보기를 고를 수 있습니다(문서는 바뀌지 않음).',
  readOnly: true,
  input: {
    asset: assetArg,
    frame: frameArg,
    version: int.min(1).optional(),
    scale: int.min(1).max(16).optional(),
    background: z.enum(['checker', 'light', 'dark', 'transparent']).optional(),
    flip: z.boolean().optional().describe('좌우 뒤집어 보기')
  },
  async run(ctx, args) {
    const t = await target(ctx, args.asset)
    const doc = args.version === undefined ? (await t.stage.readDraft()).document : await versionDoc(t, args.version)
    const frameId = frameOf(doc, args.frame)
    const image = await renderFrame(doc, t.ctx, frameId, PREVIEW_KINDS)
    const s = args.scale ?? autoScale(doc.width, doc.height)
    const backdrop: Backdrop = args.background ?? 'checker'
    return {
      text: `${t.asset.meta.name} · ${frameId} · ${args.version === undefined ? '작업본' : `v${args.version}`} · ×1과 ×${s}${args.flip ? ' · 좌우 뒤집어 봄' : ''}`,
      images: [
        { label: '×1', png: png(enlarge(image, 1, backdrop, args.flip ?? false)) },
        { label: `×${s}`, png: png(enlarge(image, s, backdrop, args.flip ?? false)) }
      ]
    }
  }
})

export interface FinishToolAccess {
  defineTool: typeof defineTool
  target: typeof target
  assertLive: typeof assertLive
  save: typeof save
  withPictures: typeof withPictures
}

/** The fixed tool set (promise 8). Nothing runs scripts or shell commands. */
export const AI_TOOLS: readonly AiTool[] = [readTool, setCellsTool, replaceColorTool, fillTool, copyRegionTool, durationsTool, undoTool, checksTool, previewTool, ...finishTools({ defineTool, target, assertLive, save, withPictures })]

/** The tools a key may see: a read key gets only the reading ones. */
export function toolsFor(key: RunKey): AiTool[] {
  return AI_TOOLS.filter((t) => {
    if (t.name === 'finish_read') return key.stageId === '05-item' || key.stageId === '06-poses'
    if (t.name === 'finish_set') return key.permission === 'edit' && !!key.aiDraft && !!key.scope?.finish
    return t.readOnly || key.permission === 'edit'
  })
}

export async function callTool(ctx: ToolContext, name: string, args: unknown): Promise<ToolOutput> {
  const tool = toolsFor(ctx.key).find((t) => t.name === name)
  if (!tool) throw new Error(`없는 도구입니다: ${name}`)
  return tool.run(ctx, args)
}
