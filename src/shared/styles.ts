import type { RunChoice, RunTool } from './runs'
import type { StageSettings } from './stageSetup'
import type { PaletteRef } from './palettes'
import type { InputVersionRef, StageTarget } from './stages'

export const STYLE_IMAGE_LIMIT = 6
export const STYLE_INFERENCE_MIN_IMAGES = 3
export const STYLE_TEST_LIMIT = 20

export interface StyleRef {
  styleId: string
  version: number
}

export interface StylePixelization {
  outline: { mode: 'keep' | 'none' } | { mode: 'one-color'; color: string }
  dithering: 'off' | 'shadow-edge' | 'on'
  edgeMidtones: boolean
}

export interface StyleImageRef {
  hash: string
  ext: 'png'
  name: string
  width: number
  height: number
}

export interface StyleFields {
  name: string
  description: string
  pixelization: StylePixelization
  paletteRef: PaletteRef | null
}

export interface StyleEdit extends StyleFields {
  representativeImages: StyleImageRef[]
}

export interface LibraryStyle extends StyleRef, StyleEdit {
  schemaVersion: 1
  updatedAt: string
}

export type StyleTarget = { styleId: string } | { draftId: string }

export interface StyleDraft {
  schemaVersion: 1
  draftId: string
  /** Grows by one on every draft save. A save must carry the revision it started from. */
  revision: number
  updatedAt: string
  fields: StyleFields | null
  representativeImages: StyleImageRef[]
  inferred?: StyleEdit
  publicationConflict?: true
}

export type StyleQuickFit =
  | { state: 'ready'; image: StyleImageRef }
  | { state: 'failed'; error: string }

export interface StyleTestInput {
  subject: string
  /** null for unsaved inputs. */
  version: number | null
  edit: StyleEdit
}

export interface StyleTestResult extends StyleTestInput {
  generationNotice?: string
  testId: string
  number: number
  createdAt: string
  image: StyleImageRef
  quickFit: StyleQuickFit
}

export interface StyleAssetUse {
  assetId: string
  name: string
  versions: number[]
  gameId?: string
}

export interface StyleGameUse {
  gameId: string
  name?: string
  folderName?: string
  version: number
  pending?: true
}

/** Game settings saved while automatic profile writing is off. Stored in the connected library. */
export interface PendingGameStyle {
  schemaVersion: 1
  gameId: string
  styleRef: StyleRef
  name?: string
  folderName?: string
}

export interface StyleUsage {
  assets: StyleAssetUse[]
  profiles: StyleGameUse[]
}

export interface StyleListItem extends LibraryStyle, StyleUsage {
  latestTest: StyleTestResult | null
}

export type StyleDeleteResult = { deleted: true } | ({ deleted: false } & StyleUsage)

/** Request files retain an exact library ref and the asset-local version used for an individual run. */
export interface AssetStyleSelection {
  styleRef: StyleRef
  styleSnapshotId: string
}

export interface AssetStyleSnapshot extends LibraryStyle {
  snapshotId: string
}

export interface StyleAssetImage {
  name: string
  version: InputVersionRef
}

export type StyleReply<T> = { ok: true; value: T } | { ok: false; error: string }

export interface AixelStyleStorageApi {
  list(root: string): Promise<StyleReply<{ styles: StyleListItem[]; unreadable: string[]; usageError?: string; recoveryError?: string }>>
  read(root: string, styleId: string, version?: number): Promise<StyleReply<LibraryStyle>>
  usage(root: string, styleId: string): Promise<StyleReply<StyleUsage>>
  save(root: string, styleId: string, expectedVersion: number, edit: StyleEdit): Promise<StyleReply<LibraryStyle>>
  duplicate(root: string, source: StyleRef, name: string): Promise<StyleReply<LibraryStyle>>
  remove(root: string, styleId: string): Promise<StyleReply<StyleDeleteResult>>
  createDraft(root: string): Promise<StyleReply<StyleDraft>>
  listDrafts(root: string): Promise<StyleReply<StyleDraft[]>>
  saveDraft(root: string, draft: StyleDraft): Promise<StyleReply<StyleDraft>>
  publishDraft(root: string, draftId: string, edit: StyleEdit, expectedRevision: number): Promise<StyleReply<LibraryStyle>>
  discardDraft(root: string, draftId: string): Promise<StyleReply<void>>
  tests(root: string, target: StyleTarget): Promise<StyleReply<StyleTestResult[]>>
  removeTest(root: string, target: StyleTarget, testId: string): Promise<StyleReply<void>>
  readImage(root: string, target: StyleTarget, image: StyleImageRef): Promise<StyleReply<string>>
  pickImages(root: string, target: StyleTarget, limit: number): Promise<StyleReply<StyleImageRef[]>>
  pasteImage(root: string, target: StyleTarget, bytes?: Uint8Array): Promise<StyleReply<StyleImageRef>>
  assetImages(root: string): Promise<StyleReply<StyleAssetImage[]>>
  copyAssetImage(root: string, target: StyleTarget, source: InputVersionRef): Promise<StyleReply<StyleImageRef>>
  gameStyle(root: string, gameId: string): Promise<StyleReply<StyleRef | null>>
}

export interface StyleInferenceInput {
  root: string
  target: StyleTarget
  images: StyleImageRef[]
  runId?: string
}

export type StyleInferenceCancelInput = Pick<StyleInferenceInput, 'root' | 'target'> & { runId: string }

export type InferredStyleFields = Pick<StyleFields, 'description' | 'pixelization'>

export type StyleInferenceReply =
  | { ok: true; value: InferredStyleFields }
  | { ok: false; error: string; canceled?: true }

