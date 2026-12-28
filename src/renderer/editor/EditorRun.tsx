import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { areaCells, type Area } from '../../core/methods/pixel/tools'
import type { EditorLayer, EditorTarget, EditorView } from '../../shared/editor'
import { DRAWN_CUTS_TEXT, handEditedWords, RIG_CUTS_TEXT, type MotionView } from '../../shared/motions'
import type { DrawAsk } from './drawnCuts'
import { DIRECTIONS_STAGE } from '../../shared/rig'
import type { RunTask, RunView, RunWorker } from '../../shared/runs'
import type { CellPoint, RedoRequest, StageView } from '../../shared/stages'
import { RegionReferenceToggle } from '../common/RegionReferenceToggle'
import { RunButton, RunChoiceFields, saveTool, useRunChoice } from '../common/RunChoice'
import { useAssetRuns } from '../common/TopBar'
import { clearMotionRedoDraft, getMotionRedoRules, keepMyRedoDraft, loadMotionRedoDrafts, motionRedoConflict, motionRedoDraftKey, motionRedoDraftsState, motionRedoReason, motionRedoSaveProblem, onMotionRedoDrafts, readMotionRedoDraft, saveMotionRedoDraft, showOtherRedoDraft } from '../stage/motionRedoReason'
import { usePopClose } from '../stage/usePopClose'
import { redoBlock, scopeText, workerLabel } from '../stage/words'

function cellsInSelection(selection: Area | null, width: number, height: number): CellPoint[] {
  return selection ? areaCells({ width, height }, selection).map((i) => ({ x: i % width, y: Math.floor(i / width) })) : []
}

export function EditorRun({ character, omitDirectionPack, target, stage, run, savedHash, canvas, layer, selection, onStarted }: {
  character: boolean
  omitDirectionPack?: boolean
  target: EditorTarget
  stage: StageView | null
  run: RunView | null
  /** The draft's hash once the edits on their way are saved. */
  savedHash: () => Promise<string>
  canvas: Pick<EditorView, 'width' | 'height' | 'frameId'>
  layer: EditorLayer | null
  selection: Area | null
  onStarted: (message: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [pickedOnly, setPickedOnly] = useState(true)
  const [omitReference, setOmitReference] = useState(false)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const pick = useRunChoice('none', null, character ? target : undefined)
  const worker: RunWorker = { type: 'cli', choice: pick.choice }
  const { width, height, frameId } = canvas
  const canPick = stage && !stage.def.candidates && stage.kindPanel?.firstCut !== frameId &&
    stage.def.id !== '05-item' && stage.def.id !== '06-poses' &&
    layer?.visible && (layer.kind === 'pixel' || layer.kind === 'fx')
  const cells = useMemo(() => open && canPick ? cellsInSelection(selection, width, height) : [], [open, canPick, selection, width, height])
  const selectedLayer = pickedOnly && cells.length ? layer : null
  const reference = selectedLayer && worker.choice.tool !== 'agy' ? stage?.draft?.regionReference : undefined
  const task: RunTask = {
    kind: 'redo',
    redo: selectedLayer ? { kind: 'painted', reason: reason.trim(), cells, ...(reference && omitReference ? { omitReference } : {}) } : { kind: 'reason', reason: reason.trim() },
    ...(stage?.def.id === '05-tileset' ? { tileCut: frameId } : {}),
    ...(stage?.def.id === DIRECTIONS_STAGE && !selectedLayer && omitDirectionPack ? { omitDirectionPack: true } : {})
  }
  const tool = workerLabel(worker)
  const why = stage
    ? redoBlock(stage, { kind: task.redo.kind, reason, painted: cells, count: 1, inputVersion: null, cuts: [] }, run) ?? (selectedLayer && pick.choice.tool === 'agy' ? '고른 곳만 고치려면 칸을 편집할 수 있는 AI를 골라 주세요.' : pick.why)
    : '단계 읽는 중…'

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
        seenDraftHash: await savedHash(),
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
    <RunForm pick={character ? pick : undefined} open={open} setOpen={setOpen} onOpen={() => { setPickedOnly(true); setOmitReference(false) }}>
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
        {selectedLayer ? `고른 곳 ${cells.length}픽셀 · 지금 컷 · ${selectedLayer.name} 레이어 · ${tool}` : `범위: ${scopeText(stage, task, null, tool)}`}
      </p> : null}
      {!character && <RunChoiceFields pick={pick} />}
      {reference ? <RegionReferenceToggle character={character} kind={reference} omitted={omitReference} setOmitted={setOmitReference} /> : null}
      <div className="run-actions">
        {character ? <RunButton pick={pick} disabled={!!why || busy} onClick={() => void send()} label="다시 요청" /> :
          <button type="button" className="btn btn-sm" disabled={!!why || busy} onClick={() => void send()}>다시 요청</button>}
      </div>
      <p className={error || why ? 'hint hint-warn why-slot' : 'hint why-slot'} role="status">{error ?? why ?? (busy ? '보내는 중…' : '')}</p>
    </RunForm>
  )
}

