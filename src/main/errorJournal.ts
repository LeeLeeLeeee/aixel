import { AsyncLocalStorage } from 'node:async_hooks'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { errorCodeFor, rawError } from '../core/errorCauses'
import { createErrorStore, type ErrorAttempt } from '../core/errorStore'
import { ERROR_IPC, type ErrorCode } from '../shared/errors'

let store: ReturnType<typeof createErrorStore> | undefined
let pythonPath: () => Promise<string> = async () => 'python3'
const exec = promisify(execFile)

export function errorStore(getPython?: () => Promise<string>) {
  if (getPython) pythonPath = getPython
  store ??= createErrorStore(app.getPath('userData'), async (work) => {
    const { stdout } = await exec(await pythonPath(), ['-B', join(app.getAppPath(), 'python', 'stage.py'), '--failure-location', work],
      { timeout: 8000, maxBuffer: 128 * 1024 })
    return stdout ? JSON.parse(stdout) as unknown : null
  })
  return store
}

export function errorsChanged(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.webContents.isDestroyed()) win.webContents.send(ERROR_IPC.changed)
  }
}

export async function recordError(root: string | null, attempt: ErrorAttempt): Promise<void> {
  try {
    await errorStore().record(root, attempt)
    errorsChanged()
  } catch {
    // Error reporting cannot replace the operation's original response.
    console.warn('오류 기록을 저장하지 못했습니다.')
  }
}

type Diagnostic = { code?: ErrorCode } & Partial<Pick<ErrorAttempt, 'target' | 'location' | 'picturePng'>>
interface Captured extends Diagnostic { cause: unknown }
const active = new AsyncLocalStorage<{ failure?: Captured }>()

/** Let an IPC handler keep its existing reply while preserving its original error and location. */
export function captureError(cause: unknown, details: Diagnostic = {}): void {
  const attempt = active.getStore()
  if (attempt) attempt.failure ??= { cause, ...details }
}

const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
const str = (value: unknown): string | undefined => typeof value === 'string' && value ? value : undefined

function replyError(value: unknown): string | undefined {
  const row = object(value)
  if ((row.ok !== false && row.state !== 'failed') || row.canceled === true) return undefined
  return [str(row.error), str(row.errorDetail)].filter(Boolean).join('\n') || undefined
}

/** Answers that ask the person to look again or wait: nothing failed, so the 오류 list does not keep them. */
const REFUSALS = [
  /이미 (?:게임에 )?(?:보낸|보냈습니다)|사용자가 취소|사람이 취소|자르기(?:를| 작업을) 취소|자르기를 그만뒀습니다|이미 다시 보내고 있습니다|자르는 중입니다|다시 요청으로 끊음|성공 연출을 확정하지 않았습니다|^확정을 막는 검사 문제가 있어|^검사 문제 \d+개 · 고친 뒤 다시 확정/,
  // The draft, version or choice the screen showed is no longer the current one. Changed stored files are not among these.
  /바뀌었습니다[^\n]*(?:다시|최신|현재|새로)|바뀌어[^\n]*않았습니다|(?:작업본|시작 판|기록|보고 있던 판|시안|후보|제안|선택|획)[이가] 바뀌었습니다|작업본이 다릅니다|before와 (?:달라|다릅니다)/,
  // Another run or request has to end first.
  /(?:결과|제안)[을를] (?:먼저 )?처리(?:해 주세요|한 뒤|하는 중)|실행을 마친 뒤|추천을 받고 있습니다/
]

type AttemptContext = { root?: string | null; assetId?: string; stageId?: string; versionId?: string; gameId?: string; tool?: string; account?: string }
/** Null when these arguments only read, so a failure is not kept. */
type ContextOf<A extends unknown[]> = (...args: A) => AttemptContext | null

/**
 * Registers what the person asked for (save, run, send) and keeps its failure in the 오류 list.
 * What a screen reads by itself uses `ipcMain.handle`: the same failure would pile up each time it opens.
 */
export function handleErrorIpc<A extends unknown[], R>(
  channel: string, operationLabel: string, fallback: ErrorCode,
  handler: (event: IpcMainInvokeEvent, ...args: A) => R, contextOf?: ContextOf<A>
): void {
  ipcMain.handle(channel, (event, ...args: A) => {
    const context = contextOf ? contextOf(...args) : (() => {
      const first = object(args[0])
      const target = object(first.target ?? first)
      const choice = object(object(first.worker).choice)
      return {
        root: str(target.root) ?? str(args[0]), assetId: str(target.assetId) ?? str(object(target.valueRequest).assetId),
        stageId: str(target.stageId), versionId: str(target.versionId), tool: str(choice.tool), account: str(choice.account)
      }
    })()
    if (!context) return handler(event, ...args)
    return active.run({}, async () => {
      const save = async (cause: unknown): Promise<void> => {
        const captured = active.getStore()?.failure
        const raw = rawError(captured?.cause ?? cause)
        if (!raw || REFUSALS.some((refusal) => refusal.test(raw))) return
        const { root, ...base } = context
        const target = { ...base, ...captured?.target }
        const place = target.assetId ? { assetId: target.assetId, stageId: target.stageId ?? null, versionId: target.versionId } : undefined
        await recordError(root ?? null, {
          operation: channel, operationLabel, target, raw,
          code: captured?.code ?? errorCodeFor(captured?.cause ?? cause, fallback, target.tool),
          location: captured?.location ?? (place ? { place } : undefined),
          picturePng: captured?.picturePng
        })
      }

      let result: Awaited<R>
      try {
        result = await handler(event, ...args)
      } catch (error) {
        await save(error)
        throw error
      }
      const failure = replyError(result)
      if (failure || active.getStore()?.failure) await save(failure ?? '')
      return result
    })
  })
}
