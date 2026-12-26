import type { MethodRunTask, RunResult, RunView } from '../shared/runs'
import type { KeyPermission } from './ai/keys'
import type { AiTool, ToolContext } from './ai/toolBase'
import type { DesignCandidate, StageView, UpstreamChange } from '../shared/stages'
import type { AssetHandle, AssetMeta } from './asset'
import type { KindSettings } from '../shared/kinds'
import type { BlobStore } from './blobs'
import type { MethodGraph, MethodOutput } from './kinds/tileRegistry'
import type { EditBundle, EditChange } from './edits'
import type { DraftFile, InputRef } from './stage'
import type { prepareStills } from './stages/stillDraw'

/**
 * The small seam between the app base and a drawing method (plan 4-2). The base never looks inside a document;
 * the method owns its document format, its own change types, preview, check marks and export files.
 */
export interface MethodContext {
  blobs: BlobStore
  stage?: { asset: AssetHandle; id: string }
  checksOff?: readonly string[]
  onCheckSkipped?: (key: string) => void
}

/** A check result area in document units (cells for pixel; pixels of a render for 3D later). */
export interface CheckMark {
  x: number
  y: number
  width: number
  height: number
  label?: string
}

/** Where a mark lands on the canvas the editor shows, in screen pixels. */
export interface CanvasRect {
  left: number
  top: number
  width: number
  height: number
  label?: string
}

export interface ExportFile {
  /** Path inside the bundle, NFC. */
  path: string
  bytes: Uint8Array
}

export interface MethodExport {
  bundleVersion?: 1 | 2
  files: ExportFile[]
  /** The bundle's `asset.json` without motion ids. */
  assetJson: Record<string, unknown>
  /** Motion names the files carry; the base gives each a fixed motionId. */
  motions: string[]
  rig: { body: 'biped' | 'quadruped' | 'custom' | null; weaponPart: boolean; hasPartRig: boolean }
}

export interface MethodStageScriptInput {
  input: InputRef
  stageDraft: DraftFile<unknown> | null
  inputVersion?: number
  explicitTask: boolean
}

export interface MethodStageScriptContext extends MethodContext, MethodStageScriptInput {
  stage: NonNullable<MethodContext['stage']>
  directory: string
  resourceRoot: string
  pythonPath?: string
  signal: AbortSignal
  progress(line: string, done: number | null, total: number | null): void
}

export interface MethodStageScript<D> {
  job?: 'script' | 'render'
  prepare(stageId: string, value: unknown, context: MethodStageScriptInput): unknown
  run(doc: D, value: unknown, ctx: MethodStageScriptContext): Promise<D>
  confirmWarnings?(stageId: string): boolean
  panel?(doc: D, ctx: MethodContext & { stage: NonNullable<MethodContext['stage']> }): Promise<unknown>
}

export interface MethodRunContext extends MethodContext {
  run: Pick<RunView, 'runId' | 'target' | 'worker' | 'baseHash'>
  inputs: readonly InputRef[]
  /** Directory for this run's input and output files. */
  directory: string
  resourceRoot: string
}

export interface MethodRunPreparation {
  scope: unknown
  permission: KeyPermission
  prompt: string
  /** A CLI may write PNGs to the work directory and use its configured generator. */
  generation?: { count: number; command: string[]; images?: string[] }
  /** W175: the AI paints with code of its own; the base asks `direct` for the request when the run starts. */
  direct?: true
  warning?: string
  /** Review and candidate generation publish without a draft comparison. */
  review?: boolean
}

export interface MethodRunCompletionContext extends MethodRunContext {
  tool: ToolContext
  scope: unknown
  pythonPath?: string
  /** Only a stopped design run can leave a candidate half written. */
  onUnreadableDesign?: (file: string) => void
  /** Checks the run before making its result visible outside its private work directory. */
  beforePublish(): Promise<void>
}

export interface MethodRunCompletion {
  candidateIds?: string[]
  message?: string
  detail?: unknown
}

export interface MethodRunComparisonContext extends MethodRunContext {
  /** The scope returned by prepare and saved with the run. */
  scope: unknown
  /** Data reported during completion, independent of acceptance choices. */
  completion?: unknown
  /** An input changed after the run started. */
  blockedWhy?: string
  /** Stage edits since the start snapshot, including undo/redo. Null if the history cannot be traced. */
  mineEdits: readonly { bundle: EditBundle; direction: 'forward' | 'backward' }[] | null
}

