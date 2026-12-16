import { createContext, useEffect } from 'react'
import type { LibraryView } from '../../shared/api'
import type { ErrorCrop, ErrorOccurrence } from '../../shared/errors'

export interface ErrorDestination {
  assetId: string
  stageId: string | null
  versionId?: string
  send?: boolean
  picture?: boolean
}

export type LeaveForError = (open: () => void) => boolean

export interface ErrorArrival {
  root: string
  crop: ErrorCrop
  occurrence: ErrorOccurrence
}

export interface ErrorNavigation {
  canOpen(destination: ErrorDestination): boolean
  open(destination: ErrorDestination, arrival?: ErrorArrival): boolean
  arrival?: ErrorArrival
  clearArrival(): void
}

export const ErrorNavigationContext = createContext<ErrorNavigation | null>(null)

export function hasErrorDestination(library: LibraryView, destination: ErrorDestination, workspace: boolean): boolean {
  if (!destination.stageId) return false
  const asset = library.assets.find(({ assetId }) => assetId === destination.assetId)
  if (!asset) return false
  return !destination.picture || (workspace && ['material', 'tileset', 'wall'].includes(asset.kind ?? ''))
}

export function occurrenceDestinations(error: ErrorOccurrence) {
  const assetId = error.location?.place?.assetId ?? error.target.assetId
  const stageId = error.location?.place?.stageId ?? error.target.stageId ?? null
  const versionId = error.location?.place?.versionId ?? error.target.versionId
  const inputStageId = error.target.inputStageId
  return {
    place: assetId ? { assetId, stageId, versionId } : null,
    design: assetId && inputStageId === '01-design' ? { assetId, stageId: inputStageId } : null,
    send: assetId ? { assetId, stageId, send: true } : null
  }
}

const openEvent = 'aixel:open-error-occurrence'
type ErrorRequest = { root: string; id: string }

export function openErrorOccurrence(root: string, id: string): void {
  window.dispatchEvent(new CustomEvent<ErrorRequest>(openEvent, { detail: { root, id } }))
}

export function useOpenErrorOccurrence(open: (request: ErrorRequest) => void): void {
  useEffect(() => {
    const listen = (event: Event) => open((event as CustomEvent<ErrorRequest>).detail)
    window.addEventListener(openEvent, listen)
    return () => window.removeEventListener(openEvent, listen)
  }, [open])
}
