import { useEffect, useState } from 'react'
import type { MotionList, MotionView } from '../../shared/motions'
import type { RunView } from '../../shared/runs'
import { DIRECTION_WORDS } from '../../shared/rig'
import { WorkProgress } from './WorkProgress'
import { NextAction } from './NextAction'
import { elapsedText, isEnded, motionConfirmedText, motionRuns, workerScope } from './words'

/** A built motion's cuts, played in place (Codex 시안 리뷰 ②): the person need not open it to see the result. */
function MotionResult({ view }: { view: MotionView }): React.JSX.Element {
  const [playing, setPlaying] = useState(false)
  const [index, setIndex] = useState(0)
  const frame = view.frames[index % Math.max(1, view.frames.length)]
  useEffect(() => {
    if (!playing || !frame) return
    const timer = setTimeout(() => setIndex((i) => (i + 1) % view.frames.length), frame.durationMs)
    return () => clearTimeout(timer)
  }, [playing, index, frame?.durationMs, view.frames.length])
  const seconds = view.frames.reduce((sum, { durationMs }) => sum + durationMs, 0) / 1000
  return (
    <div className="todo-result">
      {frame ? <img src={frame.preview} alt={`${view.name} 컷 ${index + 1}`} /> : <span />}
      <div>
        <p className="strong">{view.name}</p>
        <p className="hint">{view.direction ? DIRECTION_WORDS[view.direction.dir] : '기준 방향'} · {view.frames.length}컷 · 한 바퀴 {seconds.toFixed(2)}초</p>
        <button type="button" className="btn btn-sm" aria-pressed={playing} onClick={() => setPlaying(!playing)}>{playing ? '멈춤' : '재생'}</button>
      </div>
    </div>
  )
}

/**
 * U2-8: the motion screen's 「할 일」 top. While cuts are built: the time and 「만들기 취소」. Once a motion is built with
 * nothing that must be fixed: its result to play, and 확정 (after opening it, when another motion is open).
 */