export function MotionEditorRun({ target, docHash, savedHash, canvas, layer, selection, checked, fitWarnings, readWhy, ask, onStarted, back }: {
  target: EditorTarget & { stageId: string }
  docHash: string
  /** The draft's hash once the edits on their way are saved. */
  savedHash: () => Promise<string>
  canvas: Pick<EditorView, 'width' | 'height' | 'frameId'>
  layer: EditorLayer | null
  selection: Area | null
  checked: readonly string[]
  fitWarnings?: readonly string[]
  /** review-runrace 4: the motion screen's reason to wait (its candidate warnings not read yet), or null. */
  readWhy?: string | null
  /** W71 4-3: the pose section's 「다시 그리기」 opens this box with its cuts; a new `seq` opens it again. */
  ask?: (DrawAsk & { seq: number }) | null
  onStarted: (message: string) => void
  /** The way back to the motion screen, offered when the motion screen has to act first. */
  back?: { label: string; go: () => void }
}): React.JSX.Element {
  const { root, assetId, stageId } = target
  const { width, height, frameId } = canvas
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<'cuts' | 'all' | 'painted'>('cuts')
  const [motion, setMotion] = useState<MotionView | null>(null)
  const [, refreshReason] = useState(0)
  // issues-final 35: the words written before the app started again (read again when the box opens after a failure).
  useEffect(() => onMotionRedoDrafts(() => refreshReason((n) => n + 1)), [])
  useEffect(() => { void loadMotionRedoDrafts(root, assetId, stageId) }, [root, assetId, stageId, open])
  const draftsState = motionRedoDraftsState(root, assetId, stageId)
  const saveProblem = motionRedoSaveProblem()
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** W71: the cuts a 「다시 그리기」 button put in; null when the box was opened by its own button. */
  const [asked, setAsked] = useState<DrawAsk | null>(null)
  /** W71 4-4 3: 「손질한 컷도 다시 그리기」, off each time the box opens. */
  const [overwrite, setOverwrite] = useState(false)
  const sending = useRef(false)
  const pick = useRunChoice('none', null, target)
  const run = useAssetRuns(root, assetId).find((item) => item.target.stageId === stageId)
  const askSeq = ask?.seq
  useEffect(() => {
    if (!ask) return
    setAsked({ cuts: ask.cuts, skippedHand: ask.skippedHand })
    setOverwrite(false)
    setScope('cuts')
    setOpen(true)
    // Only a new press opens the box again, not a new view of the same one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askSeq])
  useEffect(() => {
    if (!open) return
    let live = true
    void window.aixelMotions.open({ root, assetId, stageId }).then((value) => live && setMotion(value), (reason: unknown) => {
      if (live) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => { live = false }
  }, [open, root, assetId, stageId, docHash])
  const canPick = layer?.visible && (layer.kind === 'pixel' || layer.kind === 'fx')
  const cells = useMemo(() => open && canPick ? cellsInSelection(selection, width, height) : [], [open, canPick, selection, width, height])
  const selectedLayer = scope === 'painted' && cells.length ? layer : null
  const rig = motion?.plan.kind === 'rig'
  const drawn = motion?.picture === 'drawn'
  const number = (id: string): number => motion ? motion.frames.findIndex((frame) => frame.id === id) + 1 : 0
  const pickedCuts = drawn && asked ? asked.cuts : checked.length ? checked : [frameId]
  const cutsLabel = drawn && asked ? '다시 그릴 컷' : checked.length ? '고른 컷' : '현재 컷'
  const scopeNumbers = pickedCuts.map(number).filter(Boolean).join(', ')
  const chosen = motion?.frames.filter(({ id }) => scope === 'all' || pickedCuts.includes(id)) ?? []
  // W71 4-4 3: a hand-edited cut goes only when 「손질한 컷도 다시 그리기」 is on.
  const hand = drawn ? chosen.filter(({ drawn: cut }) => cut?.handEdited && cut.state !== 'missing') : []
  const frames = overwrite ? chosen : chosen.filter((frame) => !hand.includes(frame))
  const frameIds = frames.map(({ id }) => id)
  const reasonCuts = selectedLayer ? [frameId] : frameIds
  const region = selectedLayer ? { layerId: selectedLayer.id, first: cells[0], last: cells[cells.length - 1] } : undefined
  const reasonKey = motionRedoDraftKey(root, assetId, stageId, reasonCuts, region)
  // review-runrace2 5: another window changed these words first; the person's stay until they pick.
  const otherWords = motionRedoConflict(reasonKey)
  const fresh = motion?.stageId === stageId && motion.draftHash === docHash ? motion : null
  const redoRules = open && fresh ? getMotionRedoRules() : null
  const reason = open && fresh
    ? readMotionRedoDraft(reasonKey, fresh.frames) ?? (redoRules && 'rules' in redoRules ? motionRedoReason(fresh, reasonCuts, redoRules.rules, fitWarnings) : '') : ''
  const redoProblem = redoRules && 'error' in redoRules ? redoRules.error : null
  const setReason = (text: string): void => {
    if (!fresh) return
    saveMotionRedoDraft(reasonKey, text, fresh.frames, reasonCuts)
    refreshReason((n) => n + 1)
  }
  const numbers = frames.map(({ id }) => number(id))
  const cut = motion ? number(frameId) : 0
  const waiting = run?.state === 'done' && run.decision === 'waiting'
  const noCuts = !!motion && (!motion.draftHash || !motion.sourceIsSelected)
  const why = !motion ? (error ?? '동작 읽는 중…')
    : run?.state === 'queued' || run?.state === 'running' ? drawn ? '컷 그리는 중' : '실행 중'
      : waiting ? '동작 화면에서 결과 확인 필요'
        : noCuts ? '동작 화면에서 컷 만들기 먼저'
          : motion.draftHash !== docHash ? '편집기의 작업본이 바뀌었습니다. 저장이 끝난 뒤 다시 열어 주세요.'
            : !selectedLayer && !frames.length ? hand.length ? '손질한 컷만 · 「손질한 컷도 다시 그리기」 켜기' : '다시 그릴 컷 없음'
              : draftsState === 'loading' ? '저장한 글 읽는 중' : draftsState === 'failed' ? '저장한 글을 읽지 못함 · 다시 열기'
                : readWhy ? readWhy
                  : otherWords ? '다른 창에서 바꾼 글 고르기 먼저'
                    : (selectedLayer || !rig) && !reason.trim() ? '고칠 곳과 이유 먼저' : pick.why

  const send = async (): Promise<void> => {
    if (!motion || why || sending.current) return
    sending.current = true
    setBusy(true)
    setError(null)
    try {
      saveTool(pick.choice.tool)
      const redo: RedoRequest = selectedLayer
        ? { kind: 'painted', reason: reason.trim(), cells }
        : { kind: 'cuts', frameIds, reason: rig && !drawn ? '' : reason.trim(), ...(overwrite && hand.length > 0 && { overwriteHand: true }) }
      const started = await window.aixelRuns.startRun({
        target, worker: { type: 'cli', choice: pick.choice }, seenDraftHash: await savedHash(),
        task: { kind: 'redo', redo },
        ...(selectedLayer ? { editorSelection: { frameId, layerId: selectedLayer.id } } : {})
      })
      if (!started.ok) return setError(started.error)
      // review-runrace2 9: the request went; words that could not be removed are said so (and tried again).
      try {
        await clearMotionRedoDraft(reasonKey)
      } catch (err) {
        return setError(`다시 요청은 보냈지만 저장한 글을 지우지 못했습니다(다시 시도 중): ${err instanceof Error ? err.message : String(err)}`)
      }
      setOpen(false)
      const scope = selectedLayer ? `컷 ${cut}의 고른 곳` : `컷 ${numbers.join(', ')}`
      onStarted(started.message ?? (drawn && !selectedLayer
        ? `${scope} 다시 그리기 보냄 · 결과는 동작 화면에서 지금 그림과 견줘 받기`
        : `${scope} 다시 요청 보냄 · 결과는 동작 화면에서 받기`))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  return (
    <RunForm pick={pick} open={open} setOpen={setOpen} onOpen={() => { setScope('cuts'); setAsked(null); setOverwrite(false) }}>
      {drawn && !selectedLayer ? (
        <>
          <p className="hint">{asked ? DRAWN_CUTS_TEXT : 'AI가 자세 그림을 보고 컷을 다시 그립니다. 결과는 동작 화면에서 지금 그림과 견줘 보고 받습니다.'}</p>
          <label className="field-label" htmlFor="ed-run-reason">고칠 까닭 (AI에게 함께 보냄)</label>
          <textarea id="ed-run-reason" className="input textarea" disabled={!fresh} value={reason} onChange={(e) => setReason(e.target.value)} />
          {hand.length ? (
            <>
              <p className="hint hint-warn">{handEditedWords(hand.map(({ id }) => number(id)))}</p>
              <label className="field-label">
                <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} /> 손질한 컷도 다시 그리기
              </label>
            </>
          ) : null}
          {asked?.skippedHand.length ? <p className="hint">손질한 컷 {asked.skippedHand.map((n) => `${n}번`).join(', ')} 뺌 · 넣으려면 컷을 골라 「고른 컷만 다시 요청」</p> : null}
        </>
      ) : rig && !selectedLayer ? (
        <p className="hint">{RIG_CUTS_TEXT}</p>
      ) : (
        <>
          <label className="field-label" htmlFor="ed-run-reason">고칠 곳과 이유</label>
          <textarea id="ed-run-reason" className="input textarea" disabled={!fresh} value={reason} onChange={(e) => setReason(e.target.value)} />
        </>
      )}
      <label className="field-label ed-run-scope">
        범위
        <select aria-label="범위" className="input input-sm" value={selectedLayer ? 'painted' : scope === 'all' ? 'all' : 'cuts'} onChange={(e) => {
          const value = e.currentTarget.value
          if (value === 'cuts' || value === 'all' || value === 'painted') setScope(value)
        }}>
          <option value="cuts">{cutsLabel}{scopeNumbers && ` ${scopeNumbers}`}</option>
          <option value="all">모든 컷</option>
          {cells.length ? <option value="painted">고른 곳만</option> : null}
        </select>
      </label>
      {motion ? <p className="strong">범위: {selectedLayer
        ? `고른 곳 ${cells.length}픽셀 · 컷 ${cut} · ${selectedLayer.name} 레이어`
        : `${scope === 'all' ? '모든 컷' : cutsLabel} ${numbers.length ? numbers.join(', ') : '없음'}`}</p> : null}
      <div className="settings-foot">
        <span className="hint" role="status">{(motion ? error : null) ?? redoProblem ?? why ?? (busy ? '보내는 중…' : '')}</span>
        {otherWords ? <span className="hint hint-warn" role="alert">
          {otherWords.text === null ? '다른 창에서 이 글을 보냈습니다' : '다른 창에서 이 글을 바꿨습니다'}{' '}
          <button type="button" className="btn btn-sm" onClick={() => showOtherRedoDraft(reasonKey)}>{otherWords.text === null ? '내 글 지우기' : '그 글 보기'}</button>{' '}
          <button type="button" className="btn btn-sm" onClick={() => { keepMyRedoDraft(reasonKey).catch(() => undefined) }}>내 글로 저장</button>
        </span> : null}
        {saveProblem ? <span className="hint hint-warn" role="alert">고칠 까닭을 저장하지 못해 다시 저장하는 중 · {saveProblem}</span> : null}
        {back && (waiting || noCuts) ? <button type="button" className="btn btn-sm" onClick={back.go}>{back.label}</button> : null}
        <RunButton pick={pick} disabled={!!why || busy} onClick={() => void send()} label="다시 요청" />
      </div>
    </RunForm>
  )
}

function RunForm({ open, setOpen, onOpen, children, pick }: {
  pick?: ReturnType<typeof useRunChoice>
  open: boolean
  setOpen: (open: boolean) => void
  onOpen: () => void
  children: ReactNode
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  usePopClose(open, box, () => setOpen(false), true)
  const toggle = (): void => {
    if (!open) onOpen()
    setOpen(!open)
  }
  return (
    <div ref={box}>
      {pick ? <RunButton pick={pick} label="다시 요청" expanded={open} onClick={toggle} />
        : <button type="button" className="btn btn-sm" aria-expanded={open} onClick={toggle}>AI에게 다시 요청</button>}
      {open ? <div className="settings ed-run-form" role="dialog" aria-label="AI에게 다시 요청">{children}</div> : null}
    </div>
  )
}