export interface MethodRuns<D> {
  /** Validates the payload and may write inputs in the run directory. */
  prepare(task: MethodRunTask, doc: D | null, ctx: MethodRunContext): Promise<MethodRunPreparation>
  /** The base also filters by key permission and checks that the key is live on each call. */
  tools(scope: unknown): readonly AiTool[]
  /** The request of a `direct` run, its files written in the run directory. */
  direct?(ctx: MethodRunContext & { scope: unknown; pythonPath?: string }): ReturnType<typeof prepareStills>
  complete?(ctx: MethodRunCompletionContext): Promise<MethodRunCompletion>
  compare(base: D, ai: D, mine: D, ctx: MethodRunComparisonContext): Promise<{
    summary: Pick<RunResult, 'beforePreview' | 'afterPreview'>
    detail: unknown
  }>
  /** Validates acceptance detail under the stage lock. The base applies the returned changes as one edit. */
  take(base: D, ai: D, mine: D, detail: unknown, ctx: MethodRunComparisonContext): Promise<EditChange[]>
}

export interface DrawingMethod<D = unknown> {
  id: string
  label: string
  /** Stage whose confirmed version is exported (pixel: 04 손질). */
  exportStage: string
  output?: MethodOutput<D>['output']
  graph?: MethodGraph['graph']
  /** Whether this method can create the requested kind and settings. Methods without this hook can be imported. */
  kindSettingsProblem?(kind: string, settings: KindSettings): string | null
  /** Open: check and type a stored document. Save is plain JSON of the returned value. */
  parseDocument(value: unknown): D
  /** Hashes old edit records used for the same document (one per older schema it could have been saved as). */
  legacyDocumentHashes?(document: D): string[]
  /** Snapshot used both for confirmed versions and for comparing the draft with a confirmed version. */
  versionDocument?(doc: D): D
  /** Method-owned tasks. Existing pixel runs use the stage bridge. */
  runs?: MethodRuns<D>
  /** Optional 01 design candidate UI. The method owns the PNG-to-document conversion. */
  design?: {
    candidates(asset: AssetHandle): Promise<DesignCandidate[]>
    pick(asset: AssetHandle, candidateId: string): Promise<void>
  }
  stageScript?: MethodStageScript<D>
  stageChecks?(doc: D, ctx: MethodContext): Promise<{ id: string; level: 'block' | 'warn'; text: string; marks: CheckMark[] }[]>
  /** Routes even a generic value edit to methods whose edits must validate typed transitions. */
  typedEdits?: boolean
  /** Restart at a newer input while retaining values owned by this stage. */
  copyInput?(upstream: { stageId: string; document: D }, own: D): { document: D; warnings?: string[] }
  /** `history`: the draft's (null: the view shows a confirmed version). */
  stageView?(doc: D, ctx: { asset: AssetHandle; history: DraftFile<D>['history'] | null }): Partial<StageView> | Promise<Partial<StageView>>
  outputChange?(previous: D, next: D): UpstreamChange['outputChange']
  /**
   * Apply one method-specific change. `backward` undoes a recorded change.
   * Must check everything before changing anything and throw if any `before` does not match.
   * Returns the change as it should be recorded (e.g. with the picture before and after), so undo is exact. Dependent changes may be recorded together in their application order.
   */
  applyChange(doc: D, change: unknown, ctx: MethodContext, direction: 'forward' | 'backward'): Promise<{ doc: D; recorded: EditChange | EditChange[] }>
  /** Why an edit may not go in as a whole (a locked layer it changes), or null. Undo and redo do not ask. */
  editWhy?(before: D, after: D): string | null
  /** Check problems that stop confirming a version, one plain line each. Absent or empty: nothing stops it. */
  commitBlockers?(doc: D, ctx: MethodContext): Promise<string[]>
  usedPaletteColors?(doc: D, ctx: MethodContext): Promise<string[]>
  renderPreview(doc: D, ctx: MethodContext, opts?: { frame?: string }): Promise<Buffer | null>
  placeMarks(doc: D, marks: CheckMark[], view: { scale: number }): CanvasRect[]
  exportFiles(doc: D, ctx: MethodContext, meta: AssetMeta): Promise<MethodExport>
}

const registry = new Map<string, DrawingMethod>()

export function registerMethod<D>(method: DrawingMethod<D>): void {
  if (registry.has(method.id)) throw new Error(`그림 방식이 이미 등록되어 있습니다: ${method.id}`)
  registry.set(method.id, method as DrawingMethod)
}

export function getMethod(id: string): DrawingMethod {
  const method = registry.get(id)
  if (!method) throw new Error(`등록되지 않은 그림 방식: ${id}`)
  return method
}

export function listMethods(): DrawingMethod[] {
  return [...registry.values()]
}
