import { KeyRing, type KeyGrant, type RunKey } from '../core/ai/keys'
import { startAiHttpServer, type AiHttpServer } from '../core/ai/mcp'

/**
 * The app's AI tool server (plan 4-6). It opens with the app on a free 127.0.0.1 port; the run launcher (M2)
 * asks for a key per run and cuts it on cancel. Until M2 there is no launcher, so nobody holds a key.
 */
const keys = new KeyRing()
let server: AiHttpServer | null = null

export async function startAiServer(): Promise<AiHttpServer> {
  if (server) return server
  server = await startAiHttpServer(keys)
  console.log(`aixel AI 도구 서버: ${server.url}`)
  return server
}

export async function stopAiServer(): Promise<void> {
  const running = server
  server = null
  await running?.close()
}

export function issueRunKey(grant: KeyGrant): RunKey {
  return keys.issue(grant)
}

export function revokeRun(runId: string): Promise<number> {
  return keys.revokeRun(runId)
}