export interface StyleTestRequest extends StyleTestInput {
  root: string
  target: StyleTarget
}

export interface StyleCandidateTarget extends StageTarget {
  candidateId: string
}

export interface StyleFeature {
  sample?: StyleFeature['box'] & { erase?: StyleFeature['box'][] }
  id: string
  name: string
  note: string
  box: { x: number; y: number; width: number; height: number }
}

export interface StyleRedrawRequest extends StyleCandidateTarget {
  features: StyleFeature[]
  runId: string
}

export type StyleRedrawResult =
  | { state: 'improved'; original: StyleImageRef; generationNotice?: string }
  | { state: 'ready'; original: StyleImageRef; fitted: StyleImageRef }
  | { state: 'draw-failed'; error: string }
  | { state: 'fit-failed'; original: StyleImageRef; error: string }
  | { state: 'canceled' }

export type KindPixelizationSize = { width: number; height: number; characterHeight?: undefined } & (
  | { kind: 'item'; longSide?: number; item?: import('./kinds').ItemSettings }
  | { kind: 'prop' | 'effect' | 'character'; longSide?: undefined }
)

export type PixelizationTargetSize = PixelizationSize | KindPixelizationSize

export interface PixelizationSize {
  kind?: undefined
  width: number
  height: number
  characterHeight: number
}

export type PixelizationTarget = StyleCandidateTarget & { runId: string }

export type PixelizationDraftMethod = 'area' | 'dominant'

/** The AIs a 픽셀화 can be asked of: agy only makes large pictures (W174). */
export const PIXELIZATION_AIS = ['codex', 'claude'] as const satisfies readonly RunTool[]
export const DEFAULT_PIXELIZATION_TOOL: RunTool = 'codex'
export const PIXELIZATION_MODELS: Record<RunTool, string> = { claude: 'sonnet', codex: 'gpt-6.2-sol', agy: 'gemini-4-neon-high' }

export function pixelizationChoice(tool: RunTool, defaults?: StageSettings['runDefaults']): RunChoice & { model: string } {
  return {
    tool, model: defaults?.[tool]?.model ?? PIXELIZATION_MODELS[tool],
    account: tool === 'agy' ? null : defaults?.[tool]?.account ?? null,
    effort: tool === 'agy' ? null : 'high'
  }
}

export interface PixelizationDisplay {
  lastResponseAt?: number
  generationNotice?: string
  progress: string
  engine: Pick<RunChoice, 'tool' | 'model' | 'effort'>
}

export interface PixelizationRequest extends PixelizationTarget {
  tool?: RunTool
  source: 'improved' | 'design'
  features: StyleFeature[]
  item?: import('./kinds').ItemSettings
  targetSize?: PixelizationSize
  draftMethod?: PixelizationDraftMethod
}

export interface AixelStyleRunApi {
  infer(input: StyleInferenceInput): Promise<StyleInferenceReply>
  cancelInfer(input: StyleInferenceCancelInput): Promise<StyleReply<void>>
  test(input: StyleTestRequest): Promise<StyleReply<StyleTestResult>>
  suggestFeatures(target: StyleCandidateTarget): Promise<StyleReply<{ features: StyleFeature[]; warnings: string[] }>>
  redraw(input: StyleRedrawRequest): Promise<StyleReply<StyleRedrawResult>>
  cancelRedraw(input: Pick<StyleRedrawRequest, 'root' | 'assetId' | 'stageId' | 'candidateId' | 'runId'>): Promise<StyleReply<void>>
  pixelize(input: PixelizationRequest, progress?: (display: PixelizationDisplay) => void): Promise<StyleReply<void>>
  cancelPixelize(input: PixelizationTarget): Promise<StyleReply<void>>
}

export interface DesignJob {
  lastResponseAt?: number
  root: string
  target?: StageTarget
  runId: string
  startedAt: string
  progress: string
}

export type AixelStylesApi = AixelStyleStorageApi & AixelStyleRunApi & {
  designJobs(): Promise<DesignJob[]>
  onDesignJobs(listener: (jobs: DesignJob[]) => void): () => void
}

export const STYLE_RUN_IPC = {
  infer: 'styles:infer',
  cancelInfer: 'styles:cancel-infer',
  test: 'styles:test',
  suggestFeatures: 'styles:suggest-features',
  redraw: 'styles:redraw',
  cancelRedraw: 'styles:cancel-redraw',
  pixelize: 'styles:pixelize',
  cancelPixelize: 'styles:cancel-pixelize'
} as const satisfies Record<keyof AixelStyleRunApi, string>

export const STYLE_IPC = {
  list: 'styles:list',
  read: 'styles:read',
  usage: 'styles:usage',
  save: 'styles:save',
  duplicate: 'styles:duplicate',
  remove: 'styles:remove',
  createDraft: 'styles:create-draft',
  listDrafts: 'styles:list-drafts',
  saveDraft: 'styles:save-draft',
  publishDraft: 'styles:publish-draft',
  discardDraft: 'styles:discard-draft',
  tests: 'styles:tests',
  removeTest: 'styles:remove-test',
  readImage: 'styles:read-image',
  pickImages: 'styles:pick-images',
  pasteImage: 'styles:paste-image',
  assetImages: 'styles:asset-images',
  copyAssetImage: 'styles:copy-asset-image',
  gameStyle: 'styles:game-style',
  designJobs: 'styles:design-jobs',
  onDesignJobs: 'styles:design-jobs-changed',
  pixelizeProgress: 'styles:pixelize-progress',
  ...STYLE_RUN_IPC
} as const satisfies Record<keyof AixelStylesApi | 'pixelizeProgress', string>
