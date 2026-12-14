import { useEffect, useState } from 'react'
import { elapsedText } from './words'

export function WorkProgress({ phase, startedAt, total }: { phase: string; startedAt: string; total?: boolean }): React.JSX.Element {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [startedAt])
  const elapsed = elapsedText(startedAt, now)
  return total
    ? <><span>{phase}</span><span role="timer">전체 {elapsed}</span></>
    : <>{phase} · <span role="timer">{elapsed}</span></>
}
