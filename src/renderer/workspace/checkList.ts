import { unverifiedFeature, type AiPlanCut, type PlanCheck } from '../../shared/motionPlan'
import type { WorkspaceCheck } from './contract'

/** A plan's notes as the check list's rows; what the app could not compare is told apart from what it found. */
export function planNoteChecks(checks: readonly PlanCheck[], cuts: readonly AiPlanCut[], onRedraw?: (cutId: string, reason: string) => void): WorkspaceCheck[] {
  return checks.filter(({ level }) => level === 'note').map((note, i): WorkspaceCheck => {
    const { cutId, text, redrawReason } = note
    const index = cuts.findIndex((cut) => cut.cutId === cutId)
    const unverified = unverifiedFeature(note)
    const check: WorkspaceCheck = {
      id: `plan-check-${i}`, level: unverified ? 'unverified' : 'warn', label: unverified?.name ?? text,
      where: `컷 ${index + 1}${unverified?.places ? ` · ${unverified.places}곳` : ''}`
    }
    if (!redrawReason || !onRedraw || index < 0) return check
    return { ...check, spot: { frameId: cutId }, text: '이 컷 다시 그리기', redraw: () => onRedraw(cutId, redrawReason) }
  })
}
