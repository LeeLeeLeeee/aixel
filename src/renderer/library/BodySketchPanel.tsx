import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { BodySketchViewAngle } from '../../shared/bodySketch'
import { BODY_SKETCH_COUNT, type BodySketchCandidate, type BodySketchRunView, type BodySketchSummary, type BodySketchView } from '../../shared/bodySketchRuns'
import { useFocusCount } from '../useFocus'
import { reconnectingWords, runEndWords } from '../workspace/runEndWords'

const RUN_WORDS = { queued: '대기 중', running: '그리는 중', done: '완료', failed: '실패', canceled: '중단됨' } as const
const going = (run: BodySketchRunView): boolean => run.state === 'queued' || run.state === 'running'
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)
const runWords = (run: BodySketchRunView): string => reconnectingWords(run) ?? (run.failure?.codexIssue ? runEndWords('failed', run) : RUN_WORDS[run.state])

export function BodySketchPanel({ visible, root, sketchId, startRequest, onSketch, onClose, onDraft }: {
  visible: boolean
  root: string
  sketchId?: string
  startRequest: boolean
  onSketch: (id?: string) => void
  onClose: () => void
  onDraft: (id: string) => void
}): React.JSX.Element {
  const [adding, setAdding] = useState(startRequest)
  useEffect(() => { if (startRequest) setAdding(true) }, [startRequest])
  const [items, setItems] = useState<BodySketchSummary[]>([])
  const [error, setError] = useState('')
  const panel = useRef<HTMLElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const focus = useFocusCount()
  useEffect(() => {
    if (!visible) return
    let active = true
    let last = 0
    const read = (): void => {
      const request = ++last
      void window.aixelBodySketch.list(root).then((result) => {
        if (!active || request !== last) return
        setItems(result)
        setError('')
      }, (err: unknown) => {
        if (active && request === last) setError(errorText(err))
      })
    }
    read()
    const unsubscribe = window.aixelBodySketch.onRunChanged((run) => {
      if (run.target.root !== root) return
      if (run.state !== 'running') read()
      else setItems((old) => old.map((item) =>
        item.latestRun?.runId === run.runId && reconnectingWords(item.latestRun) !== reconnectingWords(run)
          ? { ...item, latestRun: run } : item))
    })
    return () => { active = false; unsubscribe() }
  }, [visible, root, focus, sketchId])

  useEffect(() => {
    if (sketchId) setAdding(false)
    if (!visible) return
    const target = sketchId ? content.current : adding ? panel.current : null
    target?.scrollIntoView({ block: 'start' })
  }, [visible, adding, sketchId])
  const recent = items.filter((item, i) => i < 4 || item.going)

  return (
    <section ref={panel} className="body-sketch" aria-label="그림으로 몸 틀 만들기">
      <button type="button" className="btn" aria-expanded={adding && !sketchId} onClick={() => { onSketch(); setAdding(true) }}>
        그림으로 새 몸 틀
      </button>
      {recent.length ? <ul className="body-sketch-recent" aria-label="최근 몸 그림">
        {recent.map((item) => <li key={item.sketchId}>
          <button type="button" className="name name-link" style={{ minHeight: 36 }} aria-current={sketchId === item.sketchId ? 'true' : undefined} onClick={() => { setAdding(false); onSketch(item.sketchId) }}>{item.label}</button>
          <span className="hint">{item.going ? reconnectingWords(item.latestRun) ?? '그림 요청 중' : item.candidateCount ? `후보 ${item.candidateCount}장` : item.latestRun ? runWords(item.latestRun) : '후보 없음'}</span>
        </li>)}
      </ul> : null}
      {error ? <SketchError error={error}>몸 그림 목록 읽기 실패</SketchError> : null}
      <div ref={content}>
        {adding && !sketchId ? <SketchRequest root={root} onStarted={onSketch} onClose={() => { setAdding(false); onClose() }} /> : null}
        {sketchId ? <SketchChoices key={sketchId} root={root} sketchId={sketchId} onDraft={onDraft} onClose={onClose} /> : null}
      </div>
    </section>
  )
}

