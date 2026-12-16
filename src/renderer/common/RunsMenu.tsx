import { createContext, useContext, useEffect, useState } from 'react'
import { isAssetRun, isBodySketchTarget, type RunQueueView, type RunView } from '../../shared/runs'
import { elapsedText, queueText, workerLabel } from '../stage/words'

/** U2 (27): what the top bar's run list needs from the app: the screen a run belongs to, and names to show. */
export interface RunNav {
  open: (run: RunView) => void
  /** M28: a body sketch run opens the library's 몸 틀 card at that sketch. */
  openSketch: (sketchId: string) => void
  nameOf: (assetId: string) => string
  /** The asset and stage (or motion) on screen now: its row says 「보는 중」 instead of a button. */
  current: { assetId: string; stageId: string | null } | null
}

export const RunNavContext = createContext<RunNav | null>(null)

/** Stage names per asset, read when the list opens (a motion stage is not in the list: it is called 동작). */
function useStageLabels(root: string | null, assetIds: string[], on: boolean): Map<string, string> {
  const [labels, setLabels] = useState(new Map<string, string>())
  const key = assetIds.join('|')
  useEffect(() => {
    if (!on || !root) return
    let live = true
    void Promise.all(assetIds.map((assetId) => window.aixelStages.listStages({ root, assetId }).then((r) =>
      r.ok ? r.stages.map((stage) => [`${assetId}/${stage.def.id}`, stage.def.label] as const) : [], () => []))).then((lists) => {
      if (live) setLabels(new Map(lists.flat()))
    })
    return () => { live = false }
  }, [on, root, key])
  return labels
}

/** 「실행 N개 도는 중」: with runs going it opens the list of them, each with a button to its screen. */
export function RunsMenu({ root, queue, localWork }: { root: string | null; queue: RunQueueView | null; localWork?: string }): React.JSX.Element {
  const nav = useContext(RunNavContext)
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(Date.now())
  const runs = queue ? [...queue.running, ...queue.waiting] : []
  const labels = useStageLabels(root, [...new Set(runs.filter(isAssetRun).map(({ target }) => target.assetId))], open)
  useEffect(() => {
    if (!open) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [open])
  useEffect(() => {
    if (!runs.length) setOpen(false)
  }, [runs.length])
  const text = !runs.length && localWork ? localWork : queue ? queueText(queue.running.length, queue.waiting.length) : ''
  if (!nav || !runs.length) return <span className="top-runs">{text}</span>
  return (
    <span className="top-runs">
      <button type="button" className="btn btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{text} {open ? '▴' : '▾'}</button>
      {open ? (
        <ul className="runs-menu" aria-label="도는 실행">
          {runs.map((run) => {
            const asset = isAssetRun(run) ? run.target : null
            const here = !!asset && nav.current?.assetId === asset.assetId && nav.current.stageId === asset.stageId
            const queued = run.state === 'queued'
            const effort = run.worker.type === 'cli' ? run.worker.choice.effort : null
            const go = (): void => {
              setOpen(false)
              if (isBodySketchTarget(run.target)) nav.openSketch(run.target.bodySketch.sketchId)
              else if (isAssetRun(run)) nav.open(run)
            }
            return (
              <li key={run.runId}>
                <div>
                  <p className="strong">{asset ? `${nav.nameOf(asset.assetId)} · ${labels.get(`${asset.assetId}/${asset.stageId}`) ?? '동작'}` : '몸 그림'}</p>
                  <p className="hint">
                    실행 {run.number} · {workerLabel(run.worker)}{effort ? ` · 깊이 ${effort}` : ''} · {queued ? '기다리는 중' : `실행 중 · ${elapsedText(run.startedAt, now)}`}{here ? ' · 지금 보는 화면' : ''}
                  </p>
                </div>
                <button type="button" className="btn btn-sm" disabled={here} onClick={go}>{here ? '보는 중' : '그 화면으로'}</button>
              </li>
            )
          })}
        </ul>
      ) : null}
    </span>
  )
}
