import { useRef, useState } from 'react'
import type { EditorTarget } from '../../shared/editor'
import type { RunTask, RunView, RunWorker } from '../../shared/runs'
import type { StageView } from '../../shared/stages'
import { RunChoiceFields, saveTool, useRunChoice } from '../common/RunChoice'
import { redoBlock, scopeText, workerLabel } from '../stage/words'

export function EditorRun({ target, stage, run, docHash, onStarted }: {
  target: EditorTarget
  stage: StageView | null
  run: RunView | null
  docHash: string
  onStarted: (message: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const pick = useRunChoice()
  const worker: RunWorker = { type: 'cli', choice: pick.choice }
  const task: RunTask = { kind: 'redo', redo: { kind: 'reason', reason: reason.trim() } }
  const why = stage
    ? redoBlock(stage, { kind: 'reason', reason, painted: [], count: 1, inputVersion: null, cuts: [] }, run) ?? pick.why
    : '단계를 읽는 중입니다…'

  const send = async (): Promise<void> => {
    if (!stage || why || sending.current) return
    sending.current = true
    setBusy(true)
    setError(null)
    try {
      saveTool(pick.choice.tool)
      const started = await window.aixelRuns.startRun({
        target: { ...target, stageId: stage.def.id },
        task,
        worker,
        seenDraftHash: docHash
      })
      if (!started.ok) return setError(started.error)
      setReason('')
      setOpen(false)
      if (started.message) onStarted(started.message)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  return (
    <>
      <button type="button" className="btn btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        AI에게 다시 요청
      </button>
      {open ? (
        <div className="settings ed-run-form" role="dialog" aria-label="AI에게 다시 요청">
          <label className="field-label" htmlFor="ed-run-reason">고칠 이유</label>
          <textarea id="ed-run-reason" className="input textarea" value={reason} onChange={(e) => setReason(e.target.value)} />
          {stage ? <p className="strong scope-line">범위: {scopeText(stage, task, null, workerLabel(worker))}</p> : null}
          <RunChoiceFields pick={pick} />
          <div className="run-actions">
            <button type="button" className="btn btn-sm" disabled={!!why || busy} onClick={() => void send()}>다시 요청</button>
          </div>
          <p className={error || why ? 'hint hint-warn why-slot' : 'hint why-slot'} role="status">{error ?? why ?? (busy ? '보내는 중입니다…' : '')}</p>
        </div>
      ) : null}
    </>
  )
}
