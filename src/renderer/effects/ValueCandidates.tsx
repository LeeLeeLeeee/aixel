import { useEffect, useMemo, useState } from 'react'
import type { StageEffect } from '../../shared/effectStage'
import type { ValueCandidate, ValueCandidatesProps, ValueRequestRunView, ValueRequestView } from '../../shared/valueCandidates'
import { EffectThumb } from './EffectThumb'
import { valueStageEffect } from './valueStageEffect'
import './effectSet.css'

const going = (run: ValueRequestRunView | undefined): boolean => run?.state === 'queued' || run?.state === 'running'

function runLine(run: ValueRequestRunView): string {
  if (run.state === 'queued') return `기다리는 중${run.ahead ? ` · 앞에 ${run.ahead}개` : ''}`
  if (run.state === 'running') return '값 후보 만드는 중'
  if (run.state === 'failed') return ['후보 만들기 실패', run.failure?.reason, run.failure?.code === 'result-missing' ? run.failure.detail : null].filter(Boolean).join(' · ')
  if (run.state === 'canceled') return '요청 취소'
  return `후보 ${run.progress.done ?? 0}개`
}

/**
 * 값 편집기의 「값 후보」 칸(설계 3-2절): 말로 요청 → Codex 값 후보 3개를 함께 재생하고, 하나를 골라 무대에서 작업본과 견준 뒤 씁니다.
 * 그림은 만들지 않고 값만 받습니다. 칸 크기는 정해 두어 후보가 와도 편집기가 밀리지 않습니다.
 */
