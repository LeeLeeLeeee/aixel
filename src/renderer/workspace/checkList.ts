import type { JointLines } from '../../shared/drawnJoints'
import { unverifiedFeature, type AiPlanCut, type PlanCheck } from '../../shared/motionPlan'
import type { WorkspaceCheck } from './contract'

/** What stops confirming a motion, in its words. A planned cut's names the cut in front (`openMotion`) and goes to it. */
export function blockCheck(text: string, index: number, cuts: readonly AiPlanCut[] = []): WorkspaceCheck {
  const block: WorkspaceCheck = { id: `drawn-${index}`, level: 'block', label: text, where: '' }
  const [, number, words] = /^(\d+)번 컷 · (.+)$/.exec(text) ?? []
  const cutId = cuts[Number(number) - 1]?.cutId
  return cutId ? { ...block, label: words, where: `컷 ${number}`, spot: { frameId: cutId }, cut: { number: Number(number) } } : block
}

/** A plan's notes as the check list's rows; what the app could not compare is told apart from what it found. */
export function planNoteChecks(checks: readonly PlanCheck[], cuts: readonly AiPlanCut[], onRedraw?: (cutId: string, reason: string) => void,
  onLimb?: (cutId: string, joints: JointLines) => void): WorkspaceCheck[] {
  return checks.filter(({ level }) => level === 'note').map((note, i): WorkspaceCheck => {
    const { cutId, text, redrawReason, wide, joints } = note
    const index = cuts.findIndex((cut) => cut.cutId === cutId)
    const unverified = unverifiedFeature(note)
    const check: WorkspaceCheck = {
      id: `plan-check-${i}`, level: unverified ? 'unverified' : /^(몸 높이 |키 \d+칸)/.test(text) ? 'size' : 'warn', label: unverified?.name ?? text, where: `컷 ${index + 1}`,
      ...((redrawReason || wide || joints) && { fix: true }), ...(unverified?.limbs && { limbs: unverified.limbs })
    }
    if (index < 0) return check
    check.spot = { frameId: cutId }
    check.cut = { number: index + 1, ...(unverified?.places && { note: `${unverified.places}곳` }) }
    if (joints && onLimb) return { ...check, text: '관절선 보고 이 부위만 다시 그리기', redraw: () => onLimb(cutId, joints) }
    return redrawReason && onRedraw ? { ...check, text: '이 컷 다시 그리기', redraw: () => onRedraw(cutId, redrawReason) } : check
  })
}

const rank = (check: WorkspaceCheck): number =>
  check.level === 'block' ? 0 : check.level === 'unverified' ? 3 : check.fix ? 1 : 2

/**
 * W143: the check list's order (막힘, 알림 with a button that fixes them, the other 알림, what the app could not tell),
 * with one row for the same words on several cuts. The row keeps each cut's own check in `cuts`.
 */
export function arrangeChecks(checks: readonly WorkspaceCheck[]): WorkspaceCheck[] {
  const rows = new Map<string, WorkspaceCheck[]>()
  for (const check of checks) {
    const key = check.cut ? `${check.level} ${check.label}` : `id ${check.id}`
    rows.set(key, [...(rows.get(key) ?? []), check])
  }
  return [...rows.values()].map((same): WorkspaceCheck => {
    if (same.length === 1) return same[0]
    const cuts = [...same].sort((a, b) => a.cut!.number - b.cut!.number)
    const { id, level, label, limbs } = cuts[0]
    return { id, level, label, ...(limbs && { limbs: limbs * cuts.length }), fix: cuts.some(({ fix }) => fix), where: `컷 ${cuts.map(({ cut }) => cut!.number).join(', ')}`, cuts }
  }).sort((a, b) => rank(a) - rank(b))
}
