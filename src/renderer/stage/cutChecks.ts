import type { StageCheck } from '../../shared/stages'

/**
 * 4-6: one check repeated over many cuts (팔레트 and 떨어진 점 per tile of a tileset) reads as one line when every cut
 * passes; a cut with a finding keeps its own row.
 */
interface NumberedCheck { n: number; check: StageCheck }
export type CutRow = { kind: 'one'; item: NumberedCheck } | { kind: 'all'; items: NumberedCheck[]; label: string; amount: string }
export const cutBase = (check: StageCheck): string => check.label.split(' · ')[0]
export function groupCuts(items: NumberedCheck[]): CutRow[] {
  const passed = (c: StageCheck) => c.ok && c.frameId !== null
  const counts = new Map<string, number>()
  for (const { check } of items) if (passed(check)) counts.set(check.id, (counts.get(check.id) ?? 0) + 1)
  const rows: CutRow[] = []
  const placed = new Set<string>()
  for (const item of items) {
    const { check } = item
    if (!passed(check) || (counts.get(check.id) ?? 0) < 2) { rows.push({ kind: 'one', item }); continue }
    if (placed.has(check.id)) continue
    placed.add(check.id)
    const same = items.filter(({ check: c }) => c.id === check.id && passed(c))
    const amounts = new Set(same.map(({ check: c }) => c.amount))
    rows.push({ kind: 'all', items: same, label: `${cutBase(check)} · ${same.length}컷`, amount: amounts.size === 1 ? `모두 ${check.amount}` : '모두 통과' })
  }
  return rows
}
