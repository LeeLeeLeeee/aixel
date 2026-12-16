import type { WorkspacePlace, WorkspaceView } from './contract'

/**
 * The place each asset's work screen was left at: the cut, layer, zoom and scroll, kept per library, asset and stage.
 * It is the person's view, not the asset's edit history: it is stored beside the app (localStorage), never in the library.
 * The selection is kept for the session only.
 */
const PREFIX = 'aixel.workspace.place:'
const session = new Map<string, WorkspacePlace>()

function keyOf(root: string, assetId: string, stageId: string | null): string {
  return `${root}|${assetId}|${stageId ?? ''}`
}

/** W82: requests to open 「작업 값·실행」 on a stage, consumed on arrival or while already there. */
const settingsOnOpen = new Set<string>()
const settingsRequests = new EventTarget()

export function openSettingsOnArrival(root: string, assetId: string, stageId: string): void {
  settingsOnOpen.add(keyOf(root, assetId, stageId))
  settingsRequests.dispatchEvent(new Event('open'))
}

export function onSettingsArrival(root: string, assetId: string, stageId: string, open: () => void): () => void {
  const key = keyOf(root, assetId, stageId)
  const take = () => { if (settingsOnOpen.delete(key)) open() }
  settingsRequests.addEventListener('open', take)
  take()
  return () => settingsRequests.removeEventListener('open', take)
}

/** W82: the stage's work copy (its document hash, or null) when a failed run was first shown, by run. */
const draftAtFailure = new Map<string, string | null>()

/** Whether the work copy changed since the failure of `runId` was first shown (an edit after it). */
export function editedSinceFailure(runId: string, draftHash: string | null): boolean {
  if (!draftAtFailure.has(runId)) draftAtFailure.set(runId, draftHash)
  return draftAtFailure.get(runId) !== draftHash
}

/**
 * W82 결정 5: 단계를 바꿔도 보던 그림의 위치와 배율은 그대로. The last zoom and scroll of an asset's picture, by its size,
 * for the session: a stage opened for the first time on a picture of the same size starts there.
 */
const assetViews = new Map<string, { width: number; height: number; view: WorkspaceView }>()

export function rememberAssetView(root: string, assetId: string, width: number, height: number, view: WorkspaceView): void {
  const { selection: _selection, ...kept } = view
  assetViews.set(`${root}|${assetId}`, { width, height, view: kept })
}

export function assetViewOf(root: string, assetId: string, width: number, height: number): WorkspaceView | null {
  const last = assetViews.get(`${root}|${assetId}`)
  return last && last.width === width && last.height === height ? last.view : null
}

export function rememberPlace(root: string, place: WorkspacePlace): void {
  const key = keyOf(root, place.assetId, place.stageId)
  session.set(key, place)
  const { selection: _selection, ...view } = place.view ?? ({} as Partial<WorkspaceView>)
  const kept: WorkspacePlace = { ...place, view: place.view ? (view as WorkspaceView) : undefined }
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(kept))
  } catch {
    // A full or refused store only loses the place after a restart.
  }
}

export function placeOf(root: string, assetId: string, stageId: string | null): WorkspacePlace | null {
  const key = keyOf(root, assetId, stageId)
  const live = session.get(key)
  if (live) return live
  try {
    const raw = localStorage.getItem(PREFIX + key)
    if (!raw) return null
    const read = JSON.parse(raw) as unknown
    return isPlace(read, assetId) ? read : null
  } catch {
    return null
  }
}

function isPlace(value: unknown, assetId: string): value is WorkspacePlace {
  if (!value || typeof value !== 'object') return false
  const place = value as Partial<WorkspacePlace>
  if (place.assetId !== assetId) return false
  const view = place.view
  if (view === undefined) return true
  return typeof view === 'object' && view !== null && typeof view.zoom === 'number' && typeof view.scrollLeft === 'number' && typeof view.scrollTop === 'number'
}
