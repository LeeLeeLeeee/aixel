/** JSON records for the migration coordinator, the library, and the cleanup preview.
 * See docs/contracts/m7a-migrate.md for the writers, paths, and recovery rules.
 */
import type { KindId } from './kinds'
import type { Direction } from './rig'

/** NFC paths relative to the root named by the enclosing field, with SHA-256 of the exact file bytes. */
export type MigrationFileHashes = Record<string, string>

export interface MigrationLibrary {
  root: string
  libraryId: string
}

export type MigrationSource =
  | { mode: 'game'; root: string; gameId: string }
  | { mode: 'rehearsal'; root: string }

export type MigrationReference = {
  /** File containing the reference, relative to the source copy. */
  file: string
  kind: 'production' | 'animation' | 'scene' | 'room' | 'skill' | 'asset'
  /** Original path, ID or key, as stored in the referring file. */
  value: string
}

export type MigrationInputPurpose = 'registered' | 'last-edit' | 'patch' | 'rig' | 'reference'

export interface MigrationBasis {
  /** Values to read from the selected inputs and compare before adoption. */
  checks: MigrationCheck[]
  inputs: { purpose: MigrationInputPurpose; paths: string[]; reason: string }[]
  /** Files used as evidence for selection, for example status.json or an acceptance record. */
  evidence: string[]
}

export type MigrationDestination =
  | { mode: 'registered'; registeredDir: string; makerDir: string | null }
  | { mode: 'draft'; makerDir: string }
  | { mode: 'rehearsal' }

export interface MigrationEntrySource {
  /** A folder or file, relative to the source copy. */
  originalPath: string
  kind: KindId
  name: string
  references: MigrationReference[]
  files: MigrationFileHashes
  /** Relevant individual paths that were absent when the sources were inspected. */
  absentPaths: string[]
  basis: MigrationBasis
  destination: MigrationDestination
}

export type MigrationCheck =
  | 'canvas' | 'cut-count' | 'cut-order' | 'pixels' | 'editable-layers'
  | 'motion-names' | 'durations' | 'loop' | 'cut-offsets' | 'pivot'
  | 'rig-parts' | 'rig-poses' | 'rig-anchor-edit' | 'rig-order-edit' | 'rig-restore'
  | 'directions' | 'item-poses' | 'item-points' | 'collision' | 'effect-center'
  | 'material-repeat' | 'variants' | 'tileset-layout' | 'terrain-links'
  | 'wall-height' | 'wall-sheets' | 'tile-seams'
  | 'production-state' | 'path-references' | 'game-replay' | 'room-replay' | 'skill-replay'

export interface MigrationCheckSite {
  /** Original source-copy file or folder used for this check. */
  originalPath: string
  motion?: string
  /** One-based position in the original sheet. */
  cut?: number
  cutId?: string
  direction?: Direction
}

type ComparisonValue = null | boolean | number | string | ComparisonValue[] | { [key: string]: ComparisonValue }

export type MigrationCheckResult = MigrationCheckSite & {
  check: MigrationCheck
} & (
  | { result: 'same' }
  | { result: 'different'; message: string; changedCells?: number; expected?: ComparisonValue; actual?: ComparisonValue }
  | { result: 'unavailable'; message: string }
)

export interface MigrationComparison {
  checkedAt: string
  results: MigrationCheckResult[]
}

export type MigrationStep = 'prepare' | 'compare' | 'adopt' | 'ownership'

export type MigrationStatus =
  | { state: 'pending' }
  | { state: 'running'; step: MigrationStep }
  | { state: 'complete'; completedAt: string }
  | { state: 'deferred'; step: MigrationStep; reason: MigrationDeferReason; message: string }
  | { state: 'failed'; step: MigrationStep; message: string }

export type MigrationDeferReason =
  | 'missing-source' | 'unreadable-source' | 'ambiguous-source'
  | 'unsupported-data' | 'comparison-differs' | 'source-changed'
  | 'target-conflict' | 'registration-differs' | 'replay-differs'

export type MigrationPreparedHead =
  | { state: 'draft'; stageId: string; draftHash: string }
  | { state: 'confirmed'; stageId: string; version: number }

export interface MigrationPrepared {
  preparedAt: string
  heads: MigrationPreparedHead[]
  /** Present for registered entries after the comparison bundle is written. */
  bundle: { exportVersion: number; files: MigrationFileHashes } | null
}

export type MigrationRegistration =
  | { state: 'pending'; transactionId: string }
  | {
      state: 'adopted'
      transactionId: string
      adoptedAt: string
      registeredDir: string
      exportVersion: number
      /** Baseline registered files relative to registeredDir. */
      files: MigrationFileHashes
      verification: MigrationComparison
    }

/** Final ownership marker in the maker folder of an unregistered draft. */
export interface MigrationDraftOwnership {
  version: 2
  managedBy: 'aixel'
  state: 'draft'
  planId: string
  entryId: string
  libraryId: string
  assetId: string
  name: string
  migratedAt: string
}

export interface MigrationEntry {
  entryId: string
  source: MigrationEntrySource
  status: MigrationStatus
  /** Reserve this ID in the plan before the first write to the library. */
  assetId: string | null
  prepared: MigrationPrepared | null
  comparison: MigrationComparison | null
  /** Registered entries only. The transaction ID is durable before starting installation. */
  registration: MigrationRegistration | null
  /** Copy-relative final marker paths. Rehearsal entries have no ownership record. */
  ownership: { paths: string[]; writtenAt: string } | null
}

export interface MigrationPlan {
  version: 1
  planId: string
  createdAt: string
  source: MigrationSource
  library: MigrationLibrary
  entries: MigrationEntry[]
  retained: {
    originalPath: string
    kind: 'code-effect' | 'map' | 'skill' | 'archive'
    references: MigrationReference[]
    reason: string
  }[]
}

export interface MigrationCounts {
  total: number
  complete: number
  deferred: number
  failed: number
}

export type MigrationAction = { planId: string } & (
  | { action: 'execute' | 'resume' | 'retry-failed' }
  | { action: 'recheck'; entryIds: string[] }
)

export type CleanupCategory = 'unused-design' | 'review-cache' | 'unreferenced-blob'

export interface CleanupTarget {
  /** Path relative to the library root. Each target is a regular file. */
  path: string
  category: CleanupCategory
  bytes: number
  sha256: string
}

export interface CleanupPreview {
  previewId: string
  library: MigrationLibrary
  createdAt: string
  /** ISO timestamp. Only unchosen candidates older than this are eligible. */
  candidatesBefore: string
  targets: CleanupTarget[]
  totals: Record<CleanupCategory, { files: number; bytes: number }>
  bytes: number
  blocked: { category: CleanupCategory; scope: string; message: string }[]
}

export interface CleanupApply {
  /** Identifies the exact preview the person confirmed for this library. */
  previewId: string
  library: MigrationLibrary
}

export interface CleanupResult {
  removed: CleanupTarget[]
  skipped: { target: CleanupTarget; message: string }[]
}
