import { useCallback, useEffect, useState } from 'react'
import { readBodyPlan, setLibraryBodyPlans } from '../../shared/bodyPlan'
import type { MannequinTemplate } from '../../shared/mannequin'
import type { BodyPlanList } from '../../shared/mannequinLibrary'

export interface BodyPlans {
  list: BodyPlanList | null
  error: string
  /** Read again (after a plan is started or confirmed). */
  reload: () => void
}

/**
 * M11b: the library's body plans, its confirmed versions set as this window's plans too, so the editors read a
 * character's plan by id and version as the main process does. Read on start, on focus and after `reload`.
 */
export function useBodyPlans(root: string | null, focus: number): BodyPlans {
  const [list, setList] = useState<BodyPlanList | null>(null)
  const [error, setError] = useState('')
  const [count, setCount] = useState(0)
  useEffect(() => {
    if (!root) return
    let active = true
    void window.aixelMannequinLibrary.bodies(root).then((r) => {
      if (!active) return
      if (!r.ok) return setError(r.error)
      const plans: MannequinTemplate[] = []
      for (const doc of r.value.documents) {
        try {
          plans.push(readBodyPlan(doc, '라이브러리 몸 틀'))
        } catch { /* The main process read it; a window of another app version says why where the plan is used. */ }
      }
      // This library's plans only (리뷰 1): another library's `dragon` v1 read before never answers here.
      setLibraryBodyPlans(root, plans)
      setError('')
      setList(r.value)
    })
    return () => { active = false }
  }, [root, focus, count])
  const reload = useCallback(() => setCount((n) => n + 1), [])
  return { list, error, reload }
}
