// Library cleanup (M7a, docs/contracts/m7a-migrate.md 5절). The JSON records are in ./migration.
import type { CleanupApply, CleanupCategory, CleanupPreview, CleanupResult } from './migration'

export const CLEANUP_CATEGORY_WORDS: Record<CleanupCategory, string> = {
  'unused-design': '고르지 않은 옛 시안',
  'review-cache': '검토 캐시',
  'unreferenced-blob': '쓰는 곳 없는 그림 파일'
}

/** Bytes in words (KB and MB with one decimal), for the preview and the result. */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`
}

export interface CleanupView {
  preview: CleanupPreview
  /** assetId → name, so the screen can say whose files these are. */
  assetNames: Record<string, string>
}

export type CleanupPreviewResult = { ok: true; view: CleanupView } | { ok: false; error: string }
export type CleanupApplyResult = { ok: true; result: CleanupResult } | { ok: false; error: string }

export interface AixelCleanupApi {
  /** Looks for files to remove (designs and caches older than `olderThanDays`, blobs also 24 hours old). Removes nothing. */
  preview(root: string, olderThanDays: number): Promise<CleanupPreviewResult>
  /** Removes the files of the preview the person confirmed that can still go. */
  apply(request: CleanupApply): Promise<CleanupApplyResult>
}

export const CLEANUP_IPC = {
  preview: 'cleanup:preview',
  apply: 'cleanup:apply'
} as const
