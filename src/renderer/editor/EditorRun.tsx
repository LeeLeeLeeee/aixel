import { useEffect, useMemo, useRef, useState } from 'react'
import type { Rect } from '../../core/methods/pixel/tools'
import type { EditorLayer, EditorTarget, EditorView } from '../../shared/editor'
import { RIG_CUTS_TEXT, type MotionView } from '../../shared/motions'
import { DIRECTIONS_STAGE } from '../../shared/rig'
import type { RunTask, RunView, RunWorker } from '../../shared/runs'
import type { CellPoint, StageView } from '../../shared/stages'
import { RunChoiceFields, saveTool, useRunChoice } from '../common/RunChoice'
import { useAssetRuns } from '../common/TopBar'
import { redoBlock, scopeText, workerLabel } from '../stage/words'

export function EditorRun({ target, stage, run, docHash, canvas, layer, selection, onStarted }: {
  target: EditorTarget
  stage: StageView | null
  run: RunView | null
  docHash: string
  canvas: Pick<EditorView, 'width' | 'height' | 'frameId'>
  layer: EditorLayer | null
  selection: Rect | null
  onStarted: (message: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [pickedOnly, setPickedOnly] = useState(true)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const pick = useRunChoice()
  const worker: RunWorker = { type: 'cli', choice: pick.choice }
  const { width, height, frameId } = canvas
  const canPick = stage && !stage.def.candidates && stage.kindPanel?.firstCut !== frameId &&
    stage.def.id !== '05-item' && stage.def.id !== '06-poses' && stage.def.id !== DIRECTIONS_STAGE &&
    layer?.visible && (layer.kind === 'pixel' || layer.kind === 'fx')
  const cells = useMemo(() => {
    if (!open || !canPick || !selection) return []
    const cells: CellPoint[] = []
    for (let y = Math.max(0, selection.y); y < Math.min(height, selection.y + selection.height); y++) {
      for (let x = Math.max(0, selection.x); x < Math.min(width, selection.x + selection.width); x++) cells.push({ x, y })
    }
    return cells
  }, [open, canPick, selection, width, height])
  const selectedLayer = pickedOnly && cells.length ? layer : null
  const task: RunTask = {
    kind: 'redo',
    redo: selectedLayer ? { kind: 'painted', reason: reason.trim(), cells } : { kind: 'reason', reason: reason.trim() },
    ...(stage?.def.id === '05-tileset' ? { tileCut: frameId } : {})
  }
  const tool = workerLabel(worker)
  const why = stage
    ? redoBlock(stage, { kind: task.redo.kind, reason, painted: cells, count: 1, inputVersion: null, cuts: [] }, run) ?? pick.why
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
        seenDraftHash: docHash,
        ...(selectedLayer ? { editorSelection: { frameId, layerId: selectedLayer.id } } : {})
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
      <button type="button" className="btn btn-sm" aria-expanded={open} onClick={() => {
        if (!open) setPickedOnly(true)
        setOpen(!open)
      }}>
        AI에게 다시 요청
      </button>
      {open ? (
        <div className="settings ed-run-form" role="dialog" aria-label="AI에게 다시 요청">
          <label className="field-label" htmlFor="ed-run-reason">고칠 이유</label>
          <textarea id="ed-run-reason" className="input textarea" value={reason} onChange={(e) => setReason(e.target.value)} />
          {cells.length ? (
            <label className="field-label ed-run-scope">
              범위
              <select className="input input-sm" value={pickedOnly ? 'painted' : 'reason'} onChange={(e) => setPickedOnly(e.target.value === 'painted')}>
                <option value="painted">고른 곳만</option>
                <option value="reason">그림 전체</option>
              </select>
            </label>
          ) : null}
          {stage ? <p className="strong scope-line">
            {selectedLayer ? `고른 곳 ${cells.length}칸 · 지금 컷 · ${selectedLayer.name} 레이어 · ${tool}` : `범위: ${scopeText(stage, task, null, tool)}`}
          </p> : null}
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

/**
 * 「AI에게 다시 요청」 in a motion editor. A motion stage has no stage view (useTouchStage stays empty), so this reads the
 * motion and sends its own redo: the ticked cuts (all cuts when none is ticked). A rig motion rebuilds those cuts from
 * the plan's poses and takes no reason; a drawn motion redraws them by the reason.
 */
export function MotionEditorRun({ target, docHash, checked, onStarted }: {
  target: EditorTarget & { stageId: string }
  docHash: string
  checked: string[]
  onStarted: (message: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [motion, setMotion] = useState<MotionView | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const pick = useRunChoice()
  const run = useAssetRuns(target.root, target.assetId).find((item) => item.target.stageId === target.stageId)
  useEffect(() => {
    if (!open) return
    let live = true
    void window.aixelMotions.open(target).then((value) => live && setMotion(value), (reason: unknown) => {
      if (live) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => { live = false }
  }, [open, target, docHash])
  const rig = motion?.plan.kind === 'rig'
  const frames = motion ? (checked.length ? motion.frames.filter(({ id }) => checked.includes(id)) : motion.frames) : []
  const numbers = motion ? frames.map(({ id }) => motion.frames.findIndex((frame) => frame.id === id) + 1) : []
  const why = !motion ? (error ?? '동작을 읽는 중입니다…')
    : run?.state === 'queued' || run?.state === 'running' ? '지금 실행이 끝날 때까지 기다려 주세요.'
      : run?.state === 'done' && run.decision === 'waiting' ? '동작 화면에서 실행 결과를 받아들이거나 버려 주세요.'
        : !motion.draftHash || motion.sourceVersion !== motion.selectedSourceVersion ? '동작 화면에서 컷을 먼저 만들어 주세요.'
          : motion.draftHash !== docHash ? '편집기의 작업본이 바뀌었습니다. 저장이 끝난 뒤 다시 열어 주세요.'
            : !rig && !reason.trim() ? '고칠 곳과 이유를 적어 주세요.' : pick.why

  const send = async (): Promise<void> => {
    if (!motion || why || sending.current) return
    sending.current = true
    setBusy(true)
    setError(null)
    try {
      saveTool(pick.choice.tool)
      const started = await window.aixelRuns.startRun({
        target, worker: { type: 'cli', choice: pick.choice }, seenDraftHash: docHash,
        task: { kind: 'redo', redo: { kind: 'cuts', frameIds: frames.map(({ id }) => id), reason: rig ? '' : reason.trim() } }
      })
      if (!started.ok) return setError(started.error)
      setReason('')
      setOpen(false)
      onStarted(started.message ?? `컷 ${numbers.join(', ')} 다시 요청을 보냈습니다. 결과는 동작 화면에서 받아들입니다.`)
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
          {rig ? (
            <p className="hint">{RIG_CUTS_TEXT}</p>
          ) : (
            <>
              <label className="field-label" htmlFor="ed-run-reason">고칠 곳과 이유</label>
              <textarea id="ed-run-reason" className="input textarea" value={reason} onChange={(e) => setReason(e.target.value)} />
            </>
          )}
          <RunChoiceFields pick={pick} />
          {motion ? <p className="strong">범위: {checked.length ? '고른 ' : '모든 '}컷 {numbers.join(', ')}</p> : null}
          <div className="settings-foot">
            <span className="hint" role="status">{(motion ? error : null) ?? why ?? (busy ? '보내는 중입니다…' : '')}</span>
            <button type="button" className="btn btn-sm" disabled={!!why || busy} onClick={() => void send()}>다시 요청</button>
          </div>
        </div>
      ) : null}
    </>
  )
}
