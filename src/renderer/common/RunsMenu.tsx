import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { isMotionStage, type MotionAction } from '../../shared/motions'
import { reconnectingWords, resolvedCodexFailure, RUN_END_WORDS, runEndWords } from '../workspace/runEndWords'
import { isAssetRun, isBodySketchTarget, type RunQueueView, type RunView } from '../../shared/runs'
import type { DesignJob } from '../../shared/styles'
import type { StageView } from '../../shared/stages'
import { assetStageKey, codexFailures, runDestination, targetKey } from './runQueue'
import { usePopClose } from '../stage/usePopClose'
import { aiRun, waitText, waitWords } from '../workspace/runWaitWords'
import { elapsedText, lastResponseText, queueText, workerLabel } from '../stage/words'

/** U2 (27): what the top bar's run list needs from the app: the screen a run belongs to, and names to show. */
export interface RunNav {
  open: (entry: Pick<RunView, 'target'> & { showResult?: boolean; blockCandidate?: boolean }) => void
  actions: MotionAction[] | null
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

export function useMotionActions(root: string | null): MotionAction[] | null {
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
        }, () => {
          if (live && request === revision) setSnapshot((current) => current?.root === root ? current : { root, items: noActions })
        })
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
  return snapshot?.root === root ? snapshot.items : null
}


export function useDesignJobs(root: string | null): DesignJob[] {
  const [jobs, setJobs] = useState<DesignJob[]>([])
  useEffect(() => {
    let pushed = false
    const off = window.aixelStyles.onDesignJobs((items) => {
      pushed = true
      setJobs(items)
    })
    void window.aixelStyles.designJobs().then((items) => {
      if (!pushed) setJobs(items)
    })
    return () => { pushed = true; off() }
  }, [])
  return useMemo(() => jobs.filter((job) => job.root === root), [jobs, root])
}

type StageStatus = { label: string; committedAt?: string }
const noStages = new Map<string, StageStatus>()

/** Follow confirmations even while the menu is closed, since they clear its action count. */
function useRunStages(root: string | null, targets: RunView['target'][]): Map<string, StageStatus> {
  const [snapshot, setSnapshot] = useState<{ root: string; stages: Map<string, StageStatus> } | null>(null)
  const key = JSON.stringify([...new Set(targets.map(assetStageKey))].sort())
  useEffect(() => {
    const targetKeys = JSON.parse(key) as string[]
    if (!root || !targetKeys.length) return
    let live = true
    const entries = targetKeys.map((id) => {
      const slash = id.lastIndexOf('/')
      return { root, assetId: id.slice(0, slash), stageId: id.slice(slash + 1) }
    })
    const ids = new Set(entries.map(({ assetId }) => assetId))
    const stages = new Map<string, StageStatus>()
    const pushed = new Set<string>()
    const save = (stage: StageView, fromPush: boolean): void => {
      const id = `${stage.assetId}/${stage.def.id}`
      if (fromPush) pushed.add(id)
      if (fromPush || !pushed.has(id)) stages.set(id, { label: stage.def.label, committedAt: stage.versions.at(-1)?.committedAt })
    }
    const publish = (): void => setSnapshot({ root, stages: new Map(stages) })
    const off = window.aixelStages.onStageChanged((stage) => {
      if (!ids.has(stage.assetId)) return
      save(stage, true)
      publish()
    })
    const staticStages = [...ids].map((assetId) => window.aixelStages.listStages({ root, assetId }).then((r) =>
      r.ok ? r.stages : [], () => []))
    const motionStages = entries.filter(({ stageId }) => isMotionStage(stageId)).map((target) =>
      window.aixelMotions.open(target).then(({ name }) => {
        const id = assetStageKey(target)
        if (!pushed.has(id)) stages.set(id, { label: name })
      }, () => undefined))
    void Promise.all([Promise.all(staticStages), Promise.all(motionStages)]).then(([lists]) => {
      if (!live) return
      for (const stage of lists.flat()) save(stage, false)
      publish()
    })
    return () => { live = false; off() }
  }, [root, key])
  return snapshot?.root === root ? snapshot.stages : noStages
}

