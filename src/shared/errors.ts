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
export const imageModerationBlocked = (raw: string): boolean =>
  /\b(?:moderation_blocked|content_policy_violation|safety_filter_blocked)\b/i.test(raw)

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
