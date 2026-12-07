/**
 * What every AI tool shares (plan 6-4): the call context, the key checks (promise 8), the save path through the
 * key's tracker, the base-hash check (promise 2) and the before/after picture answer (promise 5). The pixel tools
 * (`tools.ts`) and the rig tools (`rigTools.ts`) both build on it.
 */
import { z } from 'zod'
import { openAsset, type AssetHandle } from '../asset'
import type { Author } from '../edits'
import { openLibrary } from '../library'
import type { MethodContext } from '../method'
import type { PixelDocument } from '../methods/pixel/document'
import { tagsOf } from '../methods/pixel/frameChanges'
import { encodePng, type Rgba } from '../png'
import { documentHash, StageStore } from '../stage'
import type { RunKey } from './keys'
import type { RigBuilder } from './rigTools'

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
  /** M5: runs the rig motion's Python build for `rig_pose`. Absent outside the app's rig motion runs. */
  rigBuild?: RigBuilder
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

export function defineTool<S extends z.ZodRawShape>(tool: {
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

export const hex = z
  .string()
  .transform((s) => s.trim().toLowerCase())
  .refine((s) => /^#[0-9a-f]{6}$/.test(s), '색은 #rrggbb 꼴입니다')
export const colorOrClear = z.union([hex, z.null()])
export const int = z.number().int()
export const rectArg = z.object({ x: int.min(0), y: int.min(0), width: int.min(1), height: int.min(1) }).strict()
export const assetArg = z.string().optional().describe('에셋 ID. 열쇠에 에셋이 하나면 비워도 됩니다')
export const frameArg = z.string().optional().describe('컷 ID(프레임 ID). 비우면 첫 컷')
export const baseHashArg = z.string().min(1).describe('pixel_read나 직전 편집 결과가 준 문서 해시. 그사이 문서가 바뀌었으면 거절됩니다')
export const reasonArg = z.string().trim().min(1).describe('고치는 이유(한국어 한 줄). 기록에 남습니다')

export const MAX_GRID_CELLS = 128 * 128

// ---------- access ----------

export interface Target {
  asset: AssetHandle
  /** The draft the key may touch: the run's AI draft when the key names one, else the stage draft. */
  stage: StageStore<PixelDocument>
  /** The stage itself, for its confirmed versions (read only). */
  versions: StageStore<PixelDocument>
  ctx: MethodContext
}

export function author(key: RunKey): Author {
  return `run:${key.runId}`
}

export function assertLive(ctx: ToolContext): void {
  if (!ctx.isLive()) throw new Error('끊긴 열쇠입니다. 이 실행은 더 고칠 수 없습니다')
}

/** Opens an asset the key allows (promise 8). Anything outside the key is refused before any file is read. */
export async function target(ctx: ToolContext, assetId: string | undefined): Promise<Target> {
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

export function requireEdit(ctx: ToolContext): void {
  if (ctx.key.permission !== 'edit') throw new Error('이 열쇠는 읽기만 됩니다')
}

export function frameOf(doc: PixelDocument, frameId: string | undefined): string {
  const id = frameId ?? doc.frames[0].id
  if (!doc.frames.some((f) => f.id === id)) throw new Error(`없는 프레임: ${id}. 있는 프레임: ${doc.frames.map((f) => f.id).join(', ')}`)
  return id
}

/** The cut an edit tool changes: it must exist and, when the key names cuts, be one of them. */
export function editFrame(ctx: ToolContext, doc: PixelDocument, frameId: string | undefined): string {
  if (ctx.key.scope?.cells === false) throw new Error('이 실행은 그림 칸을 바꿀 수 없습니다.')
  const cuts = ctx.key.cuts
  const id = frameOf(doc, frameId ?? (cuts ? doc.frames.find((f) => cuts.includes(f.id))?.id : undefined))
  assertCut(ctx, doc, id)
  return id
}

export function assertCut(ctx: ToolContext, doc: PixelDocument, frameId: string): void {
  const cuts = ctx.key.cuts
  if (!cuts || cuts.includes(frameId)) return
  const allowed = cuts.map((id) => `${doc.frames.findIndex((f) => f.id === id) + 1}번(${id})`).join(', ')
  throw new Error(`이 실행은 컷 ${allowed}만 고칩니다. ${doc.frames.findIndex((f) => f.id === frameId) + 1}번 컷(${frameId})은 잠겨 있습니다`)
}

/** Cut list for reading: place, cut ID, time and the motions it belongs to. */
export function describeCuts(doc: PixelDocument): string {
  return doc.frames
    .map((f, i) => {
      const tags = tagsOf(doc, f.id)
      return `${i + 1}. ${f.id} · ${f.durationMs}ms${tags.length > 0 ? ` · 동작 ${tags.join(', ')}` : ''}`
    })
    .join('\n')
}

/** A confirmed version, read only. Versions are never written by any tool (promise 7). */
export async function versionDoc(t: Target, version: number): Promise<PixelDocument> {
  const versions = await t.versions.listVersions()
  if (!versions.includes(version)) throw new Error(`${t.versions.stageId}에 v${version}이 없습니다. 있는 판: ${versions.map((v) => `v${v}`).join(', ') || '없음'}`)
  return (await t.versions.readVersion(version)).document
}

export function png(image: Rgba): Buffer {
  return encodePng(image)
}

/** Every save goes through the key's tracker (when there is one) so a cut-off can wait for it. */
export function save<T>(ctx: ToolContext, work: () => Promise<T>): Promise<T> {
  return ctx.track ? ctx.track(work) : work()
}

/** The baseHash must be the document the cells were worked out on, even when they turn out to change nothing. */
export function assertBase(doc: PixelDocument, baseHash: string): void {
  if (documentHash(doc) !== baseHash) throw new Error('그사이 작업본이 바뀌었습니다. pixel_read로 다시 읽어 주세요')
}

/**
 * The edit is saved by now, so a failure while drawing the pictures must not read as a failed edit: the text
 * (edit ID, new hash) still goes back, with a note that the pictures are missing.
 */
export async function withPictures(text: string[], caption: string, draw: () => Promise<ToolImage[]>): Promise<ToolOutput> {
  try {
    return { text: [...text, caption].join('\n'), images: await draw() }
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    return { text: [...text, `편집은 저장했지만 전후 그림을 만들지 못했습니다(${why}). pixel_preview로 확인해 주세요.`].join('\n'), images: [] }
  }
}
