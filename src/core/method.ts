import type { AssetMeta } from './asset'
import type { BlobStore } from './blobs'
import type { EditChange } from './edits'
import type { MethodGraph, MethodOutput } from './kinds/tileRegistry'

/**
 * The small seam between the app base and a drawing method (plan 4-2). The base never looks inside a document;
 * the method owns its document format, its own change types, preview, check marks and export files.
 */
export interface MethodContext {
  blobs: BlobStore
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
  files: ExportFile[]
  /** The bundle's `asset.json` without motion ids. */
  assetJson: Record<string, unknown>
  /** Motion names the files carry; the base gives each a fixed motionId. */
  motions: string[]
  rig: { body: 'biped' | 'quadruped' | 'custom' | null; weaponPart: boolean; hasPartRig: boolean }
}

export interface DrawingMethod<D = unknown> {
  id: string
  label: string
  /** Stage whose confirmed version is exported (pixel: 04 손질). */
  exportStage: string
  output?: MethodOutput<D>['output']
  graph?: MethodGraph['graph']
  /** Open: check and type a stored document. Save is plain JSON of the returned value. */
  parseDocument(value: unknown): D
  /** Hashes old edit records used for the same document (one per older schema it could have been saved as). */
  legacyDocumentHashes?(document: D): string[]
  /**
   * Apply one method-specific change (`type` other than `value`). `backward` undoes a recorded change.
   * Must check everything before changing anything and throw if any `before` does not match.
   * Returns the change as it should be recorded (e.g. with the picture before and after), so undo is exact.
   */
  applyChange(doc: D, change: unknown, ctx: MethodContext, direction: 'forward' | 'backward'): Promise<{ doc: D; recorded: EditChange }>
  /** Check problems that stop confirming a version, one plain line each. Absent or empty: nothing stops it. */
  commitBlockers?(doc: D, ctx: MethodContext): Promise<string[]>
  renderPreview(doc: D, ctx: MethodContext, opts?: { frame?: string }): Promise<Buffer>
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
