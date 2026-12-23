export const ERROR_IPC = {
  list: 'errors:list',
  group: 'errors:group',
  detail: 'errors:detail',
  crop: 'errors:crop',
  acknowledge: 'errors:acknowledge',
  retry: 'errors:retry',
  changed: 'errors:changed'
} as const

export const ERROR_CODES = [
  'unknown', 'grid-mixed', 'grid-size', 'frame-mismatch', 'face-empty', 'empty-painted', 'variants-short', 'painted-size',
  'tool-missing', 'tool-permission', 'login-required', 'account-unavailable', 'python-runtime', 'python-modules',
  'timeout', 'run-lost', 'result-missing', 'image-moderation', 'pose-refused', 'no-owner', 'empty-group', 'version-changed',
  'disk-full', 'write-denied', 'read-failed', 'send-publish', 'send-state', 'send-check', 'ipc-rejected'
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

export const IMAGE_MODERATION_REASON = '그림 생성 필터에 막힘'
const moderationCodes = ['moderation_blocked', 'content_policy_violation', 'safety_filter_blocked']
const moderationCodeText = `(?:${moderationCodes.join('|')})`
const moderationCode = new RegExp(`^${moderationCodeText}$`, 'i')
const moderationSignal = new RegExp(
  `^(?:error:\\s*${moderationCodeText}|${moderationCodeText}\\s*[:=]\\s*(?:true|image (?:generation |request )?(?:blocked|rejected)))\\.?$`, 'i'
)

function moderationError(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return ['code', 'error_code', 'type'].some((key) => typeof row[key] === 'string' && moderationCode.test(row[key])) ||
    moderationCodes.some((key) => row[key] === true) ||
    ['error', 'response', 'item', 'codex_error_info'].some((key) => moderationError(row[key]))
}

export function imageModerationBlocked(raw: string): boolean {
  return raw.split('\n').some((line) => {
    const message = line.trim()
    if (!message.startsWith('{')) return moderationSignal.test(message)
    try {
      return moderationError(JSON.parse(message))
    } catch {
      return false
    }
  })
}

/** An AI's own words that the picture was blocked, with the code right after them: 「차단해(moderation_blocked, 사유 illicit)」. */
const blockedAnswer = new RegExp(`(?:차단|거절|거부)[가-힣]{0,6}\\s?\\(\`?${moderationCodeText}\`?\\s*[,)]`, 'i')

export function savedImageModerationBlocked(detail: string): boolean {
  return imageModerationBlocked(detail) ||
    blockedAnswer.test(detail)
}

export interface ErrorPoint { x: number; y: number }
export interface ErrorBounds extends ErrorPoint { w: number; h: number }

export interface ErrorSpot {
  frameId?: string
  layerId?: string
  cells?: ErrorPoint[]
}

/** The saved fields of W81 WorkspacePlace. */
export interface ErrorPlace {
  assetId: string
  stageId: string | null
  versionId?: string | null
  motionId?: string
  direction?: string
  frameId?: string
  layerId?: string
}

export interface ErrorPicture {
  recheckedLabel?: string
  bounds: ErrorBounds
  cells: ErrorPoint[]
  cellCount: number
  sheetBounds?: ErrorBounds
}

export interface ErrorLocation {
  place?: ErrorPlace
  spot?: ErrorSpot
  picture?: ErrorPicture
}

export interface ErrorTarget {
  assetId?: string
  assetName?: string
  stageId?: string
  stageName?: string
  versionId?: string
  inputStageId?: string
  inputVersion?: number
  runId?: string
  runNumber?: number
  gameId?: string
  tool?: string
  account?: string
  cutLabel?: string
  layerLabel?: string
  groupId?: string
}

export interface ErrorAction {
  kind: 'open-place' | 'retry-run' | 'tool-settings' | 'login' | 'python-settings' | 'send-status' | 'none'
  label: string
}

export interface ErrorGroup {
  key: string
  operation: string
  code: ErrorCode
  label: string
  latestAt: string
  count: number
  unread: number
}

export interface ErrorOccurrenceSummary {
  id: string
  groupKey: string
  at: string
  unread: boolean
  operationLabel: string
  target: ErrorTarget
}

export interface ErrorOccurrence extends ErrorOccurrenceSummary {
  code: ErrorCode
  label: string
  raw: string
  action: ErrorAction
  location?: ErrorLocation
}

export interface ErrorCrop extends ErrorPicture { png: string }
export type ErrorRetryResult = { ok: true } | { ok: false; error: string }

export interface AixelErrorsApi {
  list(root: string | null): Promise<{ unread: number; groups: ErrorGroup[] }>
  group(root: string | null, key: string): Promise<ErrorOccurrenceSummary[]>
  detail(root: string | null, id: string): Promise<ErrorOccurrence | null>
  crop(root: string | null, id: string): Promise<ErrorCrop | null>
  acknowledge(root: string | null, ids: string[]): Promise<void>
  retry(root: string | null, id: string): Promise<ErrorRetryResult>
  onChanged(listener: () => void): () => void
}
