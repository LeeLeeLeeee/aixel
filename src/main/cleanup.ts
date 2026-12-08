import { ipcMain } from 'electron'
import { applyCleanup, previewCleanup } from '../core/cleanup'
import { CLEANUP_IPC, type CleanupApplyResult, type CleanupPreviewResult } from '../shared/cleanup'
import type { CleanupApply } from '../shared/migration'

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** 라이브러리 정리 (M7a, m7a-migrate.md 5절). */
export function registerCleanupIpc(): void {
  ipcMain.handle(CLEANUP_IPC.preview, async (_event, root: string, olderThanDays: number): Promise<CleanupPreviewResult> => {
    try {
      return { ok: true, view: await previewCleanup(root, { olderThanDays }) }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
  ipcMain.handle(CLEANUP_IPC.apply, async (_event, request: CleanupApply): Promise<CleanupApplyResult> => {
    try {
      return { ok: true, result: await applyCleanup(request) }
    } catch (error) {
      return { ok: false, error: messageOf(error) }
    }
  })
}