/** 「실행 N개 도는 중」: with runs going it opens the list of them, each with a button to its screen. */
export function RunsMenu({ root, queue, localWork, disabledWhy }: { disabledWhy?: string; root: string | null; queue: RunQueueView | null; localWork?: string }): React.JSX.Element {
  const nav = useContext(RunNavContext)
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLSpanElement>(null)
  const close = useCallback(() => setOpen(false), [])
  usePopClose(open, menu, close, true)
  const [now, setNow] = useState(Date.now())
  const jobs = useDesignJobs(root)
  const drawing = jobs[0]
  const pending = queue?.pending ?? []
  const resultKeys = new Set(pending.map(targetKey))
  const actions = (nav?.actions ?? noActions).filter((a) => a.kind !== 'waiting' || !resultKeys.has(assetStageKey(a.target)))
  const active = queue ? [...queue.running, ...queue.waiting] : []
  const focus = active.filter(isAssetRun).find(aiRun)
  const recentFailures = queue ? codexFailures(queue) : []
  const stages = useRunStages(root, [...recentFailures, ...(open ? [...active, ...pending] : focus ? [focus] : [])].filter(isAssetRun).map(({ target }) => target))
  const failed = recentFailures.filter((run) => !isAssetRun(run) ||
    !resolvedCodexFailure(run, stages.get(assetStageKey(run.target))?.committedAt))
  const runs = [...active, ...pending, ...failed]
  useEffect(() => {
    if (!open && !focus && !drawing) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [open, focus?.runId, drawing?.runId])
  useEffect(() => {
    if (!runs.length && !actions.length && !jobs.length) setOpen(false)
  }, [runs.length, actions.length, jobs.length])
  const activity = drawing ? [drawing.progress + lastResponseText(drawing.lastResponseAt, now), elapsedText(drawing.startedAt, now),
    jobs.length + active.length > 1 ? queueText(jobs.length + (queue?.running.length ?? 0), queue?.waiting.length ?? 0) : '',
    pending.length ? waitWords.pending(pending.length) : ''].filter(Boolean).join(' · ')
    : pending.length ? waitWords.pending(pending.length)
    : focus ? waitText(focus, now, stages.get(assetStageKey(focus.target))?.label ?? '')
    : !active.length && localWork ? localWork : queue ? queueText(queue.running.length, queue.waiting.length) : ''
  const needsAction = actions.length + failed.length
  const actionText = needsAction ? `조치 ${needsAction}개` : ''
  const text = needsAction && !pending.length && !active.length && !drawing && !localWork ? actionText : [activity, actionText].filter(Boolean).join(' · ')
  if (!nav || (!runs.length && !actions.length && !jobs.length)) return <span className="top-runs">{text}</span>
  return (
    <span className="top-runs" ref={menu}>
      <button type="button" className={pending.length ? 'btn btn-sm run-pending' : 'btn btn-sm'} aria-expanded={open} onClick={() => setOpen(!open)}>{text} {open ? '▴' : '▾'}</button>
      {open ? (
        <ul className="runs-menu" aria-label="도는 실행">
          {jobs.map(({ target, progress, startedAt, runId, lastResponseAt }) => {
            if (!target) return <li key={runId}><p>{progress} · {elapsedText(startedAt, now)}</p></li>
            const { assetId, stageId } = target
            const here = nav.current?.assetId === assetId && nav.current.stageId === stageId
            return (
              <li key={runId}>
                <div>
                  <p className="strong">{nav.nameOf(assetId)}</p>
                  <p className="hint">{progress} · {elapsedText(startedAt, now)}{lastResponseText(lastResponseAt, now)}</p>
                </div>
                <button type="button" className="btn btn-sm" disabled={here || !!disabledWhy} title={disabledWhy} onClick={() => {
                  setOpen(false)
                  nav.open({ target })
                }}>{here ? '보는 중' : '그 화면으로'}</button>
              </li>
            )
          })}
          {runs.map((run) => {
            const asset = isAssetRun(run) ? run.target : null
            const here = run.state !== 'done' && !!asset && nav.current?.assetId === asset.assetId && nav.current.stageId === asset.stageId
            const status = run.state === 'done' ? RUN_END_WORDS.waiting : run.state === 'failed' ? runEndWords('failed', run) : run.state === 'queued' ? '기다리는 중'
              : `${reconnectingWords(run) ?? '실행 중'} · ${elapsedText(run.startedAt, now)}`
            const go = (): void => {
              setOpen(false)
              if (isBodySketchTarget(run.target)) nav.openSketch(run.target.bodySketch.sketchId)
              else if (isAssetRun(run)) nav.open(runDestination(run))
            }
            return (
              <li key={run.runId}>
                <div>
                  <p className="strong">{asset ? `${nav.nameOf(asset.assetId)} · ${stages.get(assetStageKey(asset))?.label ?? '동작'}` : '몸 그림'}</p>
                  <p className="hint">
                    실행 {run.number} · {workerLabel(run.worker, true)} · {status}{here ? ' · 지금 보는 화면' : ''}
                  </p>
                </div>
                <button type="button" className="btn btn-sm" disabled={here || !!disabledWhy} title={disabledWhy} onClick={go}>{here ? '보는 중' : '그 화면으로'}</button>
              </li>
            )
          })}
          {actions.map(({ target, label, kind }) => (
            <li key={`${target.assetId}/${target.stageId}`}>
              <div>
                <p className="strong">{nav.nameOf(target.assetId)} · {label}</p>
                <p className="hint">{MOTION_ACTION_WORDS[kind]}</p>
              </div>
              <button type="button" className="btn btn-sm" disabled={!!disabledWhy} title={disabledWhy} onClick={() => {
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
