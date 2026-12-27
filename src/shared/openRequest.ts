import { propSettingsProblem, type PropView } from './kinds'

/**
 * M36a 「aixel에서 열기」: another app (game-workbench) asks aixel to open one screen of a library.
 *
 * The request comes in the `AIXEL_OPEN` environment variable (JSON). A start with `AIXEL_OPEN_HANDOFF=1` only hands it
 * to the aixel already running (Electron's single-instance lock, `additionalData`) and exits: 0 handed over, 3 nobody
 * holds the lock. The caller then starts aixel with the same `AIXEL_OPEN`, and the new window opens it.
 */

export type OpenScreen = 'asset' | 'motions' | 'path'

/** W208: the piece of a game plan (game-planner) an asset was made for; kept in its meta.json as `plannedAs`. */
export interface PlannedAs {
  /** The plan's id. */
  id: string
  piece: string
}

export const PLANNED_KINDS = ['character', 'item', 'prop', 'effect'] as const

/** W208 「aixel에서 만들기」: the new-asset screen filled in. The asset is made only when the person presses the button there. */
export interface NewAssetRequest {
  library: string
  screen: 'new-asset'
  kind: (typeof PLANNED_KINDS)[number]
  name: string
  request: string
  /** A game of this library's profiles; left out keeps the form's own pick. */
  gameId?: string
  plan?: PlannedAs
  room?: { game: string; name: string; form: { cols: number; rows: number; heightAllowance: number; tileSize: number; view: PropView } }
}

export type OpenRequest = ScreenRequest | NewAssetRequest

export interface ScreenRequest {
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

function requestFields(raw: unknown): Record<string, unknown> | null {
  let value = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return null
    }
  }
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : null
}

export const PLANNED_NAME_MAX = 40
export const PLANNED_REQUEST_MAX = 2000

/** A plan may be written by hand or by an agent, so its ids can be any one-line text. */
const isId = (value: unknown): value is string => typeof value === 'string' && /^\P{Cc}{1,100}$/u.test(value)

export function isPlannedAs(value: unknown): value is PlannedAs {
  return typeof value === 'object' && value !== null && isId((value as PlannedAs).id) && isId((value as PlannedAs).piece)
}

/** The request, or why it cannot be taken. */
function newAssetRequest(v: Record<string, unknown>): NewAssetRequest | string {
  const { library, kind, gameId, plan } = v
  if (typeof library !== 'string' || !library.startsWith('/')) return '라이브러리 폴더의 전체 경로 필요'
  const known = PLANNED_KINDS.find((id) => id === kind)
  if (!known) return '종류는 캐릭터, 아이템, 소품, 이펙트 중 하나'
  const name = typeof v.name === 'string' ? v.name.trim() : ''
  if (!name || [...name].length > PLANNED_NAME_MAX || /\p{Cc}/u.test(name)) return `이름은 한 줄, 1~${PLANNED_NAME_MAX}자`
  const request = typeof v.request === 'string' ? v.request.trim() : null
  if (request === null || [...request].length > PLANNED_REQUEST_MAX || /[^\P{Cc}\n\r\t]/u.test(request)) return `요청 글은 ${PLANNED_REQUEST_MAX}자까지`
  if (gameId !== undefined && (typeof gameId !== 'string' || !/^[\w-]+$/.test(gameId))) return '게임 ID가 올바르지 않음'
  if (v.room !== undefined) {
    const room = v.room as Partial<NonNullable<NewAssetRequest['room']>> | null
    if (known !== 'prop' || !gameId || plan !== undefined || !isId(room?.game) || !isId(room?.name) || !room.form) return '게임 이름과 방 이름, 소품 크기 필요'
    const { cols, rows, heightAllowance, tileSize, view } = room.form
    if (view !== 'side' && view !== 'top-down' && view !== 'quarter') return '방의 시점이 올바르지 않음'
    const problem = propSettingsProblem({ footprint: { cols, rows }, heightAllowance, tileSize, view, light: null, exitFrame: false })
    if (problem) return problem
    return { library, screen: 'new-asset', kind: known, name, request, gameId,
      room: { game: room.game, name: room.name, form: { cols, rows, heightAllowance, tileSize, view } } }
  }
  if (!isPlannedAs(plan)) return '기획과 조각의 ID 필요'
  return { library, screen: 'new-asset', kind: known, name, request, ...(gameId === undefined ? {} : { gameId }), plan: { id: plan.id, piece: plan.piece } }
}

/** W208: why a new-asset request was refused, to tell the person; null for a good one and for every other request. */
export function newAssetProblem(raw: unknown): string | null {
  const v = requestFields(raw)
  const read = v?.screen === 'new-asset' ? newAssetRequest(v) : null
  return typeof read === 'string' ? `새 에셋 요청을 열지 않음 · ${read}` : null
}

export function parseOpenRequest(raw: unknown): OpenRequest | null {
  const v = requestFields(raw)
  if (!v) return null
  if (v.screen === 'new-asset') {
    const read = newAssetRequest(v)
    return typeof read === 'string' ? null : read
  }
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
export type OpenDelivery = { request: OpenRequest; error: null } | { request: null; error: string }

export interface AixelOpenApi {
  /** The request waiting for the window (null when none); taking it clears it. */
  takeOpenRequest(): Promise<OpenDelivery | null>
  /** Called when a request is waiting; the window then takes it. */
  onOpenRequest(listener: () => void): () => void
  /** Makes the request's library the current one (settings.json); null when done, else why not. */
  useLibrary(root: string): Promise<string | null>
}

export const OPEN_IPC = { take: 'open:take', waiting: 'open:waiting', useLibrary: 'open:use-library' } as const
