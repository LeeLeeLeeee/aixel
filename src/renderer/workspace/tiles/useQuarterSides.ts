import { useEffect, useRef, useState } from 'react'
import type { QuarterSides, TilesetQuarterSidesView } from '../../../shared/quarterSides'
import type { StageTarget } from '../../../shared/stages'
import { failureWords, mapSavesOf, untilSaved } from './mapSaves'

export const QUARTER_SIDE_DEFAULTS: QuarterSides = { left: 70, right: 45, drop: 3 }

export function useQuarterSides({ root, assetId }: StageTarget, quarter: boolean) {
  const line = mapSavesOf<QuarterSides>('quarter-sides', root, assetId)
  const [read, setRead] = useState<TilesetQuarterSidesView | null>(null)
  const [loadError, setLoadError] = useState('')
  const [savedError, setSavedError] = useState<string | null>(null)
  const [value, setValue] = useState<QuarterSides>(QUARTER_SIDE_DEFAULTS)
  const latest = useRef(value)
  const [loadAttempt, setLoadAttempt] = useState(0)
  useEffect(() => {
    if (!quarter) return
    let live = true
    setLoadError('')
    void line.queue.then(() => window.aixelStages.readTilesetQuarterSides({ root, assetId })).then((reply) => {
      if (!live) return
      const current = (line.failed ? line.latest : reply.quarterSides) ?? QUARTER_SIDE_DEFAULTS
      latest.current = current
      setValue(current)
      setSavedError(line.failed)
      setRead(reply)
    }, (cause: unknown) => { if (live) setLoadError(failureWords(cause)) })
    return () => { live = false }
  }, [root, assetId, quarter, line, loadAttempt])

  const save = (patch: Partial<QuarterSides>): void => {
    const next = { ...latest.current, ...patch }
    latest.current = next
    setValue(next)
    line.latest = next
    setSavedError(null)
    line.queue = untilSaved(line.queue.then(async () => {
      try {
        const reply = await window.aixelStages.setTilesetQuarterSides({ root, assetId }, next)
        line.failed = reply.ok ? null : reply.error
      } catch (cause) {
        line.failed = failureWords(cause)
      }
      if (line.latest === next) setSavedError(line.failed)
    }))
  }
  return { floorThickness: read?.floorThickness, loadError, savedError, value, save, retryLoad: () => setLoadAttempt((n) => n + 1) }
}
