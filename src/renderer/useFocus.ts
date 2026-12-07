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