export function useMotionNext({ root, assetId, runs, list, stageId, onOpen, onFocusMotion, onChanged }: {
  root: string
  assetId: string
  runs: RunView[]
  list: MotionList | null
  stageId: string | null
  onOpen: (stageId: string) => void
  onFocusMotion: (stageId: string, section: 'result' | 'review') => void
  onChanged: () => void
}): { node: React.ReactNode; primary: boolean } | null {
  const mine = motionRuns(runs).filter(({ task, worker }) => task.kind !== 'check' || worker.type !== 'app')
  const going = mine.find((run) => !isEnded(run)) ?? null
  const press = list?.pick?.jobs.find(({ running }) => running)
  const rebuild = list?.oldBase?.rebuild?.progress
  const last = going || press || rebuild ? null : mine.find((run) => run.state === 'done' && run.decision !== 'discarded') ?? null
  const [now, setNow] = useState(Date.now())
  const [view, setView] = useState<MotionView | null>(null)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  useEffect(() => {
    if (!going || press?.progress || rebuild) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [going?.runId, !!press?.progress, !!rebuild])
  const lastKey = last ? `${last.runId}:${last.decision}` : ''
  const versionKey = list?.motions.map(({ stageId: id, version }) => `${id}:${version}`).join(',') ?? ''
  useEffect(() => {
    setView(null)
    if (!last) return
    let live = true
    void window.aixelMotions.open({ root, assetId, stageId: last.target.stageId }).then((value) => live && setView(value), () => undefined)
    return () => { live = false }
  }, [root, assetId, lastKey, versionKey])
  const nameOf = (id: string): string => list?.motions.find(({ stageId: s }) => s === id)?.name ?? '동작'

  if (rebuild) {
    return {
      primary: false,
      node: <NextAction chip={{ text: '작업 중', tone: 'work' }}
        title={rebuild.name ? `「${rebuild.name}」 다시 만드는 중` : '옛 기준 동작 다시 만드는 중'}>
        <p className="hint todo-rebuild-progress"><WorkProgress {...rebuild} total /></p>
        <button type="button" className="btn" disabled={rebuild.stopping}
          onClick={() => void window.aixelMotions.stopRebuild({ root, assetId })}>
          {rebuild.stopping ? '멈추는 중' : '만들기 취소'}
        </button>
      </NextAction>
    }
  }
  if (press?.progress) return {
    primary: false,
    node: <NextAction chip={{ text: '작업 중', tone: 'work' }} title={`「${press.name}」 만드는 중`}>
      <p className="hint"><WorkProgress {...press.progress} /></p>
      {going && press.stages.some(({ stageId }) => stageId === going.target.stageId) ? (
        <button type="button" className="btn" disabled={going.stopping} onClick={() => void window.aixelMotions.stopPick({ root, assetId }, press.name)}>
          {going.stopping ? '멈추는 중' : '만들기 취소'}
        </button>
      ) : null}
    </NextAction>
  }
  if (going) {
    const queued = going.state === 'queued'
    const name = nameOf(going.target.stageId)
    return {
      primary: false,
      node: (
        <NextAction chip={{ text: queued ? '실행 대기' : '작업 중', tone: queued ? 'wait' : 'work' }}
          title={name}
          time={queued ? null : elapsedText(going.startedAt, now)} text={`실행 ${going.number} · ${workerScope(going.worker)}`}>
          <button type="button" className="btn" disabled={going.stopping} onClick={() => void window.aixelRuns.cancelRun(going.runId)}>
            {going.stopping ? '멈추는 중' : '만들기 취소'}
          </button>
        </NextAction>
      )
    }
  }
  if (!last) return said ? { primary: false, node: <NextAction text={said} /> } : null
  const target = { root, assetId, stageId: last.target.stageId }
  const name = nameOf(target.stageId)
  const here = stageId === target.stageId
  if (last.decision === 'waiting') return {
    primary: !here,
    node: (
      <NextAction chip={{ text: '결과 도착', tone: 'mine' }} title={name}>
        <div className="todo-next-buttons">
          <button type="button" className={here ? 'btn' : 'btn btn-primary'} onClick={() => onFocusMotion(target.stageId, 'result')}>결과 보기</button>
        </div>
      </NextAction>
    )
  }
  if (view?.stageId === target.stageId && view.draftHash && view.frames.length && !view.review && !view.confirmedSame && !view.needsSourceChoice &&
    view.sourceVersion === view.selectedSourceVersion && !view.drawnBlocks?.length) return {
    primary: false,
    node: <NextAction chip={{ text: '그림 검토 필요', tone: 'mine' }} title={name}>
      <button type="button" className="btn" onClick={() => onFocusMotion(target.stageId, 'review')}>그림 검토 열기</button>
    </NextAction>
  }
  if (!view || view.stageId !== target.stageId || !view.canConfirm || !view.draftHash) return said ? { primary: false, node: <NextAction text={said} /> } : null
  const draftHash = view.draftHash
  const directions = list?.motions.some(({ direction }) => direction?.of === view.name) ?? false
  const next = (view.versions.at(-1) ?? 0) + 1
  const confirmText = `${view.name} ${next}판으로 확정${directions ? ' · 기준 방향만' : ''}`
  const confirm = async (): Promise<void> => {
    setBusy(true)
    try {
      const done = await window.aixelMotions.confirm(target, draftHash)
      setSaid(motionConfirmedText(done.name, done.version))
      onChanged()
    } catch (error) {
      setSaid(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  return {
    primary: true,
    node: (
      <NextAction title={`확정 가능 · 실행 ${last.number}`}>
        <MotionResult view={view} />
        {here ? null : <div className="todo-next-buttons"><button type="button" className="btn-primary" onClick={() => onOpen(target.stageId)}>{view.name} 열어 보기</button></div>}
        <div className="todo-next-buttons">
          <button type="button" className={here ? 'btn-primary' : 'btn'} disabled={busy} onClick={() => void confirm()}>{confirmText}</button>
        </div>
        {said ? <p className="hint" role="status">{said}</p> : null}
      </NextAction>
    )
  }
}
