import { useEffect, useState } from 'react'

/**
 * Counts the times the window comes back to the front. The game (Workbench) writes profiles while aixel is in
 * the back, so screens that show a profile read again when this changes.
 */
export function useFocusCount(): number {
  const [count, setCount] = useState(0)
  useEffect(() => {
    const onFocus = (): void => setCount((n) => n + 1)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])
  return count
}

/** Refresh profile-dependent data when the game writes a profile or the window regains focus. */
export function useProfileRefresh(root: string | null): number {
  const focus = useFocusCount()
  const [changes, setChanges] = useState(0)
  useEffect(() => {
    if (!root) return
    return window.aixelStageSetup.onProfilesChanged((changedRoot) => {
      if (changedRoot === root) setChanges((count) => count + 1)
    })
  }, [root])
  return focus + changes
}
