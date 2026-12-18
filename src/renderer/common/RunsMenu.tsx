import { createContext, useContext, useEffect, useState } from 'react'
import { isMotionStage, type MotionAction } from '../../shared/motions'
import { reconnectingWords, RUN_END_WORDS, runEndWords } from '../workspace/runEndWords'
import { isAssetRun, isBodySketchTarget, type RunQueueView, type RunView } from '../../shared/runs'
import { elapsedText, queueText, workerLabel } from '../stage/words'

/** U2 (27): what the top bar's run list needs from the app: the screen a run belongs to, and names to show. */
export interface RunNav {
  open: (entry: Pick<RunView, 'target'> & { showResult?: boolean }) => void
  actions: MotionAction[]
  /** M28: a body sketch run opens the library's 몸 틀 card at that sketch. */
  openSketch: (sketchId: string) => void
  nameOf: (assetId: string) => string
  /** The asset and stage (or motion) on screen now: its row says 「보는 중」 instead of a button. */
  current: { assetId: string; stageId: string | null } | null
}

export const RunNavContext = createContext<RunNav | null>(null)

export const MOTION_ACTION_WORDS: Record<MotionAction['kind'], string> = {
  plan: RUN_END_WORDS.checkStopped, pose: '자세 검토 거절', waiting: RUN_END_WORDS.waiting
}

const noActions: MotionAction[] = []

export function useMotionActions(root: string | null): MotionAction[] {
  const [snapshot, setSnapshot] = useState<{ root: string; items: MotionAction[] } | null>(null)
  useEffect(() => {
    if (!root) return
    let live = true
    let revision = 0
    let timer: ReturnType<typeof setTimeout>
    const read = (): void => {
      const request = ++revision
      clearTimeout(timer)
      timer = setTimeout(() => {
        void window.aixelMotions.actions(root).then((items) => {
          if (live && request === revision) setSnapshot({ root, items })
        }, () => undefined)
      }, 100)
    }
    const offMotion = window.aixelMotions.onActionsChanged(read)
    const offRun = window.aixelRuns.onRunChanged((run) => {
      if (isAssetRun(run) && isMotionStage(run.target.stageId) && run.state !== 'running') read()
    })
    window.addEventListener('focus', read)
    read()
    return () => {
      live = false
      clearTimeout(timer)
      offMotion()
      offRun()
      window.removeEventListener('focus', read)
    }
  }, [root])
  return snapshot?.root === root ? snapshot.items : noActions
}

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
  const actions = nav?.actions ?? noActions
  const active = queue ? [...queue.running, ...queue.waiting] : []
  const targetKey = ({ target }: RunView): string => `${target.assetId}/${target.stageId}`
  const recentTargets = new Set(active.filter(isAssetRun).map(targetKey))
  const failed = queue?.recent.filter(isAssetRun).filter((run) => {
    const key = targetKey(run)
    if (recentTargets.has(key)) return false
    recentTargets.add(key)
    return run.state === 'failed' && !!run.failure?.codexIssue
  }) ?? []
  const runs = [...active, ...failed]
  const labels = useStageLabels(root, [...new Set(runs.filter(isAssetRun).map(({ target }) => target.assetId))], open)
  useEffect(() => {
    if (!open) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [open])
  useEffect(() => {
    if (!runs.length && !actions.length) setOpen(false)
  }, [runs.length, actions.length])
  const activity = !active.length && localWork ? localWork : queue ? queueText(queue.running.length, queue.waiting.length) : ''
  const needsAction = actions.length + failed.length
  const text = needsAction ? `${active.length || localWork ? activity : '실행 중'} · 조치 ${needsAction}개` : activity
  if (!nav || (!runs.length && !actions.length)) return <span className="top-runs">{text}</span>
  return (
    <span className="top-runs">
      <button type="button" className="btn btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{text} {open ? '▴' : '▾'}</button>
      {open ? (
        <ul className="runs-menu" aria-label="도는 실행">
          {runs.map((run) => {
            const asset = isAssetRun(run) ? run.target : null
            const here = !!asset && nav.current?.assetId === asset.assetId && nav.current.stageId === asset.stageId
            const status = run.state === 'failed' ? runEndWords('failed', run) : run.state === 'queued' ? '기다리는 중'
              : `${reconnectingWords(run) ?? '실행 중'} · ${elapsedText(run.startedAt, now)}`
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
                    실행 {run.number} · {workerLabel(run.worker, true)} · {status}{here ? ' · 지금 보는 화면' : ''}
                  </p>
                </div>
                <button type="button" className="btn btn-sm" disabled={here} onClick={go}>{here ? '보는 중' : '그 화면으로'}</button>
              </li>
            )
          })}
          {actions.map(({ target, label, kind }) => (
            <li key={`${target.assetId}/${target.stageId}`}>
              <div>
                <p className="strong">{nav.nameOf(target.assetId)} · {label}</p>
                <p className="hint">{MOTION_ACTION_WORDS[kind]}</p>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => {
                setOpen(false)
                nav.open({ target, showResult: kind === 'waiting' })
              }}>그 화면으로</button>
            </li>
          ))}
        </ul>
      ) : null}
    </span>
  )
}
