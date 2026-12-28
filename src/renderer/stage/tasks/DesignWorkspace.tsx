import { ItemComparison, ItemSizeSelect } from './ItemComparison'
import type { RunTask } from '../../../shared/runs'
import { SelectionInspector } from '../../common/SelectionInspector'
import { CharacterStageContext } from '../../workspace/assets/CharacterStage'
import { useContext } from 'react'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { hasDesignPixelDraft, improveStatus } from '../../../shared/characterSteps'
import { IMAGE_MODERATION_REASON, savedImageModerationBlocked } from '../../../shared/errors'
import { RUN_TOOL_LABELS, runEffort, type RunView } from '../../../shared/runs'
import { PIXELIZATION_AIS, pixelizationChoice } from '../../../shared/styles'
import type { CellPoint, DesignCandidate, PixelizationFit, StageView } from '../../../shared/stages'
import { characterTaskGroups, takeDesignStep, type CharacterTab, type CharacterTabState } from '../../workspace/characterTabs'
import { useCanvasStillPreview } from '../../workspace/CanvasPreview'
import type { CanvasBarProps } from '../../workspace/CanvasBar'
import { pictureShortcutBlocked, WorkspaceFrame } from '../../workspace/WorkspaceFrame'
import { RUN_END_WORDS } from '../../workspace/runEndWords'
import type { WorkspaceCommand, WorkspaceTask } from '../../workspace/contract'
import { canvasWords, designBatch, designCountText, designNotice, isEnded, ro, runFailureDetail, soleDesignCandidate, withGenerationNotice, workerLabel } from '../words'
import { ErrorDetail, SideBySideToggle, styleWord } from './DesignRedraw'
import type { useDesignImprove } from './DesignImprove'
import { improveStateWord, pixelizeStateWord, type StepPicture } from './DesignPixelize'
import { useImprovementFit } from './designComparison'
import { PixelSizeDialog } from '../../common/PixelSize'
import { DesignRenderPicker } from './DesignRenderPicker'
import { DesignEraser, type EraserHandle, type EraserState } from './DesignEraser'
import './designWorkspace.css'
import { IconButton } from '../../common/IconButton'

type Step = '시안 고르기' | '남길 특징' | '이미지 개선' | '픽셀화'
type Compare = '끔' | '나란히' | '번갈아 보기' | '밀어 보기' | '겹쳐 보기'
const STEPS: Step[] = ['시안 고르기', '남길 특징', '이미지 개선', '픽셀화']
const STEP_TABS: Record<Step, CharacterTab> = { '시안 고르기': 'design', '남길 특징': 'features', '이미지 개선': 'improve', 픽셀화: 'pixelize' }
/** The character's other tasks (TASK id) as tabs. */
const TASK_TABS: Record<string, CharacterTab> = { pixel: 'touch', pose: 'pose' }
const idle = () => undefined
const undo = { id: 'undo', label: '되돌리기', disabledWhy: '되돌릴 손질 없음', run: idle }
const redo = { id: 'redo', label: '다시 하기', disabledWhy: '다시 할 손질 없음', run: idle }

export interface DesignWorkspaceProps {
  root: string
  assetId: string
  assetName: string
  stage: StageView
  runs: RunView[]
  flow: ReturnType<typeof useDesignImprove>
  busy: boolean
  onLibrary: () => void
  onClassic: () => void
  onPick: (id: string, automatic?: boolean) => void
  request: {
    first: boolean
    both: boolean
    count: number
    setCount: (count: number) => void
    text: string
    setText: (text: string) => void
    restart: boolean
    setRestart: (restart: boolean) => void
    worker: React.ReactNode
    scope?: string
    send: () => void
    why: string | null
  }
  sendPainted?: (task: RunTask) => Promise<boolean>
  confirm: WorkspaceCommand
  /** The 시안 goes on as it is; given only when it is already at the game's size. */
  asIs?: WorkspaceCommand
  handoff?: () => void
  settings?: React.ReactNode
  taskLinks?: WorkspaceTask[]
  dialogs?: React.ReactNode
  note?: string | null
  versions?: CanvasBarProps['versions']
  basePicture?: string | null
}

function picture(candidate: DesignCandidate): StepPicture {
  return { name: `시안 ${candidate.number}`, src: candidate.preview }
}

function provenance(candidate: DesignCandidate | undefined): string {
  if (!candidate) return ''
  if (candidate.tool === 'asset') return candidate.note ?? candidate.assetInputs?.map((input) => `${input.source.name} ${input.version}판`).join(' · ') ?? ''
  return `시안 ${candidate.number}`
}

function designIssue(run: RunView, showTool: boolean) {
  const { failure } = run
  const filtered = failure?.imageModeration || failure?.code === 'image-moderation' ||
    (failure?.code === 'result-missing' && savedImageModerationBlocked(failure.detail ?? ''))
  const reason = filtered ? IMAGE_MODERATION_REASON : failure?.reason ?? run.cancelReason
  const detail = !filtered && failure?.detail !== reason ? runFailureDetail(run) : null
  const label = workerLabel(run.worker)
  const named = (text?: string | null) => showTool && text && !text.startsWith(label) ? `${label} · ${text}` : text
  return { filtered: !!filtered, reason: named(reason), detail: named(detail) }
}