function SketchRequest({ root, onStarted, onClose }: {
  root: string; onStarted: (id: string) => void; onClose: () => void
}): React.JSX.Element {
  const [label, setLabel] = useState('')
  const [request, setRequest] = useState('')
  const [view, setView] = useState<BodySketchViewAngle>('side')
  const [count, setCount] = useState<number>(BODY_SKETCH_COUNT.default)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const ready = label.trim() !== '' && request.trim() !== '' && !busy

  const start = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!ready) return
    setBusy(true)
    setError('')
    try {
      const result = await window.aixelBodySketch.start({ root, label, request, count, view })
      if (!result.ok) return setError(result.error)
      if (form.current) onStarted(result.sketchId)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form ref={form} className="body-sketch-content" aria-label="몸 그림 요청" onSubmit={(event) => void start(event)}>
      <label className="field-label" htmlFor="body-sketch-name">몸 틀 이름</label>
      <input id="body-sketch-name" className="input" autoFocus value={label} onChange={(event) => setLabel(event.target.value)} />
      <label className="field-label" htmlFor="body-sketch-request">몸 설명</label>
      <textarea id="body-sketch-request" className="input textarea" rows={3} value={request} onChange={(event) => setRequest(event.target.value)}
        placeholder="예: 다리가 여섯 개인 거미 로봇. 몸통은 납작한 원반." />
      <div className="pill-row" role="group" aria-label="몸 종류">
        <button type="button" className="pill pill-sm" aria-pressed={view === 'front'} onClick={() => setView('front')}>사람형 · 정면 T자</button>
        <button type="button" className="pill pill-sm" aria-pressed={view === 'side'} onClick={() => setView('side')}>다른 몸 · 옆모습</button>
      </div>
      <div className="body-sketch-options">
        <div className="pill-row" role="group" aria-label="후보 수">
          <span className="field-label">후보</span>
          {[1, 2, 3].map((n) => <button key={n} type="button" className="pill pill-sm" aria-pressed={count === n} onClick={() => setCount(n)}>{n}장</button>)}
        </div>
        <span className="hint">Codex</span>
      </div>
      <div className="pill-row">
        <button type="submit" className="btn-primary" disabled={!ready}>몸 그림 요청</button>
        <button type="button" className="btn" onClick={onClose}>그만두기</button>
      </div>
      <p className="hint body-sketch-status" role="status">{busy ? '요청 중' : ''}</p>
      {error ? <SketchError error={error}>몸 그림 요청 실패</SketchError> : null}
    </form>
  )
}

function SketchError({ error, children }: { error: string; children: string }): React.JSX.Element {
  return <details className="hint hint-warn">
    <summary>{children}</summary>
    <p>{error}</p>
  </details>
}

