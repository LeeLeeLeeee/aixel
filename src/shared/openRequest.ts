/**
 * M36a 「aixel에서 열기」: another app (game-workbench) asks aixel to open one screen of a library.
 *
 * The request comes in the `AIXEL_OPEN` environment variable (JSON). A start with `AIXEL_OPEN_HANDOFF=1` only hands it
 * to the aixel already running (Electron's single-instance lock, `additionalData`) and exits: 0 handed over, 3 nobody
 * holds the lock. The caller then starts aixel with the same `AIXEL_OPEN`, and the new window opens it.
 */

export type OpenScreen = 'asset' | 'motions' | 'path'

export interface OpenRequest {
  /** Library folder (absolute). */
  library: string
  /** `asset`: the asset's own screen (an effect with values opens the value editor); `motions`: a character's motions; `path`: 경로 그리기. */
  screen: OpenScreen
  /** Required for `asset` and `motions`. */
  assetId?: string
  /** `motions`: the motion to show when the character has one by that name. */
  motion?: string
  /** `asset`: the game to pick as the one to send to. */
  sendTo?: string
}

/** Exit code of a handoff start when no aixel holds the lock. */
export const HANDOFF_NOBODY = 3

const SCREENS: readonly OpenScreen[] = ['asset', 'motions', 'path']

export function parseOpenRequest(raw: unknown): OpenRequest | null {
  let value = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  if (typeof v.library !== 'string' || !v.library) return null
  if (!SCREENS.includes(v.screen as OpenScreen)) return null
  const screen = v.screen as OpenScreen
  const assetId = typeof v.assetId === 'string' && v.assetId ? v.assetId : undefined
  if (screen !== 'path' && !assetId) return null
  const motion = typeof v.motion === 'string' && v.motion ? v.motion : undefined
  const sendTo = typeof v.sendTo === 'string' && v.sendTo ? v.sendTo : undefined
  return { library: v.library, screen, ...(assetId ? { assetId } : {}), ...(motion ? { motion } : {}), ...(sendTo ? { sendTo } : {}) }
}

/** What the window takes: the request, or why it cannot be opened (nothing was changed then). */
export type OpenDelivery = { request: OpenRequest; error: string | null }

export interface AixelOpenApi {
  /** The request waiting for the window (null when none); taking it clears it. */
  takeOpenRequest(): Promise<OpenDelivery | null>
  /** Called when a request is waiting; the window then takes it. */
  onOpenRequest(listener: () => void): () => void
  /** Makes the request's library the current one (settings.json); null when done, else why not. */
  useLibrary(root: string): Promise<string | null>
}

export const OPEN_IPC = { take: 'open:take', waiting: 'open:waiting', useLibrary: 'open:use-library' } as const
