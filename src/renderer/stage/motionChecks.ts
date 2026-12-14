import { isPictureRigIssue, type MotionView, type RigMotionIssue } from '../../shared/motions'

/**
 * 2판 2-4: why 「동작 확정」 is off, in words beside it. Null when it can be pressed. `runWhy`: a run going or a result
 * waiting (the screen's own reason).
 */
export function motionConfirmWhy(view: MotionView, runWhy: string | null): string | null {
  if (view.drawnBlocks?.length) return view.drawnBlocks.join(' ')
  if (view.canConfirm) return runWhy
  if (view.confirmedSame && view.version !== null) return `${view.version}판으로 확정했습니다. 컷을 고치면 다시 확정할 수 있습니다.`
  if (runWhy) return runWhy
  if (view.needsSourceChoice) return '위에서 기준 그림을 먼저 골라 주세요.'
  if (view.handConflicts?.length) return '위에서 손질과 새 기준이 겹치는 칸을 먼저 골라 주세요.'
  if (!view.review) return '그림 검토를 받으면 확정할 수 있습니다.'
  if (view.review.measurements.some(({ top }) => top === null)) return '빈 컷을 채운 뒤 검토를 다시 받아 주세요.'
  if (view.model?.blocks.length) return '계획 검사에서 막힌 곳이 있어 확정할 수 없습니다.'
  const issues = view.rigFailures?.filter(({ notice }) => !notice) ?? []
  if (issues.some((issue) => issue.recheck || !isPictureRigIssue(issue))) return '계획 검사에서 막힌 곳을 고쳐야 확정할 수 있습니다.'
  if (view.pictureIssueCount > 0) return `그림 검사 지적 ${view.pictureIssueCount}건이 있어 「지적 남긴 채 확정」으로 확정합니다.`
  return '검토한 그림이 지금 작업본과 다릅니다. 검토를 다시 받아 주세요.'
}

/** The words before an item's cell list (` — 칸(x,y): …`), and the list (shown only when the row is opened). */
export function splitCells(text: string): { head: string; cells: string | null } {
  const at = text.search(/\s*—\s*칸\(x,y\):/)
  return at < 0 ? { head: text, cells: null } : { head: text.slice(0, at), cells: text.slice(at).replace(/^\s*—\s*/, '') }
}

export interface IssueGroup {
  key: string
  /** The rule's words, without the cut number and the counts. */
  label: string
  cuts: number[]
  items: RigMotionIssue[]
}

/**
 * 2판 2-11: one row per rule instead of one per cut and cell (「혼자 튀어나온 칸」 was repeated for every cut), in the
 * order the rules first appear. An item without a rule is its own row.
 */
export function groupIssues(issues: RigMotionIssue[], frames: { id: string }[]): IssueGroup[] {
  const groups = new Map<string, IssueGroup>()
  issues.forEach((issue, index) => {
    const head = splitCells(issue.text).head
    const fromText = head.match(/^(\d+)번[:\s]|^컷 (\d+) ·/)
    const frame = issue.cell?.frameId ?? issue.frameId
    const at = frame ? frames.findIndex(({ id }) => id === frame) : -1
    const cut = at >= 0 ? at + 1 : fromText ? Number(fromText[1] ?? fromText[2]) : null
    const words = head.replace(/^\d+번:\s*|^컷 \d+ · /, '')
    const key = issue.rule ? `${isPictureRigIssue(issue) ? 'drawn' : 'plan'}:${issue.rule}` : `item:${index}`
    const label = issue.rule === 'vanish' ? words : words.replace(/\s*-?\d+(?:\.\d+)?(?:곳|칸|개)(?=[\s,.)]|$)/g, '').replace(/\s*\((?:프레임당)?\s*\)/g, '').trim()
    const group = groups.get(key) ?? { key, label: label || words, cuts: [], items: [] }
    groups.set(key, group)
    group.items.push(issue)
    if (cut !== null && !group.cuts.includes(cut)) group.cuts.push(cut)
  })
  return [...groups.values()].map((group) => ({ ...group, cuts: group.cuts.sort((a, b) => a - b) }))
}

/** 2판 2-10: one line for the 「자동 정리 N칸」 each cut card shows. */
export const CLEANUP_HELP = '컷마다 적힌 「자동 정리」는 컷을 지을 때 부위가 이어진 자리의 테두리와 튀어나온 칸을 다듬은 칸 수입니다. 부위 그림은 그대로 둡니다.'

/** 2판 2-11: the empty line while 동작 고르기 is open, where no stage or motion is "this step". */
export const PICK_TODO_WORDS = '동작을 고르면 그 동작의 할 일이 여기에 나옵니다.'
