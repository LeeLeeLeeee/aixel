import { useEffect, useState } from 'react'
import { elapsedText } from './words'

export function WorkProgress({ phase, startedAt }: { phase: string; startedAt: string }): React.JSX.Element {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [startedAt])
  return <>{phase} · <span role="timer">{elapsedText(startedAt, now)}</span></>
}
