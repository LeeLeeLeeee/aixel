import type { CleanupAdviceRequest } from '../../../shared/characterTasks'
import { cleanCellSpans, type CleanupOption, type CleanupOverrides, type CleanupPlan, type CleanupReview } from '../../../shared/runs'
import { cleanRules } from '../stageModel'

/** A missing override follows AI advice in the shared review. Record every keep explicitly for this task. */
export function keepCleanup(plan: CleanupPlan): CleanupOverrides {
  return { outline: false, options: Object.fromEntries(plan.candidates.map(({ id }) => [id, null])) }
}

export function explicitCleanupOverrides({ plan, overrides, selection }: CleanupReview): CleanupOverrides {
  return {
    outline: overrides.outline ?? selection.outline,
    options: Object.fromEntries(plan.candidates.map(({ id }) => [
      id, Object.hasOwn(overrides.options, id) ? overrides.options[id] : selection.options[id] ?? null
    ]))
  }
}

/** The plan groups any intersecting edits as alternatives and each selected option only contains changed cells. */
export function cleanupChangedRules({ plan, selection }: CleanupReview): ReturnType<typeof cleanRules> {
  const counts: Record<string, number> = {}
  const cells: Record<string, string[]> = {}
  for (const candidate of plan.candidates) {
    const option = candidate.options.find(({ id }) => id === selection.options[candidate.id])
    if (!option) continue
    const spans = cleanCellSpans(option.cells)
    counts[option.rule] = (counts[option.rule] ?? 0) + spans.reduce((sum, { width }) => sum + width, 0)
    const marked = cells[option.rule] ??= []
    marked.push(option.cells)
  }
  return cleanRules(counts, Object.fromEntries(Object.entries(cells).map(([rule, positions]) => [rule, positions.join(',')])), true)
}

export function cleanupAdviceRequest(
  sourceHash: string, { plan, planHash }: CleanupReview, model: string, rule: CleanupOption['rule'] | null
): CleanupAdviceRequest {
  return {
    sourceHash,
    planHash,
    choice: { account: null, model: model.trim() || null, effort: null },
    ...(rule ? { candidates: plan.candidates.filter(({ options }) => options.some((option) => option.rule === rule)).map(({ id }) => id) } : {})
  }
}
