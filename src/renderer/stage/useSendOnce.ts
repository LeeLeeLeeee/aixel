import { useRef } from 'react'

/**
 * One request at a time: a second press before the first one answers (its run shows up only after) does nothing.
 * The screen is busy meanwhile, so its buttons hold.
 */
export function useSendOnce(setBusy: (busy: boolean) => void): (job: () => Promise<void>) => Promise<void> {
  const sending = useRef(false)
  return async (job) => {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    try {
      await job()
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
}
