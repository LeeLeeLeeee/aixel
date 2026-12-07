import { KeyRing, type KeyGrant, type RunKey } from '../core/ai/keys'
import { startAiHttpServer, type AiHttpServer } from '../core/ai/mcp'
import { isMotionStage } from '../shared/motions'
import { rigBuilderFor } from './rigBuilder'

/**
 * The app's AI tool server (plan 4-6). It opens with the app on a free 127.0.0.1 port; the run launcher
 * (`runner/`) asks for a key per run, binds it to the run's AI draft, and cuts it on cancel.
 */
const keys = new KeyRing()
let server: Promise<AiHttpServer> | null = null
let toolErrors: ((key: RunKey, tool: string, message: string) => void) | null = null

export function startAiServer(): Promise<AiHttpServer> {
  server ??= startAiHttpServer(keys, {
    onToolError: (key, tool, message) => toolErrors?.(key, tool, message),
    rigBuild: (key) => key.permission === 'edit' && key.aiDraft && isMotionStage(key.stageId)
      ? rigBuilderFor(key.libraryRoot, key.aiDraft) : undefined
  }).then((s) => {
    console.log(`aixel AI 도구 서버: ${s.url}`)
    return s
  })
  server.catch(() => {
    server = null
  })
  return server
}

export async function stopAiServer(): Promise<void> {
  const running = server
  server = null
  await (await running?.catch(() => null))?.close()
}

/** The key ring the run launcher issues from. */
export function aiKeys(): KeyRing {
  return keys
}

/** Who hears about refused tool calls (the run launcher keeps them in the run record). */
export function onAiToolError(listener: (key: RunKey, tool: string, message: string) => void): void {
  toolErrors = listener
}

export function issueRunKey(grant: KeyGrant): RunKey {
  return keys.issue(grant)
}

export function revokeRun(runId: string): Promise<number> {
  return keys.revokeRun(runId)
}
