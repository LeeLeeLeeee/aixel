/** W245: the face book of one asset, what the screen asks of it, and the AI runs on it. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FaceAction, FaceJob, FaceView } from '../../../shared/face'
import type { RunChoice, RunView } from '../../../shared/runs'
import { useAssetRunsRead } from '../../common/TopBar'
import { isEnded } from '../../stage/words'

export const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')

export const jobOf = (run: RunView): FaceJob | null => run.task.kind === 'face' ? run.task.job : null
const idOf = (job: FaceJob): string | null => job.type === 'rest' ? null : job.id

export interface Faces {
  view: FaceView | null
  note: string
  say: (text: string) => void
  /** Going or waiting in the queue. */
  going: RunView[]
  /** The run on this expression (null: 얼굴 자리), and why its last one ended without a result. */
  runOf: (id: string | null) => RunView | undefined
  failureOf: (id: string | null, types: FaceJob['type'][]) => string | null
  act: (action: FaceAction) => Promise<FaceView | null>
  start: (jobs: FaceJob[], choice: RunChoice) => Promise<void>
  stop: () => void
}

export function useFaces(root: string, assetId: string): Faces {
  const [view, setView] = useState<FaceView | null>(null)
  const [note, setNote] = useState('')
  const { runs } = useAssetRunsRead(root, assetId)
  const line = useRef<Promise<unknown>>(Promise.resolve())
  const mine = runs.filter((run) => jobOf(run)).sort((a, b) => b.number - a.number)
  const going = mine.filter((run) => !isEnded(run))
  const ended = mine.length - going.length

  // One at a time, in order: a drag that lands during a save waits for it.
  const act = useCallback((action: FaceAction): Promise<FaceView | null> => {
    const next = line.current.then(() => window.aixelFaces.act({ root, assetId }, action)).then((read) => {
      setView(read)
      if (action.type !== 'open') setNote('')
      return read
    }, (error: unknown) => {
      setNote(messageOf(error))
      return null
    })
    line.current = next
    return next
  }, [root, assetId])
  useEffect(() => { void act({ type: 'open' }) }, [act, ended])

  const start = async (jobs: FaceJob[], choice: RunChoice): Promise<void> => {
    // A run is asked of what the saves before it left.
    await line.current
    setNote('')
    for (const job of jobs) {
      try {
        const result = await window.aixelRuns.startRun({
          target: { root, assetId, stageId: '04-touch' }, task: { kind: 'face', job }, worker: { type: 'cli', choice }, seenDraftHash: null
        })
        if (!result.ok) return setNote(result.error)
      } catch (error) {
        return setNote(messageOf(error))
      }
    }
  }
  const latest = (id: string | null): RunView | undefined => mine.find((run) => idOf(jobOf(run)!) === id)
  return {
    view, note, say: setNote, going, act, start,
    runOf: (id) => going.find((run) => idOf(jobOf(run)!) === id),
    failureOf: (id, types) => {
      const run = latest(id)
      return run?.state === 'failed' && types.includes(jobOf(run)!.type) ? run.failure?.reason ?? '그리지 못함' : null
    },
    stop: () => { for (const run of going) void window.aixelRuns.cancelRun(run.runId) }
  }
}

/** Plays the expressions together from 평온; the time goes back to 0 when the longest ends. */
export function usePlay(whole: number, slow: boolean, playing: boolean): number {
  const [time, setTime] = useState(0)
  const at = useRef(0)
  useEffect(() => {
    if (!playing || !whole) return
    let last = performance.now()
    let frame = requestAnimationFrame(function tick(now) {
      at.current = (at.current + (now - last) / (slow ? 3 : 1)) % whole
      last = now
      setTime(at.current)
      frame = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frame)
  }, [whole, slow, playing])
  return time
}
