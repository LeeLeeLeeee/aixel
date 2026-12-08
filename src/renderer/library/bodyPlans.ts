import { useCallback, useEffect, useState } from 'react'
import { readBodyPlan, registerBodyPlans } from '../../shared/bodyPlan'
import type { BodyPlanList } from '../../shared/mannequinLibrary'

export interface BodyPlans {
  list: BodyPlanList | null
  error: string
  /** Read again (after a plan is started or confirmed). */
  reload: () => void
}

/**
 * M11b: the library's body plans, its confirmed versions registered in this window too, so the editors read a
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
      for (const doc of r.value.documents) {
        try {
          registerBodyPlans([readBodyPlan(doc, '라이브러리 몸 틀')])
        } catch { /* The list row says why. */ }
      }
      setError('')
      setList(r.value)
    })
    return () => { active = false }
  }, [root, focus, count])
  const reload = useCallback(() => setCount((n) => n + 1), [])
  return { list, error, reload }
}
