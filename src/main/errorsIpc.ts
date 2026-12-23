import { ipcMain } from 'electron'
import { ERROR_IPC, type ErrorRetryResult } from '../shared/errors'
import { errorsChanged, errorStore } from './errorJournal'
import { runService } from './runner/service'
import { getStageRunOptions } from './stageSettings'

export function registerErrorsIpc(): void {
  const store = errorStore(async () => (await getStageRunOptions()).pythonPath ?? 'python3')
  ipcMain.handle(ERROR_IPC.list, (_event, root: string | null) => store.list(root))
  ipcMain.handle(ERROR_IPC.group, (_event, root: string | null, key: string) => store.group(root, key))
  ipcMain.handle(ERROR_IPC.detail, (_event, root: string | null, id: string) => store.detail(root, id))
  ipcMain.handle(ERROR_IPC.crop, (_event, root: string | null, id: string) => store.crop(root, id))
  ipcMain.handle(ERROR_IPC.acknowledge, async (_event, root: string | null, ids: string[]) => {
    await store.acknowledge(root, ids)
    errorsChanged()
  })
  ipcMain.handle(ERROR_IPC.retry, async (_event, root: string | null, id: string): Promise<ErrorRetryResult> => {
    try {
      const item = await store.detail(root, id)
      const runId = item?.target.runId
      if (typeof root !== 'string' || item?.action.kind !== 'retry-run' || !runId) {
        return { ok: false, error: '다시 보낼 멈춘 실행을 찾지 못했습니다.' }
      }
      const result = await runService().retry(runId, root)
      return result.ok ? { ok: true } : result
    } catch (cause) {
      return { ok: false, error: cause instanceof Error ? cause.message : String(cause) }
    }
  })
}