export function ValueCandidates({ root, assetId, working, palettes, onUse, onCompare, workspace = false }: ValueCandidatesProps & { workspace?: boolean }): React.JSX.Element {
  const [view, setView] = useState<ValueRequestView | null>(null)
  const [request, setRequest] = useState('')
  const [again, setAgain] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)
  const [runAt, setRunAt] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // W65: before any request the panel is one folded line; once opened, or with a request on record, the three slots
  // keep their size so candidates arriving do not move the editor.
  const [opened, setOpened] = useState(workspace)

  const read = (): void => void window.aixelValueCandidates.latest(root, assetId).then(setView)
  useEffect(() => {
    read()
    return window.aixelValueCandidates.onRunChanged((run) => {
      if (run.target.valueRequest.assetId === assetId) read()
    })
  }, [root, assetId])

  const runs = view?.runs ?? []
  const doneRuns = runs.filter((run) => run.state === 'done')
  const shownRun = doneRuns[Math.min(runAt, Math.max(0, doneRuns.length - 1))]
  const candidates = (view?.candidates ?? []).filter((c) => c.runId === shownRun?.runId)
  const latest = runs[0]
  const pickedCandidate = candidates.find((c) => c.id === picked) ?? null
  const gameKey = (palettes.game ?? []).join(',')
  const effects = useMemo(() => {
    const game = palettes.game ? { game: [...palettes.game] } : {}
    return new Map<string, StageEffect>(candidates.flatMap((c) => c.file ? [[c.id, valueStageEffect(c.file, game)] as const] : []))
  }, [view, shownRun?.runId, gameKey])
  const workingEffect = useMemo(() => working.layers.some((layer) => !layer.hidden)
    ? valueStageEffect(working, palettes.game ? { game: [...palettes.game] } : {})
    : null, [working, gameKey])
  const name = (c: ValueCandidate): string => `후보 ${c.index}`

  // The picked candidate goes to the editor's stage compare row (끔, 밀어 보기, 겹쳐 보기 are the stage's).
  useEffect(() => {
    if (!pickedCandidate?.file) return onCompare(null)
    onCompare({
      choices: candidates.filter((c) => c.file).map((c) => ({ key: c.id, label: name(c) })),
      picked: pickedCandidate.id,
      onPick: (key) => setPicked(key),
      effect: effects.get(pickedCandidate.id) ?? null
    })
  }, [pickedCandidate?.id, effects])
  useEffect(() => () => onCompare(null), [])

  const start = async (): Promise<void> => {
    setBusy(true)
    const r = await window.aixelValueCandidates.start({ root, assetId, request, base: working })
    setBusy(false)
    if (!r.ok) return setError(r.error)
    setError(null)
    setRequest('')
    setPicked(null)
    setRunAt(0)
    read()
  }
  const rerun = async (): Promise<void> => {
    if (!view) return
    setBusy(true)
    const r = await window.aixelValueCandidates.rerun({ root, requestId: view.requestId, reason: again, ...(pickedCandidate ? { from: pickedCandidate.id } : {}) })
    setBusy(false)
    if (!r.ok) return setError(r.error)
    setError(null)
    setAgain('')
    setPicked(null)
    setRunAt(0)
    read()
  }
  const retry = async (): Promise<void> => {
    if (!latest) return
    const r = await window.aixelRuns.retryRun(latest.runId)
    if (!r.ok) setError(r.error)
    read()
  }

  if (!opened && !view && !going(latest)) {
    return (
      <section className="card value-candidates value-candidates-folded" aria-label="값 후보">
        <div className="value-candidate-row">
          <h2>값 후보</h2>
          <span className="hint" style={{ flex: 1 }}>값 후보 3개 · 그림 없음</span>
          <button type="button" className="btn" aria-expanded={false} onClick={() => setOpened(true)}>값 후보 요청 열기</button>
        </div>
      </section>
    )
  }

  return (
    <section className="card value-candidates" aria-label="값 후보">
      <div className="value-candidate-row">
        <h2>값 후보</h2>
        <span className="hint" style={{ flex: 1 }}>{view ? `요청 「${view.request}」` : '값 후보 3개 · 그림 없음'}</span>
        <button type="button" className="btn" disabled={!candidates.length} aria-pressed={playing} onClick={() => setPlaying(!playing)}>{playing ? '멈춤' : '함께 재생'}</button>
      </div>
      <p className="hint" role="status" data-testid="value-run-line" style={{ minHeight: '1.4em' }}>{[latest && runLine(latest), error].filter(Boolean).join(' · ')}</p>
      {latest?.state === 'failed' ? <div className="value-candidate-row"><button type="button" className="btn" onClick={() => void retry()}>요청 다시 보내기</button></div> : null}
      <div className="value-candidate-list" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
        <div className="value-candidate">
          <EffectThumb key={`working-${playing}`} effect={workingEffect} width={64} height={60} paused={!playing} label="작업본" empty="레이어 없음" />
          <strong>작업본</strong>
        </div>
        {[1, 2, 3].map((n) => {
          const c = candidates.find((x) => x.index === n)
          const effect = c ? effects.get(c.id) ?? null : null
          return (
            <button key={n} type="button" className="value-candidate" disabled={!c?.file} aria-pressed={!!c && picked === c.id}
              onClick={() => c && setPicked(picked === c.id ? null : c.id)}>
              <EffectThumb key={`${shownRun?.runId}-${n}-${playing}`} effect={effect} width={64} height={60} paused={!playing} label={`후보 ${n}`}
                empty={going(latest) ? '만드는 중' : c?.problem ? '못 씀' : '없음'} />
              <strong>후보 {n}{c && picked === c.id ? ' · 비교 중' : ''}</strong>
              <span className="hint">{c ? (c.problem ? `못 씀 · ${c.problem}` : c.note) : ''}</span>
            </button>
          )
        })}
      </div>
      {doneRuns.length > 1 && shownRun ? (
        <div className="value-candidate-nav">
          <button type="button" className="btn btn-sm" disabled={runAt >= doneRuns.length - 1} onClick={() => { setRunAt(runAt + 1); setPicked(null) }}>◀ 이전 후보</button>
          <span className="hint">실행 {shownRun.number}의 후보
            {shownRun.task.kind === 'valueCandidates' && shownRun.task.reason ? ` · 다시 요청: ${shownRun.task.reason}` : ''}
          </span>
          <button type="button" className="btn btn-sm" disabled={runAt === 0} onClick={() => { setRunAt(runAt - 1); setPicked(null) }}>다음 후보 ▶</button>
        </div>
      ) : null}
      {view ? (
        <div className="value-candidate-row">
          <input className="input input-sm" aria-label="말로 다시 요청" placeholder={pickedCandidate ? `${name(pickedCandidate)}에서 다시: 파편을 더 멀리 튀게` : '다시 요청: 파편을 더 멀리 튀게'}
            value={again} onChange={(e) => setAgain(e.target.value)} />
          <button type="button" className="btn" disabled={busy || !again.trim() || going(latest)} onClick={() => void rerun()}>다시 요청</button>
        </div>
      ) : null}
      <div className="value-candidate-row">
        <input className="input input-sm" aria-label="말로 요청" placeholder="새 요청: 푸른 불꽃이 튀는 맞은 자리" value={request} onChange={(e) => setRequest(e.target.value)} />
        <button type="button" className="btn" disabled={busy || !request.trim() || going(latest)} onClick={() => void start()}>후보 3개 요청</button>
      </div>
      <p className="hint" style={{ minHeight: '1.4em' }}>{pickedCandidate?.file ? `받기 · 작업본 레이어 ${working.layers.length}개를 후보 레이어 ${pickedCandidate.file.layers.length}개로 바꿈 · 되돌리기 가능` : ''}</p>
      <div className="value-candidate-row">
        <button type="button" className="btn" disabled={!pickedCandidate?.file} onClick={() => pickedCandidate?.file && onUse({ ...pickedCandidate.file, id: working.id, name: working.name })}>
          받기
        </button>
        <button type="button" className="btn" disabled={!pickedCandidate?.file} onClick={() => setPicked(null)}>비교 끝내기</button>
      </div>
    </section>
  )
}
