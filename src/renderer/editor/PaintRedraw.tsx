import { useEffect, useState } from 'react'
import type { PaintRunAcceptRequest, PaintRunDetail, PaintRunResult } from '../../shared/paint'
import type { PaintEditorTarget } from '../../shared/paintEditor'
import type { RunView } from '../../shared/runs'
import { RunChoiceFields, saveTool, useRunChoice } from '../common/RunChoice'

export function useRedrawResult(runId: string | null, hash: string | null) {
  const [read, setRead] = useState<{ key: string; result?: PaintRunResult; error?: string } | null>(null)
  const key = runId && hash ? `${runId}/${hash}` : null
  useEffect(() => {
    if (!key || !runId) return
    let live = true
    const fail = (error: string) => { if (live) setRead({ key, error }) }
    void window.aixelRuns.runResult(runId).then((reply) => {
      if (!live) return
      if (!reply.ok) return fail(reply.error)
      const detail = reply.result?.detail
      if (!reply.result || !detail || typeof detail !== 'object' || !('overlaps' in detail) || !Array.isArray(detail.overlaps)) {
        return fail('2D 그림 실행 결과를 읽을 수 없습니다.')
      }
      setRead({ key, result: { ...reply.result, detail: detail as PaintRunDetail } })
    }, (e: unknown) => fail(e instanceof Error ? e.message : String(e)))
    return () => { live = false }
  }, [key, runId])
  return read?.key === key ? read : null
}

export function PaintRedraw({ target, run, hash, blocked, smaller, busy, result, resultError, showResult, perform, refresh }: {
  target: PaintEditorTarget
  run: RunView | undefined
  hash: string | null
  blocked: string | null
  smaller: boolean
  busy: boolean
  result: PaintRunResult | null
  resultError?: string
  showResult(): void
  perform(operation: () => Promise<void>): Promise<void>
  refresh(): Promise<void>
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [featherPx, setFeather] = useState(0)
  const pick = useRunChoice('none', run?.worker.type === 'cli' ? run.worker.choice : null)
  const going = run?.state === 'queued' || run?.state === 'running'
  const waiting = run?.state === 'done' && run.decision === 'waiting'
  const why = busy ? '작업본을 저장하는 중입니다.' : blocked ?? pick.why ??
    (!reason.trim() ? '다시 그릴 이유를 써 주세요.' :
      !Number.isInteger(featherPx) || featherPx < 0 || featherPx > 32 ? '경계를 섞을 범위를 0–32px로 넣어 주세요.' : null)

  return <section className="pe-run">
    {going || waiting ? <>
      <p className="hint">{going ? run.state === 'queued' ? '다시 그리기 대기 중' : run.progress.lastLine || '다시 그리는 중' : '받아들이기 대기 중'}</p>
      {going && <button className="btn" type="button" disabled={busy || run.stopping} onClick={() => void perform(async () => {
        const answer = await window.aixelRuns.cancelRun(run.runId)
        if (!answer.ok) throw new Error(answer.error)
      })}>실행 취소</button>}
      {run.stopping && <p className="hint">실행을 취소하는 중입니다.</p>}
      {waiting && <>
        <button className="btn" type="button" disabled={!result} onClick={showResult}>다시 그린 그림 비교</button>
        <button className="btn" type="button" disabled={busy} onClick={() => void perform(async () => {
          const answer = await window.aixelRuns.discardRun(run.runId)
          if (!answer.ok) throw new Error(answer.error)
        })}>결과 버리기</button>
        {result ? <RedrawPicks key={`${result.runId}/${result.aiHash}/${result.draftHash}`} result={result} busy={busy} onAccept={(request) => void perform(async () => {
          const answer = await window.aixelRuns.acceptRun(request)
          if (!answer.ok) throw new Error(answer.error)
          await refresh()
        })} /> : <p className="hint">{resultError ?? '다시 그린 그림을 읽는 중입니다.'}</p>}
      </>}
    </> : <>
      <button className="btn" type="button" aria-expanded={open} disabled={busy || !!blocked} onClick={() => setOpen(!open)}>AI에게 다시 요청</button>
      <p className="hint pe-reason">{busy ? '작업본 저장 중' : blocked ?? run?.failure?.reason ?? ''}</p>
      {open && <div className="pe-fields">
        <label>수정 이유 <textarea rows={2} value={reason} onChange={(e) => setReason(e.currentTarget.value)} /></label>
        <label>가장자리 섞기 <input type="number" min={0} max={32} value={Number.isNaN(featherPx) ? '' : featherPx}
          onChange={(e) => setFeather(e.currentTarget.valueAsNumber)} /> px</label>
        <RunChoiceFields pick={pick} />
        <button className="btn-primary" type="button" disabled={!!why} onClick={() => void perform(async () => {
          if (why || !hash) return
          const answer = await window.aixelRuns.startRun({
            target, seenDraftHash: hash, worker: { type: 'cli', choice: pick.choice },
            task: { kind: 'method', payload: { kind: 'paint-masked', reason: reason.trim(), featherPx } }
          })
          if (!answer.ok) throw new Error(answer.error)
          saveTool(pick.choice.tool)
          setOpen(false)
        })}>다시 그리기</button>
        <p className="hint pe-reason">{why ?? (smaller ? '줄여서 그린 뒤 키웁니다.' : '마스크 안의 그림을 다시 그립니다.')}</p>
      </div>}
    </>}
  </section>
}

function RedrawPicks({ result, busy, onAccept }: {
  result: PaintRunResult
  busy: boolean
  onAccept(request: PaintRunAcceptRequest): void
}): React.JSX.Element {
  const { aiPixels, minePixels, overlaps, blockedWhy, alignmentWarning } = result.detail
  const [choices, setChoices] = useState<Partial<Record<string, 'mine' | 'ai'>>>({})
  const picks = overlaps.flatMap(({ x, y }) => {
    const keep = choices[`${x},${y}`]
    return keep ? [{ x, y, keep }] : []
  })
  const why = busy ? '작업본을 저장하는 중입니다.' : blockedWhy ??
    (picks.length !== overlaps.length ? '겹친 타일마다 남길 그림을 골라 주세요.' : null)
  return <div className="pe-fields">
    <p className="hint">AI만 고친 픽셀 {aiPixels}개 · 내가 고친 픽셀 {minePixels}개</p>
    {alignmentWarning && <p className="hint">{alignmentWarning}</p>}
    {overlaps.map(({ x, y, pixels }) => {
      const key = `${x},${y}`
      return <label key={key}>타일 ({x}, {y}) · {pixels}개
        <select value={choices[key] ?? ''} onChange={(e) => {
          const keep = e.currentTarget.value
          setChoices({ ...choices, [key]: keep === 'mine' || keep === 'ai' ? keep : undefined })
        }}>
          <option value="">남길 그림</option><option value="mine">내 그림</option><option value="ai">AI 그림</option>
        </select>
      </label>
    })}
    <button className="btn-primary" type="button" disabled={!!why} onClick={() => onAccept({
      runId: result.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [], detail: { picks }
    })}>받아들이기</button>
    <p className="hint pe-reason">{why}</p>
  </div>
}