export function DesignWorkspace(p: DesignWorkspaceProps): React.JSX.Element {
  const { stage, request, flow } = p
  const model = flow.workspace
  const { improve, pixel } = model
  const candidates = stage.design?.candidates ?? []
  const picked = candidates.find((c) => c.id === stage.design?.pickedId)
  const key = `aixel.designWorkspace:${p.root}:${p.assetId}`
  const navigation = useContext(CharacterStageContext)
  const mapped = !!navigation?.map
  const handed = (pixel.handed && !pixel.staleWhy) ||
    !!(mapped && !pixel.handed && navigation?.asset && hasDesignPixelDraft(navigation.asset.view.stages))
  const [showDesign, setShowDesign] = useState(() => sessionStorage.getItem(key) !== 'flow')
  const [makingRequest, setMakingRequest] = useState(false)
  const [recording, setRecording] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [renderPicker, setRenderPicker] = useState(false)
  const [renderNote, setRenderNote] = useState<string | null>(null)
  const [comparison, setComparison] = useState<Compare>(navigation?.map ? '끔' : '나란히')
  const [pixelComparison, setPixelComparison] = useState<Compare>('밀어 보기')
  const [otherId, setOtherId] = useState<string | null>(null)
  const [slider, setSlider] = useState(50)
  const [flipped, setFlipped] = useState(false)
  const [prior, setPrior] = useState<number | 'pixel' | null>(null)
  const [showDraft, setShowDraft] = useState(false)
  const [sizeOpen, setSizeOpen] = useState(false)
  // W90 토리 ①: 지우개 on the picked 시안, saved as a new 시안 beside it.
  const [painting, setPainting] = useState(false)
  const [paintReason, setPaintReason] = useState('')
  const [erasing, setErasing] = useState<string | null>(null)
  const [eraser, setEraser] = useState<EraserState>({ changed: false, canUndo: false })
  const [erasingSave, setErasingSave] = useState(false)
  const eraserRef = useRef<EraserHandle>(null)
  const step: Step = !picked || (showDesign && !flow.edit) ? '시안 고르기' : model.view
  const confirmRef = useRef<HTMLButtonElement>(null)
  const [confirmWidth, setConfirmWidth] = useState(0)
  useLayoutEffect(() => {
    const button = confirmRef.current
    const tools = button?.parentElement
    if (!button || !tools) return
    const fit = () => setConfirmWidth(button.getBoundingClientRect().width + parseFloat(getComputedStyle(tools).columnGap))
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(button)
    return () => observer.disconnect()
  }, [step, prior])
  const onEraserState = useCallback((state: EraserState) => setEraser(state), [])
  const resultMenu = useId()
  const erasingNow = step === '시안 고르기' && prior === null && !!picked && erasing === picked.id
  const [pendingStep, setPendingStep] = useState<Step | null>(null)
  const navigated = useRef(false)
  const setView = model.setView
  const open = useCallback((next: Step): void => {
    if (next !== step && erasingNow && (erasingSave || (eraser.changed && !window.confirm('붓으로 고친 곳이 남아 있습니다. 버리고 다른 단계를 열까요?')))) return
    navigated.current = true
    setPrior(null)
    setMakingRequest(false)
    setErasing(null)
    setShowDraft(false)
    setShowDesign(next === '시안 고르기')
    sessionStorage.setItem(key, next === '시안 고르기' ? 'design' : 'flow')
    if (next !== '시안 고르기') setView(next)
  }, [key, setView, step, erasingNow, erasingSave, eraser.changed])
  useEffect(() => {
    const asked = takeDesignStep(p.root, p.assetId)
    if (asked) setPendingStep(STEPS.find((label) => STEP_TABS[label] === asked) ?? null)
  }, [p.root, p.assetId])
  useEffect(() => {
    if (!pendingStep || (pendingStep !== '시안 고르기' && !picked)) return
    open(pendingStep)
    setPendingStep(null)
  }, [open, pendingStep, picked])
  const designRuns = p.runs.filter((r) => r.target.stageId === stage.def.id && (r.task.kind === 'stage' || r.task.kind === 'redo'))
  const active = designRuns.filter((r) => !isEnded(r))
  const latest = designRuns.reduce<RunView | null>((before, run) => !before || run.number > before.number ? run : before, null)
  // Run history arrives asynchronously. Restore once per run, never on a progress update.
  useEffect(() => {
    const task = latest?.task
    if (task?.kind !== 'stage' && task?.kind !== 'redo') return
    const count = task.design?.count
    if (count && count >= 1 && count <= 9 && Number.isInteger(count)) request.setCount(count)
  }, [latest?.runId])
  const running = active.length > 0
  const [waitingId, setWaitingId] = useState<string | null>(null)
  const waiting = candidates.find(c => c.id === waitingId)
  const choose = (id: string): void => {
    if (running) return setWaitingId(id === waitingId ? null : id)
    if (id === picked?.id && !stage.design?.autoPicked) return
    setOtherId(picked?.id ?? null)
    p.onPick(id)
  }
  const editing = p.busy || flow.redrawing || flow.pixelizing || !!flow.edit
  const locked = editing || running
  useEffect(() => {
    if (!waitingId || locked || stage.activeRunId) return
    setWaitingId(null)
    if (waiting) choose(waiting.id)
  }, [waitingId, locked, stage.activeRunId, waiting])
  const sole = soleDesignCandidate(stage, locked || !!waiting)
  const stopOthers = running ? <>
    {waiting && <span role="status">시안 {waiting.number} 선택 대기 · 다른 요청이 끝나면 고릅니다.</span>}
    <button type="button" className="ws-btn" disabled={active.every(r => r.stopping)}
      onClick={() => active.forEach(r => { if (!r.stopping) void window.aixelRuns.cancelRun(r.runId) })}>
      {waiting ? '나머지 멈추고 고르기' : '그만두기'}
    </button>
  </> : null
  const autoPicked = useRef<string | null>(null)
  useEffect(() => {
    if (running || stage.activeRunId) autoPicked.current = null
    if (!sole || autoPicked.current === sole) return
    autoPicked.current = sole
    p.onPick(sole, true)
  }, [sole, running, stage.activeRunId, p.onPick])
  const resultWoke = improve.state.kind === 'ready' ? flow.record?.last?.runId : pixel.state.kind === 'ready' ? pixel.shown?.runId : null
  useEffect(() => {
    if (!resultWoke || navigated.current) return
    setShowDesign(false)
    sessionStorage.setItem(key, 'flow')
  }, [key, resultWoke])
  // W90 토리 ⑤: 밀어 보기 and 겹쳐 보기 line the source up on the result's cells; a result kept without that is shown 나란히.
  const shownFit = step === '픽셀화' && !pixel.staleWhy ? pixel.shown?.fit ?? null : null
  const improveFit = useImprovementFit(mapped && step === '이미지 개선' ? improve.before : null, mapped && step === '이미지 개선' ? improve.after : null)
  const unaligned = step === '픽셀화' ? !!pixel.shown && !pixel.staleWhy && !shownFit
    : mapped && step === '이미지 개선' && !!improve.after && !improveFit
  const preferredCompare = step === '픽셀화' ? pixelComparison : comparison
  const compare = unaligned && overlays(preferredCompare) ? '나란히' : preferredCompare
  const compareSelect = (disabled = false): React.ReactNode => (
    <select className="ws-btn" aria-label="비교 방식" value={compare} disabled={disabled}
      onChange={(event) => {
        const mode = event.currentTarget.value
        if (mode === '끔' || mode === '나란히' || mode === '번갈아 보기' || mode === '밀어 보기' || mode === '겹쳐 보기') {
          if (step === '픽셀화') setPixelComparison(mode)
          else setComparison(mode)
        }
      }}>
      {navigation?.map && <option>끔</option>}<option>나란히</option><option>번갈아 보기</option><option disabled={unaligned}>밀어 보기</option><option disabled={unaligned}>겹쳐 보기</option>
    </select>
  )
  const compareOptions = <>
    {compare === '번갈아 보기' ? <button className="ws-btn" type="button" onClick={() => setFlipped(!flipped)}>그림 바꾸기</button> : null}
    {compare === '겹쳐 보기' ? (
      <input type="range" className="dw-opacity" aria-label="투명도" value={slider}
        onChange={(event) => setSlider(event.currentTarget.valueAsNumber)} />
    ) : null}
  </>
  const compareControls = (available: boolean): React.ReactNode => available ? <>{compareSelect()}{compareOptions}</> : null
  const pair = (before: StepPicture, after?: StepPicture | null, fit?: PixelizationFit | null): React.ReactNode => (
    <DesignPictures before={compare === '끔' && after?.src ? after : before} after={compare === '끔' ? null : after} mode={compare} value={slider} onSlide={setSlider} flipped={flipped} fit={fit} />
  )
  const secondary = candidates.find((c) => c.id === otherId && c.id !== picked?.id) ?? candidates.find((c) => c.id !== picked?.id)
  const version = typeof prior === 'number' ? stage.versions.find((v) => v.version === prior) : null
  const shownCandidateId = version ? stage.design?.confirmed.find((item) => item.version === version.version)?.candidateId : picked?.id
  const shownCandidate = candidates.find(({ id }) => id === shownCandidateId)
  const stale = pixel.staleWhy ? pixel.shown : null
  const previous = stale && (!pixel.previous || stale.at > pixel.previous.at) ? stale : pixel.previous
  const oldPixel = prior === 'pixel' ? previous : version ? flow.redraw.view?.confirmed[String(version.version)] : null
  const action = (label: string, run: () => void, disabledWhy?: string | null): WorkspaceCommand => ({ id: label, label, run, disabledWhy })
  const showRequest = (): void => {
    setPrior(null)
    if (!picked && !request.first) request.setRestart(true)
    setMakingRequest(true)
  }
  const sourceWord = pixel.source === 'improved' ? '개선한 시안' : picked?.tool === 'asset' ? provenance(picked) : `시안 ${picked?.number ?? ''}`
  const confirmContextWhy = !picked ? '시안을 골라 주세요'
    : prior !== null ? '작업본으로 돌아가 주세요' : erasingNow ? '지우개 작업을 마쳐 주세요' : locked ? '작업 중' : null
  let next: WorkspaceCommand
  let bar: React.ReactNode
  let canvas: React.ReactNode
  let pixelControls: React.ReactNode = null
  let canvasControls: React.ReactNode
  let extra: NonNullable<NonNullable<typeof navigation>['todo']>['secondary']
  let state = model.status ?? ''
  let detail: string | null | undefined = model.error ?? model.referenceNotice
  let generationNotice: string | undefined
  if (prior !== null && (oldPixel || version)) {
    const title = version ? `디자인 ${version.version}판` : '이전 픽셀화 결과'
    next = action('작업본으로', () => setPrior(null))
    bar = <span>{title}</span>
    state = title
    canvas = pair({ name: title, src: oldPixel ? ('result' in oldPixel ? oldPixel.result : oldPixel.src) : version?.preview ?? null, pixel: !!oldPixel })
  } else if (erasingNow && picked) {
    const save = (): void => {
      const erased = eraserRef.current?.erased()
      if (!erased) return
      if (painting) {
        const cells: CellPoint[] = []
        for (let i = 0; i < erased.length; i++) {
          if (erased[i]) cells.push({ x: i % picked.width, y: Math.floor(i / picked.width) })
        }
        const reason = paintReason.trim()
        if (!reason || !cells.length || !p.sendPainted) return
        setErasingSave(true)
        void p.sendPainted({ kind: 'redo', redo: { kind: 'painted', reason, cells }, design: { count: 1, fromCandidate: picked.id } })
          .then((started) => { if (started) setErasing(null) })
          .finally(() => setErasingSave(false))
        return
      }
      setErasingSave(true)
      void window.aixelStages.addErasedCandidate({ root: p.root, assetId: p.assetId, stageId: stage.def.id }, picked.id, picked.blob, erased).then((result) => {
        if (!result.ok) return setRenderNote(result.error)
        setErasing(null)
        setRenderNote(result.message)
      }).finally(() => setErasingSave(false))
    }
    next = { ...action(painting ? '칠한 곳만 다시 요청' : '새 시안으로 저장', save,
      erasingSave ? '보내는 중' : locked ? '작업 중' : !eraser.changed ? (painting ? '그림 위에 먼저 칠해 주세요' : '지운 곳 없음')
        : painting && !paintReason.trim() ? '고칠 내용을 적어 주세요' : null),
      pending: mapped && (locked || erasingSave) }
    state = `시안 ${picked.number} ${painting ? '고칠 곳 칠하기' : '지우는 중'}`
    bar = (
      <>
        <button type="button" className="ws-btn" disabled={erasingSave} onClick={() => setErasing(null)}>그만두기</button>
      </>
    )
    canvas = picked.preview ? <DesignEraser key={`${picked.id}-${painting}`} paint={painting} ref={eraserRef} src={picked.preview} name={picture(picked).name} onState={onEraserState} /> : null
  } else if (step === '시안 고르기') {
    const readOnly = !request.first && request.restart && !!stage.designRequest?.trim()
    const field = {
      value: readOnly ? stage.designRequest ?? '' : request.text,
      readOnly,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => request.setText(event.currentTarget.value)
    }
    const why = request.why ?? ((request.first || request.restart) && !field.value.trim() && !stage.hasDesignReferences ? '요청 글을 적거나 참고할 그림을 골라 주세요.' : null)
    const requestLabel = request.first ? '시안 요청' : '시안 다시 요청'
    const batch = designBatch(stage, designRuns)
    const results = batch.length ? batch : latest ? [latest] : []
    const failed = !candidates.length && latest?.state === 'failed'
    const canceled = !candidates.length && latest?.state === 'canceled'
    next = running ? action('요청 중', idle, '시안 요청 중')
      : makingRequest ? action('시안 요청 보내기', () => { request.send(); setMakingRequest(false) }, why ?? (p.busy ? '작업 중' : null))
        : failed || canceled ? action('다시 요청', showRequest, p.busy ? '작업 중' : null)
        : candidates.length ? action('남길 특징으로', () => open('남길 특징'), picked ? null : '시안을 골라 주세요')
          : action(requestLabel, showRequest, request.why && p.busy ? request.why : null)
    state = running ? active.some((run) => run.stopping) ? '그만두는 중' : '시안 요청 중'
      : failed ? RUN_END_WORDS.failed : canceled ? RUN_END_WORDS.canceled
        : picked ? `시안 ${picked.number} 고름` : candidates.length ? `시안 ${candidates.length}장` : '시안 없음'
    const issues = results.filter(run => run.state === 'failed' || run.state === 'canceled')
      .map(run => designIssue(run, true))
    const notice = designNotice(stage, designRuns)
    detail = [notice, ...issues.map(issue => issue.reason)].filter(Boolean).join(' / ') || detail
    // Only the person's changed words go out again: this opens the request, it does not send it.
    const refusal = !running && issues.some(({ filtered }) => filtered) ? <section className="dw-refusal" aria-label="거절된 요청">
      <strong>{issues.find(({ filtered }) => filtered)?.reason}</strong>
      <p>그림 AI가 이 요청을 거절했습니다. 요청 글을 바꿔 다시 요청해 주세요.</p>
      {makingRequest ? null : <button type="button" className="ws-btn" disabled={p.busy} onClick={showRequest}>요청 글 바꾸기</button>}
    </section> : null
    const failureDetail = issues.map(issue => issue.detail).filter(Boolean).join(' / ')
    bar = (
      <>
        {makingRequest ? (
          <input className="input dw-request" aria-label="요청 글" placeholder={request.first || request.restart ? '요청 글' : '고칠 점'} {...field} />
        ) : <button type="button" className="ws-btn" onClick={showRequest}>{candidates.length ? requestLabel : '요청 내용'}</button>}
        {!makingRequest && picked?.preview ? <button type="button" className="ws-btn" disabled={locked}
          onClick={() => { setRenderNote(null); setErasing(picked.id) }}>지우개</button> : null}
        {makingRequest ? (
          <>
            {!request.first ? <label><input type="checkbox" checked={request.restart} disabled={!picked}
              onChange={(event) => request.setRestart(event.currentTarget.checked)} /> 처음부터 다시</label> : null}
            <label>시안 <select className="ws-btn" aria-label="시안 수" value={request.count}
              onChange={(event) => request.setCount(Number(event.currentTarget.value))}>{Array.from({ length: 9 }, (_, i) => i + 1).map((count) => <option key={count} value={count}>{designCountText(count, request.both)}</option>)}</select></label>
            {request.worker}
          </>
        ) : !navigation?.map && compareControls(candidates.length > 1)}
        {stopOthers}
      </>
    )
    if (mapped) {
      const send = action(requestLabel, showRequest, improve.state.kind === 'running' ? '이미지 개선 중' : locked ? '작업 중' : null)
      const form = <div className="dw-request-form">
        <label>{request.first || request.restart ? '요청 글' : '고칠 점'} <textarea aria-label="요청 글" {...field} /></label>
        {!request.first && <label><input type="checkbox" checked={request.restart} disabled={!picked}
          onChange={(event) => request.setRestart(event.currentTarget.checked)} /> 처음부터 다시</label>}
        <label>시안 <select className="ws-btn" aria-label="시안 수" value={request.count}
          onChange={(event) => request.setCount(Number(event.currentTarget.value))}>
          {Array.from({ length: 9 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{designCountText(n, request.both)}</option>)}
        </select></label>
        {request.worker}
        {request.scope ? <p className="hint">{request.scope}</p> : null}
        <button className="ws-btn" type="button" disabled={!!why || locked}
          title={why ?? undefined} onClick={(event) => {
            event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover()
            request.send()
          }}>시안 요청 보내기</button>
        {why && <span className="hint">{why}</span>}
      </div>
      const requestAction = { ...send, openAiOptions: true, aiOptions: form }
      if (!running) {
        next = picked ? action(`시안 ${picked.number}${ro(picked.number)} 확정`, () => open('남길 특징'), send.disabledWhy ?? null)
          : candidates.length ? action('시안 고르기', idle, '아래에서 시안을 골라 주세요.') : requestAction
        if (candidates.length) extra = [requestAction]
      }
      bar = stopOthers
    }
    canvas = candidates.length ? (comparison === '끔' || comparison === '나란히' || candidates.length === 1
      ? <div className="dw-candidates" aria-label="디자인 시안">
          {candidates.map((candidate) => (
            <figure key={candidate.id}>
              {candidate.preview ? <img src={candidate.preview} alt={picture(candidate).name} /> : null}
              {candidate.tool === 'asset' ? <figcaption>{provenance(candidate)}</figcaption>
                : candidate.note ? <figcaption title={candidate.note}>{candidate.note.split('\n')[0]}</figcaption> : null}
              <button type="button" className="ws-btn" aria-pressed={(waitingId ?? picked?.id) === candidate.id} disabled={editing}
                onClick={() => choose(candidate.id)}>{picture(candidate).name}{picked?.id === candidate.id && <span className="dw-picked" aria-hidden="true">고름</span>}</button>
            </figure>
          ))}
        </div>
      : picked && secondary ? pair(picture(picked), picture(secondary))
        : secondary && candidates[1] ? pair(picture(secondary), picture(candidates[1])) : null)
      : <div className="dw-empty">{refusal ?? <strong>{state}</strong>}{detail ? <ErrorDetail text={detail} detail={failureDetail} /> : null}</div>
    if (candidates.length && refusal) canvas = <div className="dw-refused">{refusal}{canvas}</div>
    if (candidates.length && detail && (failureDetail || notice || issues.length)) {
      canvas = <><ErrorDetail text={detail} detail={failureDetail} />{canvas}</>
    }
  } else if (step === '남길 특징') {
    next = action('이미지 개선', () => { open('이미지 개선'); void improve.start() }, improve.why)
    bar = (
      <>
        {!navigation?.map && <button type="button" className="ws-btn" aria-pressed={model.showFeatures} onClick={() => model.setShowFeatures(!model.showFeatures)}>특징 표시</button>}
        <SideBySideToggle style={model.candidateStyle} on={model.sideBySide} setOn={model.setSideBySide} unreadable={model.styleUnreadable} />
        <button type="button" className="ws-btn" disabled={locked} onClick={() => { improve.skip(); open('픽셀화') }}>건너뛰기</button>
      </>
    )
    canvas = mapped ? <>{model.numberedPicture}<details className="dw-feature-list" open>
      <summary>특징 목록</summary>{model.numberedFeatures}
    </details></> : model.featurePicture
    state = `시안 ${picked?.number} · ${mapped && !flow.record?.features ? '특징 기록 전' : `특징 ${model.featureCount}개`}`
    if (mapped) {
      next = { ...action('이미지 개선으로', () => {
        setRecording(true)
        void model.recordFeatures().then((ok) => { if (ok) open('이미지 개선') }).finally(() => setRecording(false))
      }, locked || recording ? '특징 작업 중' : !flow.record ? '특징을 읽는 중' : null), pending: recording }
      extra = [action('건너뛰기', () => { improve.skip(); open('픽셀화') }, locked || recording ? '특징 작업 중' : null)]
      canvasControls = <SideBySideToggle style={model.candidateStyle} on={model.sideBySide}
        setOn={model.setSideBySide} unreadable={model.styleUnreadable} />
      bar = null
    }
  } else if (step === '이미지 개선') {
    const working = improve.state.kind === 'running'
    const ready = improve.state.kind === 'ready'
    next = working ? action('개선 중', idle, '이미지 개선 중')
      : ready ? action('개선한 시안 받기', () => { improve.decide(true); open('픽셀화') }, p.busy ? '작업 중' : null)
        : improve.received ? action('픽셀화로', () => open('픽셀화')) : action('이미지 개선', () => void improve.start(), improve.why)
    bar = (
      <>
        {!navigation?.map && compareControls(!!improve.before || !!improve.after)}
        {working ? <button type="button" className="ws-btn" onClick={() => void improve.stop()}>그만두기</button> : null}
        {ready ? <button type="button" className="ws-btn" disabled={p.busy} onClick={() => improve.decide(false)}>결과 버리기</button> : null}
        {!working ? <button type="button" className="ws-btn" disabled={locked || ready} onClick={() => { improve.skip(); open('픽셀화') }}>건너뛰기</button> : null}
        {improve.received && !ready && !working ? <button type="button" className="ws-btn" disabled={!!improve.why}
          onClick={() => void improve.start()}>다시 개선</button> : null}
      </>
    )
    if (mapped) {
      const label = improve.received ? '다시 개선' : '이미지 개선'
      const start = action(label, () => void improve.start(), improve.why)
      const ask = { ...start, aiOptions: <>
        <button className="ws-btn" type="button" disabled={!!improve.why} onClick={(event) => {
          event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover()
          start.run()
        }}>{label} 요청 보내기</button>
        <button className="ws-btn" type="button" onClick={(event) => {
          event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover()
          setShowSettings(true)
        }}>설정 열기</button>
      </> }
      next = working ? { ...next, pending: true }
        : ready ? action('받기 · 픽셀화로', () => {
          void improve.decide(true).then((ok) => { if (ok) open('픽셀화') })
        }, locked ? '작업 중' : null)
          : improve.received ? action('픽셀화로', () => open('픽셀화')) : ask
      const skip = action('건너뛰기', () => { improve.skip(); open('픽셀화') }, locked ? '작업 중' : null)
      extra = working ? [action('그만두기', () => void improve.stop())]
        : ready ? [action('결과 버리기', () => void improve.decide(false), locked ? '작업 중' : null)]
          : improve.received ? [skip, ask] : [skip]
      state = improve.state.kind === 'canceled' ? '그만둠' : improveStateWord(improve.state, improve.received, improve.skipped)
      bar = null
    }
    canvas = pair({ name: `시안 ${picked?.number}`, src: improve.before }, { name: '개선한 시안', src: improve.after }, improveFit)
    if (mapped && model.showFeatures && model.featureCount) canvas = <>{canvas}<div className="dw-improve-features">{model.numberedPicture}</div></>
    if (improve.state.kind === 'failed') detail = improve.state.error
    if (flow.record?.last?.state === 'improved') generationNotice = flow.record.last.generationNotice
  } else {
    const sizeControl = pixel.item ? <ItemSizeSelect item={pixel.item} change={pixel.selectItem} disabled={locked} />
      : pixel.target ? <button type="button" className="ws-btn" disabled={locked} onClick={() => setSizeOpen(true)}>{pixel.words}</button> : <span>{pixel.words}</span>
    const working = pixel.state.kind === 'draft' || pixel.state.kind === 'ai'
    const waitingResult = pixel.state.kind === 'ready'
    const ready = waitingResult && !pixel.staleWhy
    const comparable = !!pixel.shown && !pixel.staleWhy
    pixelControls = navigation?.map ? <></> : <>{compareSelect(!comparable)}{comparable ? compareOptions : null}</>
    const selected = pixel.runningEngine?.tool ?? pixel.tool
    const engines = PIXELIZATION_AIS.map((tool) => {
      const choice = pixel.runningEngine?.tool === tool ? pixel.runningEngine : pixelizationChoice(tool, pixel.defaults)
      const label = [RUN_TOOL_LABELS[tool], choice.model ?? 'CLI 기본 모델', runEffort(choice)].filter(Boolean).join(' · ')
      return { tool, label }
    })
    next = working ? { ...action('픽셀화 중', idle, '픽셀화 중'), pending: true }
      : ready ? action(pixel.takeLabel, () => pixel.decide(true), sizeOpen ? '목표 크기 고치는 중' : pixel.takeWhy)
        : handed && p.handoff ? action('손질 열기', p.handoff)
          : action('픽셀화 요청', () => void pixel.start(), sizeOpen ? '목표 크기 고치는 중' : pixel.why)
    bar = (
      <>
        {sizeControl}
        <select className="ws-btn dw-pixel-source" aria-label="픽셀화 원본" title={sourceWord} value={pixel.source} disabled={locked || sizeOpen}
          onChange={(event) => pixel.selectSource(event.currentTarget.value === 'improved' ? 'improved' : 'design')}>
          <option value="design">{picked?.tool === 'asset' ? provenance(picked) : `시안 ${picked?.number}`}</option>
          <option value="improved" disabled={!improve.received}>개선한 시안</option>
        </select>
        <button type="button" className="ws-btn dw-pixel-retry" disabled={!working && (!(ready || (handed && p.handoff)) || locked || !!pixel.why)}
          title={working ? undefined : pixel.why ?? '다시 픽셀화'}
          onClick={() => void (working ? pixel.stop() : pixel.start())}>{working ? '그만두기' : '다시 픽셀화'}</button>
        <button type="button" className="ws-btn dw-result-menu-button" popoverTarget={resultMenu}
          disabled={!previous && (!ready || locked)} aria-label="결과 더">⋯</button>
        <div className="dw-result-menu" id={resultMenu} popover="auto" aria-label="픽셀화 결과">
          {ready ?
            <button type="button" className="ws-btn" disabled={locked} popoverTarget={resultMenu} popoverTargetAction="hide"
              onClick={() => pixel.decide(false)}>결과 버리기</button> : null}
          {previous ? <button type="button" className="ws-btn" popoverTarget={resultMenu} popoverTargetAction="hide"
            onClick={() => setPrior('pixel')}>이전 결과 열기</button> : null}
        </div>
        <select className="ws-btn dw-pixel-engine" aria-label="픽셀화 AI" disabled={locked || sizeOpen || !pixel.defaults}
          title={engines.find(({ tool }) => tool === selected)?.label} value={selected}
          onChange={(event) => {
            const tool = PIXELIZATION_AIS.find((option) => option === event.currentTarget.value)
            if (tool) pixel.selectTool(tool)
          }}>
          {engines.map(({ tool, label }) => <option key={tool} value={tool}>{label}</option>)}
        </select>
      </>
    )
    const shown = pixel.staleWhy ? null : pixel.shown
    const shownSource = shown?.sourceKind === 'improved' ? '개선한 시안'
      : shown ? (shown.sourceKind === 'design' ? provenance(picked) : '저장된 원본') : sourceWord
    if (mapped) {
      const engine = <label>모델 <select className="ws-btn" aria-label="픽셀화 AI" disabled={locked || sizeOpen || !pixel.defaults}
        value={selected} onChange={(event) => {
          const tool = PIXELIZATION_AIS.find((option) => option === event.currentTarget.value)
          if (tool) pixel.selectTool(tool)
        }}>{engines.map(({ tool, label }) => <option key={tool} value={tool}>{label}</option>)}</select></label>
      const ask = { ...action(shown ? '다시 픽셀화' : '픽셀화 요청', () => void pixel.start(),
        sizeOpen ? '목표 크기 고치는 중' : pixel.why), aiOptions: engine }
      next = working ? next : ready ? { ...next, id: 'take-pixelization', label: '받기 · 손질로' }
        : handed && p.handoff ? next : ask
      const discard = action('결과 버리기', () => pixel.decide(false), locked ? '작업 중' : null)
      const secondary = next !== ask ? ask : p.asIs ? {
        ...p.asIs,
        disabledWhy: confirmContextWhy ?? (sizeOpen ? '목표 크기 고치는 중' : p.asIs.disabledWhy)
      } : null
      extra = working ? [action('그만두기', () => void pixel.stop())]
        : waitingResult ? (secondary ? [secondary, discard] : [discard])
          : secondary ? [secondary] : undefined
      canvasControls = <>
        {sizeControl}
        <span>원본 · {shownSource}</span>
        <select className="ws-btn dw-pixel-source" aria-label="픽셀화 원본" value={pixel.source} disabled={locked || sizeOpen}
          onChange={(event) => pixel.selectSource(event.currentTarget.value === 'improved' ? 'improved' : 'design')}>
          <option value="design">{provenance(picked)}</option>
          <option value="improved" disabled={!improve.received}>개선한 시안</option>
        </select>
        <span>팔레트 · {pixel.paletteName}</span>
      </>
      state = working ? model.status ?? pixelizeStateWord(pixel.state, !!pixel.received) : pixelizeStateWord(pixel.state, !!pixel.received)
      bar = null
    }
    const draft = showDraft ? shown?.draft : undefined
    canvas = pair({ name: mapped ? `원본 · ${shownSource}` : shown?.picture ? '큰 그림' : shown ? '요청 당시 원본' : sourceWord,
      src: shown?.picture ?? shown?.source ?? pixel.sourcePicture },
      shown ? { name: draft ? '앱 초안' : '픽셀화 결과', src: draft ?? shown.result, pixel: true } : null, shownFit)
    const facts = !draft && shown?.resultFacts, target = shown?.targetSize
    if (mapped && facts) {
      const labels = [
        facts.outside === null ? null : `팔레트 밖 색 · ${facts.outside}개`,
        facts.height === null ? null : target?.kind === undefined && target?.characterHeight !== undefined && facts.height > target.characterHeight
          ? `키 · ${target.characterHeight}px · 무기 끝까지 ${facts.height}px` : `키 · ${facts.height}px`,
        facts.bottomRow === null ? null : `바닥선 · ${facts.bottomRow}줄`
      ].filter(Boolean)
      if (labels.length) canvas = <>{canvas}<p className="dw-result-facts">{labels.join(' · ')}</p></>
    }
    if (pixel.item) {
      canvas = <ItemComparison root={p.root} assetId={p.assetId} item={pixel.item} change={pixel.selectItem}
        source={pixel.sourcePicture} versions={pixel.versions} selectedVersion={pixel.selectedVersion}
        picture={pixel.shown?.result ?? null} current={pixel.shown?.targetSize.width} apply={pixel.applyItem} disabled={locked || working}>
        {canvas}
      </ItemComparison>
    }
    if (pixel.state.kind === 'failed') detail = pixel.state.error
    else if (!working) detail = pixel.staleWhy ?? pixel.heightWhy ?? (shown?.warnings?.join(' · ') || detail)
    generationNotice = (flow.record?.pixelization.running ?? flow.record?.pixelization.last)?.generationNotice
  }
  const gamePicture = oldPixel && 'result' in oldPixel ? oldPixel.result
    : prior === null && step === '픽셀화' && !pixel.staleWhy ? pixel.shown?.result : null
  const still = useCanvasStillPreview(gamePicture ?? null,
    gamePicture ? shownCandidate?.preview ?? version?.preview ?? null : null, p.basePicture ?? null)
  const assets = flow.redraw.view
  const shownStyle = shownCandidateId ? assets?.candidates[shownCandidateId]?.style : version ? null : assets?.style
  const confirmWhy = p.confirm.disabledWhy ?? confirmContextWhy
  const confirm = <button ref={confirmRef} type="button" className="ws-btn dw-confirm" disabled={!!confirmWhy}
    title={confirmWhy ?? undefined} onClick={p.confirm.run}>{p.confirm.label}</button>
  const at = prior === null ? STEPS.indexOf(step) : -1
  const stepStatus: Record<Step, string> = {
    '시안 고르기': picked || stage.versions.length ? '끝' : '남음',
    '남길 특징': flow.record?.features ? '끝' : '남음',
    '이미지 개선': improve.state.kind === 'running' ? '실행 중' : improve.state.kind === 'ready' ? '결과 받기 전'
      : improve.skipped ? '건너뜀' : improve.received ? '끝' : pixel.shown || pixel.state.kind === 'draft' || pixel.state.kind === 'ai' ? '건너뜀' : '남음',
    '픽셀화': pixel.state.kind === 'draft' || pixel.state.kind === 'ai' ? '실행 중' : pixel.state.kind === 'ready' ? '결과 받기 전'
      : pixel.received ? '끝 · 결과 받음' : handed ? '끝' : '남음'
  }
  const tabs: Partial<Record<CharacterTab, CharacterTabState>> = Object.fromEntries([
    ...STEPS.map((label, i): [CharacterTab, CharacterTabState] => [STEP_TABS[label], {
      status: i === at ? '지금' : stepStatus[label],
      current: i === at, open: () => open(label), disabledWhy: label !== '시안 고르기' && !picked ? '시안을 골라 주세요' : null
    }]),
    ...(p.taskLinks ?? []).flatMap(({ id, label: _label, ...rest }): [CharacterTab, CharacterTabState][] => TASK_TABS[id] ? [[TASK_TABS[id], rest]] : [])
  ])
  const leaveEraser = (): boolean => {
    if (erasingSave || (erasingNow && eraser.changed && !window.confirm('붓으로 고친 곳이 남아 있습니다. 버리고 다른 그림을 볼까요?'))) return false
    setErasing(null)
    return true
  }
  const openPrior = (version: number): void => {
    if (leaveEraser()) setPrior(version)
  }
  const versions = stage.versions.map((item) => ({
    version: item.version, id: `version-${item.version}`, label: `디자인 ${item.version}판`, status: item.version === stage.versions.at(-1)?.version ? '최근 확정' : '확정',
    current: prior === item.version, open: () => openPrior(item.version)
  }))
  const comparable = prior === null && !makingRequest && !erasingNow && (step === '시안 고르기' ? !!picked?.preview && !!secondary?.preview
    : step === '이미지 개선' ? (!!improve.before || !!improve.after) : step === '픽셀화' && !!pixel.shown && !pixel.staleWhy)
  const workspaceNote = [...new Set([p.note, detail, model.error, model.referenceNotice].filter(Boolean))].join(' / ') || renderNote
  const compareMode = compare === '밀어 보기' ? 'wipe' : compare === '겹쳐 보기' ? 'overlay' : compare === '끔' ? null : 'split'
  return (
    <div className={step === '시안 고르기' ? `dw dw-design${makingRequest && prior === null ? ' dw-asking' : ''}` : 'dw'} data-workspace-design="">
      <WorkspaceFrame primaryShortcut root={p.root} localWork={flow.pixelizing ? '픽셀화 중' : undefined} crumbs={[{ label: '라이브러리', onClick: p.onLibrary }, { label: p.assetName }]}
        task={prior === 'pixel' ? '이전 픽셀화 결과' : version ? `디자인 ${version.version}판` : step}
        tasks={characterTaskGroups(tabs, [{ title: '앞선 판', tasks: versions }])}
        {...navigation && {
          goal: navigation.goal, todo: navigation.todo && { ...navigation.todo, current: STEP_TABS[step], secondary: extra ?? navigation.todo.secondary },
          map: navigation.map?.map((item) => {
            const label = STEPS.find((label) => STEP_TABS[label] === item.id)
            const tab = label && tabs[STEP_TABS[label]]
            const status = item.kind === 'improve' ? improveStatus(flow.record, improve.skipped) : item.status
            return tab ? { ...item, status, open: tab.open, lockedWhy: tab.disabledWhy }
              : item.open ? { ...item, open: () => { if (leaveEraser()) item.open?.() } } : item
          })
        }}
        canvasBar={{
          versions: p.versions && { ...p.versions, label: prior === 'pixel' ? '이전 픽셀화 결과' : version ? `디자인 ${version.version}판` : p.versions.label,
            allowAction: leaveEraser, items: [
            ...p.versions.items.map((item) => {
              if (item.id === 'draft') return { ...item, on: prior === null, run: () => { setPrior(null); item.run() } }
              const saved = mapped ? versions.find(({ id }) => id === item.id) : null
              return saved ? { ...item, label: saved.label, on: saved.current, run: () => setPrior(saved.version) } : item
            }),
            ...(mapped && version ? [action('지난 판 상세', () => p.versions?.items.find(({ id }) => id === `version-${version.version}`)?.run())] : []),
            ...(step === '픽셀화' && previous ? [action('이전 결과 열기', () => setPrior('pixel'))] : [])
          ] }, preview: still.choice, controls: canvasControls,
          comparison: { mode: compareMode, available: comparable, splitOnly: unaligned, overlayDisabled: unaligned, shortcut: true,
            setMode: (mode) => {
              const next = mode === null ? '끔' : mode === 'wipe' ? '밀어 보기' : mode === 'overlay' ? '겹쳐 보기' : '나란히'
              if (step === '픽셀화') setPixelComparison(next)
              else setComparison(next)
            },
            target: step === '이미지 개선' && improve.before ? canvasWords.beforeReview
              : step === '시안 고르기' && secondary ? picture(secondary).name
                : step === '픽셀화' && comparable ? '픽셀화 원본' : canvasWords.noTarget,
            targets: step === '시안 고르기' ? candidates.filter((candidate) => candidate.id !== picked?.id && candidate.preview).map((candidate) => ({
              ...action(picture(candidate).name, () => setOtherId(candidate.id)), on: candidate.id === secondary?.id
            })) : undefined,
            options: comparable ? <>{compareSelect()}{compareOptions}</> : undefined
          },
          displays: prior !== null ? undefined : step === '남길 특징' || step === '이미지 개선' ? [{
            id: 'features', label: canvasWords.features, on: model.showFeatures, run: () => model.setShowFeatures(!model.showFeatures)
          }] : step === '시안 고르기' && picked?.preview ? (erasingNow ? [action('그만두기', () => {
            if (!eraser.changed || window.confirm('붓으로 고친 곳이 남아 있습니다. 버릴까요?')) setErasing(null)
          }, erasingSave ? '작업 중' : null)] : [
            action('지우개', () => { setRenderNote(null); setPainting(false); setErasing(picked.id) }, locked ? '작업 중' : null),
            ...(p.sendPainted ? [action('고칠 곳 칠하기', () => {
              setRenderNote(null)
              setPaintReason('')
              setPainting(true)
              setErasing(picked.id)
            }, locked ? '작업 중' : null)] : [])
          ]) : undefined
        }}
        showCanvasBackground={step !== '픽셀화'}
        viewMenu={!mapped ? [action('단계 화면', () => { if (leaveEraser()) p.onClassic() }), ...navigation ? versions.map(v => action(v.label, v.open)) : []] : undefined}
        side={erasingNow && painting ? <SelectionInspector selection={picked?.id ?? null} title="칠한 곳만 다시">
          <label className="field-label" htmlFor={resultMenu + '-reason'}>고칠 내용</label>
          <textarea id={resultMenu + '-reason'} className="input textarea" rows={4} value={paintReason}
            onChange={(event) => setPaintReason(event.currentTarget.value)} disabled={erasingSave} />
          {request.worker}
        </SelectionInspector> : renderPicker ? <section className="dw-side">
          <button type="button" className="ws-btn" onClick={() => setRenderPicker(false)}>닫기</button>
          <DesignRenderPicker target={{ root: p.root, assetId: p.assetId, stageId: stage.def.id }} disabled={locked}
            onAdded={(message) => { setRenderPicker(false); setRenderNote(message); open('시안 고르기') }} />
        </section> : showSettings ? <SelectionInspector selection={`${step}:${picked?.id ?? "설정"}`} title={step}>
          {p.settings}{flow.useSeg}</SelectionInspector> : undefined}
        bar={mapped ? (erasingNow ? null : bar) : <>{!pixelControls && confirm}{bar}</>} measureTools={step !== '시안 고르기'} toolWidth={step === '시안 고르기' ? 670 + confirmWidth : undefined}
        state={state} stateDetail={state} next={next}
        tools={<>
          <IconButton icon="gear" label="설정" tip="right" toggle={showSettings} onClick={() => setShowSettings(!showSettings)} />
          {step === '시안 고르기' || step === '픽셀화' ? <IconButton icon="blocks" label="3D 렌더" tip="right" toggle={renderPicker}
            disabledWhy={locked ? '작업 중' : null} onClick={() => setRenderPicker(!renderPicker)} /> : null}
          {step === '픽셀화' && pixel.shown?.draft && !pixel.staleWhy && prior === null ? <IconButton icon="image" label="초안" tip="right"
            toggle={showDraft} onClick={() => setShowDraft(!showDraft)} /> : null}
        </>}
        canvas={<div className="dw-canvas" tabIndex={mapped && step === '시안 고르기' ? 0 : undefined}
          aria-label={mapped && step === '시안 고르기' ? '시안 그림 칸' : undefined}
          onKeyDown={(event) => {
            if (!mapped || step !== '시안 고르기' || locked || prior !== null || erasingNow || showSettings || renderPicker ||
              event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || pictureShortcutBlocked(event.nativeEvent)) return
            const candidate = /^[1-3]$/.test(event.key) ? candidates[Number(event.key) - 1] : null
            if (candidate) { event.preventDefault(); choose(candidate.id) }
            else if (event.key.toLowerCase() === 'e' && picked?.preview) {
              event.preventDefault()
              setRenderNote(null)
              setPainting(false)
              setErasing(picked.id)
            }
          }}>
          {!mapped && pixelControls && <div className="dw-pixel-view">{confirm}{pixelControls}</div>}
          {!mapped && step === '남길 특징' && prior === null && !showSettings && !renderPicker ? flow.features : null}
          {canvas}
          {mapped && still.picture && <div className="dw-still">{still.picture}</div>}
        </div>} palette={null}
        checks={null} undo={erasingNow ? { ...undo, run: () => eraserRef.current?.undo(), disabledWhy: eraser.canUndo && !erasingSave ? null : (painting ? '되돌릴 칠하기 없음' : '되돌릴 지우개 없음') } : undo}
        redo={redo} note={withGenerationNotice(workspaceNote, generationNotice)}
        info={[provenance(shownCandidate), shownStyle ? `화풍 ${styleWord(shownStyle)}` : '', step === '픽셀화' ? `팔레트 · ${pixel.paletteName}${assets?.palette ? ` · ${assets.palette.colors.length}색` : ''}` : assets?.palette ? `${assets.palette.name ?? '팔레트'} · ${assets.palette.colors.length}색` : ''].filter(Boolean).join(' · ')}>
        {p.dialogs}
        {step === '픽셀화' && sizeOpen && pixel.target && <PixelSizeDialog target={pixel.target} game={pixel.pixelSizeGame}
          picture={pixel.sourcePicture} palette={pixel.paletteName} tool={pixel.tool} onTool={pixel.selectTool} onApply={pixel.selectTarget}
          onClose={() => setSizeOpen(false)} />}
      </WorkspaceFrame>
    </div>
  )
}

const overlays = (mode: Compare): boolean => mode === '밀어 보기' || mode === '겹쳐 보기'

/** The box `width`×`height` takes inside `element` when fitted whole (object-fit: contain), in px. */
function useContainBox(width: number, height: number): [React.RefObject<HTMLDivElement | null>, { width: number; height: number } | null] {
  const ref = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<{ width: number; height: number } | null>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = (): void => {
      const scale = Math.min(element.clientWidth / width, element.clientHeight / height)
      setBox(scale > 0 ? { width: width * scale, height: height * scale } : null)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [width, height])
  return [ref, box]
}

/**
 * W90 토리 ⑤: 밀어 보기 · 겹쳐 보기 on the result's cells. The result fills the box; the source is scaled and moved so its
 * kept body lands where the conversion put it (`fit`), so the line passes over the same part in both.
 */
function AlignedPictures({ before, after, mode, value, onSlide, fit }: {
  before: StepPicture & { src: string }
  after: StepPicture & { src: string }
  mode: Compare
  value: number
  onSlide: (value: number) => void
  fit: PixelizationFit
}): React.JSX.Element {
  const { resultSize: r, sourceSize: s } = fit
  const [ref, box] = useContainBox(r.width, r.height)
  const sx = fit.result.width / fit.source.width
  const sy = fit.result.height / fit.source.height
  const placed: React.CSSProperties = {
    left: `${(fit.result.x - fit.source.x * sx) / r.width * 100}%`, top: `${(fit.result.y - fit.source.y * sy) / r.height * 100}%`,
    width: `${s.width * sx / r.width * 100}%`, height: `${s.height * sy / r.height * 100}%`
  }
  const wipe = mode === '밀어 보기'
  return (
    <div className="dw-pictures">
      <figure>
        <div className="dw-overlay dw-aligned" ref={ref}>
          {box ? <div className="dw-fit" data-aligned="" style={{ width: box.width, height: box.height }}>
            <div className="dw-fit-layer" style={wipe ? { clipPath: `inset(0 ${100 - value}% 0 0)` } : undefined}>
              <img src={before.src} alt={before.name} style={placed} draggable={false} />
            </div>
            <div className="dw-fit-layer" style={wipe ? { clipPath: `inset(0 0 0 ${value}%)` } : { opacity: value / 100 }}>
              <img src={after.src} alt={after.name} className="dw-pixel" draggable={false} />
            </div>
            {wipe && <>
              <span className="dw-wipe" style={{ left: `${value}%` }} aria-hidden="true" />
              <input className="dw-wipe-input" type="range" aria-label="밀기" value={value}
                onChange={(event) => onSlide(event.currentTarget.valueAsNumber)} />
            </>}
          </div> : null}
        </div>
        <figcaption>{before.name} · {after.name}</figcaption>
      </figure>
    </div>
  )
}

function DesignPictures({ before, after, mode, value, onSlide, flipped, fit }: {
  before: StepPicture
  after?: StepPicture | null
  mode: Compare
  value: number
  onSlide: (value: number) => void
  flipped: boolean
  fit?: PixelizationFit | null
}): React.JSX.Element {
  if (fit && overlays(mode) && before.src && after?.src) {
    return <AlignedPictures before={{ ...before, src: before.src }} after={{ ...after, src: after.src }} mode={mode} value={value} onSlide={onSlide} fit={fit} />
  }
  const image = (p: StepPicture, style?: React.CSSProperties) => p.src ? (
    <img src={p.src} alt={p.name} className={p.pixel ? 'dw-pixel' : undefined} style={style} draggable={false} />
  ) : null
  if (!after?.src || !before.src || mode === '나란히' || mode === '번갈아 보기') {
    const pictures = after?.src && before.src && mode === '나란히' ? [before, after] : [after?.src && (flipped || !before.src) ? after : before]
    return <div className="dw-pictures">{pictures.map((p, i) => <figure key={i}>{image(p)}<figcaption>{p.name}</figcaption></figure>)}</div>
  }
  return (
    <div className="dw-pictures">
      <figure>
        <div className="dw-overlay">
          {image(before, mode === '밀어 보기' ? { clipPath: `inset(0 ${100 - value}% 0 0)` } : undefined)}
          {image(after, mode === '밀어 보기' ? { clipPath: `inset(0 0 0 ${value}%)` } : { opacity: value / 100 })}
          {mode === '밀어 보기' && <>
            <span className="dw-wipe" style={{ left: `${value}%` }} aria-hidden="true" />
            <input className="dw-wipe-input" type="range" aria-label="밀기" value={value}
              onChange={(event) => onSlide(event.currentTarget.valueAsNumber)} />
          </>}
        </div>
        <figcaption>{before.name} · {after.name}</figcaption>
      </figure>
    </div>
  )
}