function SketchChoices({ root, sketchId, onDraft, onClose }: {
  root: string; sketchId: string; onDraft: (id: string) => void; onClose: () => void
}): React.JSX.Element {
  const [view, setView] = useState<BodySketchView | null>(null)
  const [updates, setUpdates] = useState<BodySketchRunView[]>([])
  const [selected, setSelected] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    let active = true
    let last = 0
    const read = (): void => {
      const request = ++last
      void window.aixelBodySketch.candidates(root, sketchId).then((result) => {
        if (!active || request !== last) return
        setView(result)
        if (!result) setError('몸 그림 요청을 찾지 못했습니다.')
      }, (err: unknown) => {
        if (active && request === last) setError(errorText(err))
      })
    }
    const unsubscribe = window.aixelBodySketch.onRunChanged((run) => {
      if (run.target.root !== root || run.target.bodySketch.sketchId !== sketchId) return
      setUpdates((old) => [run, ...old.filter((item) => item.runId !== run.runId)])
      if (!going(run)) read()
    })
    read()
    return () => { active = false; unsubscribe() }
  }, [root, sketchId])

  const chosen = view?.candidates.find((candidate) => candidate.id === selected && candidate.read)
  const allUnreadable = !!view?.candidates.length && view.candidates.every((candidate) => !candidate.read)
  const runs = [...new Map([...(view?.runs ?? []), ...updates].map((run) => [run.runId, run])).values()]
    .sort((a, b) => b.number - a.number)
  const rerun = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!view || busy || runs.some(going) || !reason.trim()) return
    setBusy(true)
    setError('')
    try {
      const latest = runs[0]
      const result = await window.aixelBodySketch.rerun({ root, sketchId, reason, count: latest?.task.kind === 'bodySketch' ? latest.task.count : undefined })
      if (!result.ok) return setError(result.error)
      setReason('')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  const draft = async (): Promise<void> => {
    if (!chosen || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await window.aixelBodySketch.draft(root, sketchId, chosen.id)
      if (!result.ok) return setError(result.error)
      if (section.current) onDraft(result.planId)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  const cancel = async (id: string): Promise<void> => {
    setError('')
    try {
      const result = await window.aixelBodySketch.cancel(id)
      if (!result.ok) setError(result.error)
    } catch (err) {
      setError(errorText(err))
    }
  }

  return (
    <section ref={section} className="body-sketch-content" aria-label="몸 그림 후보">
      <div className="body-sketch-heading">
        <h3>{view ? `${view.label} · 그림 후보` : '그림 후보'}</h3>
        <button type="button" className="btn" onClick={onClose}>닫기</button>
      </div>
      {view && <p className="hint">{view.request}</p>}
      {runs.map((run) => {
        const candidates = view?.candidates.filter((candidate) => candidate.runId === run.runId) ?? []
        return (
          <div key={run.runId} className="body-sketch-run">
            <div className="body-sketch-heading">
              <span className="field-label">실행 {run.number} · {run.stopping ? '중단 중' : runWords(run)}</span>
              {going(run) && <button type="button" className="btn" disabled={run.stopping} onClick={() => void cancel(run.runId)}>실행 중단</button>}
            </div>
            {run.task.kind === 'bodySketch' && run.task.reason ? <p className="hint">다시 요청한 이유 · {run.task.reason}</p> : null}
            {run.progress.generationNotice && <p className="hint hint-warn">{run.progress.generationNotice}</p>}
            {run.failure?.reason ? <SketchError error={[run.failure.reason, run.failure.code === 'result-missing' ? run.failure.detail : null].filter(Boolean).join(' · ')}>그림 요청 실패</SketchError> : null}
            {candidates.length ? <div className="body-sketch-candidates">
              {candidates.map((candidate) => <Candidate key={candidate.id} candidate={candidate} chosen={selected === candidate.id}
                onChoose={() => setSelected(candidate.id)} />)}
            </div> : run.state === 'done' && view?.runs.some((item) => item.runId === run.runId && item.state === 'done') ? <p className="hint">후보 없음</p> : null}
          </div>
        )
      })}
      {view ? <>
        <button type="button" className="btn-primary" disabled={busy || !chosen} onClick={() => void draft()}>이 그림으로 몸 틀 초안</button>
        <form className="body-sketch-content" aria-label="몸 그림 다시 요청" onSubmit={(event) => void rerun(event)}>
          <label className="field-label" htmlFor="body-sketch-reason">다시 요청 이유</label>
          {allUnreadable ? <p className="hint">고를 후보 없음</p> : null}
          <input id="body-sketch-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} />
          <button type="submit" className="btn" disabled={busy || runs.some(going) || !reason.trim()}>다시 요청</button>
        </form>
      </> : null}
      <p className="hint body-sketch-status" role="status">{!view && !error ? '후보 읽는 중' : ''}</p>
      {error ? <SketchError error={error}>{view ? '작업 실패' : '후보 읽기 실패'}</SketchError> : null}
    </section>
  )
}

function Candidate({ candidate, chosen, onChoose }: {
  candidate: BodySketchCandidate; chosen: boolean; onChoose: () => void
}): React.JSX.Element {
  const [showRead, setShowRead] = useState(false)
  const [sheet, setSheet] = useState<'flat' | 'volume'>('flat')
  const { index, runNumber, png, volume, width, height, read, problem } = candidate
  const volumeShown = sheet === 'volume' && !!volume
  return (
    <div className="body-sketch-candidate" role="group" aria-label={`실행 ${runNumber} 후보 ${index}`}>
      <div className="body-sketch-head">
        <span className="field-label">후보 {index}</span>
        <span className="body-sketch-sheet" role="group" aria-label={`후보 ${index} 보일 그림`} style={{ visibility: volume && width > 0 ? 'visible' : 'hidden' }}>
          <button type="button" className="btn" aria-pressed={sheet === 'flat'} onClick={() => setSheet('flat')}>단색</button>
          <button type="button" className="btn" aria-pressed={sheet === 'volume'} onClick={() => setSheet('volume')}>등고선</button>
        </span>
      </div>
      <div className="body-sketch-picture" style={{ aspectRatio: width > 0 && height > 0 ? width / height : 1 }}>
        {width > 0 && <img src={volumeShown ? volume! : png} alt={volumeShown ? `후보 ${index} 등고선 그림` : `후보 ${index} 그림`} />}
        {showRead && read ? <>
          <img className="body-sketch-mask" src={read.mask} alt="읽은 부위 색" />
          <svg className="body-sketch-bones" viewBox={`0 0 ${read.width} ${read.height}`} preserveAspectRatio="none" aria-hidden="true">
            {read.bones.map(({ a, b }, i) => <line key={i} x1={a.x + 0.5} y1={a.y + 0.5} x2={b.x + 0.5} y2={b.y + 0.5} />)}
            {read.bones.map(({ a }, i) => <circle key={i} cx={a.x + 0.5} cy={a.y + 0.5} r={2} />)}
          </svg>
        </> : null}
      </div>
      {read ? <>
        <p className="hint">부위 {read.bones.length}개{read.legPairs > 0 ? ` · 다리 ${read.legPairs}쌍` : ''}</p>
        <p className="hint" title={read.fallback.join(', ')}>선으로 대신 {read.fallback.length}개</p>
        {read.notes.length ? <p className="hint" title={read.notes.join('\n')}>단면과 두께 고침 {read.notes.length}개</p> : null}
        <button type="button" className="btn" aria-pressed={showRead} onClick={() => setShowRead(!showRead)}>읽은 부위 보기 · {showRead ? '켬' : '끔'}</button>
      </> : <p className="hint hint-warn">읽지 못함 · {problem}</p>}
      <label className="check-line"><input type="radio" name="body-sketch-candidate" aria-label={`실행 ${runNumber} 후보 ${index} 고르기`} checked={chosen} disabled={!read} onChange={onChoose} /> 고르기</label>
    </div>
  )
}
