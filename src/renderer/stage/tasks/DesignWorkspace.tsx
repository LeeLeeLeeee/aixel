import { useEffect, useId, useState } from 'react'
import type { RunView } from '../../../shared/runs'
import type { DesignCandidate, StageView } from '../../../shared/stages'
import { WorkspaceFrame, WorkspaceRows } from '../../workspace/WorkspaceFrame'
import type { WorkspaceCommand, WorkspaceTask } from '../../workspace/contract'
import { isEnded } from '../words'
import { ErrorDetail, SideBySideToggle, styleWord } from './DesignRedraw'
import type { useDesignImprove } from './DesignImprove'
import type { StepPicture } from './DesignPixelize'
import { PixelEngineField, PixelSizeDialog } from '../../common/PixelSize'
import { DesignRenderPicker } from './DesignRenderPicker'
import './designWorkspace.css'

type Step = '시안 고르기' | '남길 특징' | '이미지 개선' | '픽셀화'
type Compare = '나란히' | '번갈아 보기' | '밀어 보기' | '겹쳐 보기'
const STEPS: Step[] = ['시안 고르기', '남길 특징', '이미지 개선', '픽셀화']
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
  onPick: (id: string) => void
  request: {
    first: boolean
    count: number
    setCount: (count: number) => void
    reason: string
    setReason: (reason: string) => void
    restart: boolean
    setRestart: (restart: boolean) => void
    worker: React.ReactNode
    send: () => void
    why: string | null
  }
  confirm: WorkspaceCommand
  handoff?: () => void
  settings?: React.ReactNode
  taskLinks?: WorkspaceTask[]
  dialogs?: React.ReactNode
  note?: string | null
}

function picture(candidate: DesignCandidate): StepPicture {
  return { name: `시안 ${candidate.number}`, src: candidate.preview }
}

function provenance(candidate: DesignCandidate | undefined): string {
  if (!candidate) return ''
  if (candidate.tool === 'asset') return candidate.note ?? candidate.assetInputs?.map((input) => `${input.source.name} ${input.version}판`).join(' · ') ?? ''
  return `시안 ${candidate.number}`
}

export function DesignWorkspace(p: DesignWorkspaceProps): React.JSX.Element {
  const { stage, request, flow } = p
  const model = flow.workspace
  const { improve, pixel } = model
  const candidates = stage.design?.candidates ?? []
  const picked = candidates.find((c) => c.id === stage.design?.pickedId)
  const key = `aixel.designWorkspace:${p.root}:${p.assetId}`
  const [showDesign, setShowDesign] = useState(() => sessionStorage.getItem(key) !== 'flow')
  const [makingRequest, setMakingRequest] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [renderPicker, setRenderPicker] = useState(false)
  const [renderNote, setRenderNote] = useState<string | null>(null)
  const [comparison, setComparison] = useState<Compare>('나란히')
  const [pixelComparison, setPixelComparison] = useState<Compare>('밀어 보기')
  const [otherId, setOtherId] = useState<string | null>(null)
  const [slider, setSlider] = useState(50)
  const [flipped, setFlipped] = useState(false)
  const [prior, setPrior] = useState<number | 'pixel' | null>(null)
  const [showDraft, setShowDraft] = useState(false)
  const [sizeOpen, setSizeOpen] = useState(false)
  const resultMenu = useId()
  const step: Step = !picked || (showDesign && !flow.edit) ? '시안 고르기' : model.view
  const open = (next: Step): void => {
    setPrior(null)
    setMakingRequest(false)
    setShowDraft(false)
    setShowDesign(next === '시안 고르기')
    sessionStorage.setItem(key, next === '시안 고르기' ? 'design' : 'flow')
    if (next !== '시안 고르기') model.setView(next)
  }
  const designRuns = p.runs.filter((r) => r.target.stageId === stage.def.id && (r.task.kind === 'stage' || r.task.kind === 'redo'))
  const active = designRuns.filter((r) => !isEnded(r))
  const latest = designRuns.reduce<RunView | null>((before, run) => !before || run.number > before.number ? run : before, null)
  const running = active.length > 0
  const choose = (id: string): void => {
    if (id === picked?.id) return
    setOtherId(picked?.id ?? null)
    p.onPick(id)
  }
  const locked = p.busy || running || flow.redrawing || flow.pixelizing || !!flow.edit
  const resultWoke = improve.state.kind === 'ready' ? flow.record?.last?.runId : pixel.state.kind === 'ready' ? pixel.shown?.runId : null
  useEffect(() => {
    if (!resultWoke) return
    setShowDesign(false)
    sessionStorage.setItem(key, 'flow')
  }, [key, resultWoke])
  const compare = step === '픽셀화' ? pixelComparison : comparison
  const compareControls = (available: boolean): React.ReactNode => available ? (
    <>
      <select className="ws-btn" aria-label="비교 방식" value={compare}
        onChange={(event) => {
          const mode = event.currentTarget.value
          if (mode === '나란히' || mode === '번갈아 보기' || mode === '밀어 보기' || mode === '겹쳐 보기') {
            if (step === '픽셀화') setPixelComparison(mode)
            else setComparison(mode)
          }
        }}>
        <option>나란히</option><option>번갈아 보기</option><option>밀어 보기</option><option>겹쳐 보기</option>
      </select>
      {compare === '번갈아 보기' ? <button className="ws-btn" type="button" onClick={() => setFlipped(!flipped)}>그림 바꾸기</button> : null}
      {compare === '겹쳐 보기' ? (
        <input type="range" className="dw-opacity" aria-label="투명도" value={slider}
          onChange={(event) => setSlider(event.currentTarget.valueAsNumber)} />
      ) : null}
    </>
  ) : null
  const pair = (before: StepPicture, after?: StepPicture | null): React.ReactNode => (
    <DesignPictures before={before} after={after} mode={compare} value={slider} onSlide={setSlider} flipped={flipped} />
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
  let next: WorkspaceCommand
  let bar: React.ReactNode
  let canvas: React.ReactNode
  let state = model.status ?? ''
  let detail: string | null | undefined = model.error ?? model.referenceNotice
  if (prior !== null && (oldPixel || version)) {
    const title = version ? `디자인 ${version.version}판` : '이전 픽셀화 결과'
    next = action('작업본으로', () => setPrior(null))
    bar = <span>{title}</span>
    state = title
    canvas = pair({ name: title, src: oldPixel ? ('result' in oldPixel ? oldPixel.result : oldPixel.src) : version?.preview ?? null, pixel: !!oldPixel })
  } else if (step === '시안 고르기') {
    const requestLabel = request.first ? '시안 요청' : '시안 다시 요청'
    next = running ? action('요청 중', idle, '시안 요청 중')
      : makingRequest ? action('시안 요청 보내기', () => { request.send(); setMakingRequest(false) }, request.why ?? (p.busy ? '작업 중' : null))
        : candidates.length ? action('남길 특징으로', () => open('남길 특징'), picked ? null : '시안을 골라 주세요')
          : action(requestLabel, showRequest, request.why && p.busy ? request.why : null)
    state = running ? active.some((run) => run.stopping) ? '그만두는 중' : '시안 요청 중'
      : latest?.state === 'failed' ? '시안 요청 실패' : latest?.state === 'canceled' ? (latest.lateResultRefused ? '늦은 결과 거절' : '요청 그만둠')
        : picked ? `시안 ${picked.number} 고름` : candidates.length ? `시안 ${candidates.length}장` : '시안 없음'
    detail = latest?.failure?.reason ?? latest?.cancelReason ?? detail
    bar = (
      <>
        {makingRequest ? (
          <input className="input dw-request" aria-label="요청 글" placeholder={request.first ? '요청 글' : '고칠 점'}
            value={request.first || request.restart ? stage.designRequest ?? '' : request.reason} readOnly={request.first || request.restart}
            onChange={(event) => request.setReason(event.currentTarget.value)} />
        ) : <button type="button" className="ws-btn" onClick={showRequest}>{candidates.length ? requestLabel : '요청 내용'}</button>}
        {makingRequest ? (
          <>
            {!request.first ? <label><input type="checkbox" checked={request.restart} disabled={!picked}
              onChange={(event) => request.setRestart(event.currentTarget.checked)} /> 처음부터 다시</label> : null}
            <label>시안 <select className="ws-btn" aria-label="시안 수" value={request.count}
              onChange={(event) => request.setCount(Number(event.currentTarget.value))}>{Array.from({ length: 9 }, (_, i) => i + 1).map((count) => <option key={count} value={count}>{count}장</option>)}</select></label>
            {request.worker}
          </>
        ) : compareControls(candidates.length > 1)}
        {running ? <button type="button" className="ws-btn" disabled={active.every((r) => r.stopping)} onClick={() => {
          for (const run of active) if (!run.stopping) void window.aixelRuns.cancelRun(run.runId)
        }}>그만두기</button> : null}
      </>
    )
    canvas = candidates.length ? (comparison === '나란히' || candidates.length === 1
      ? <div className="dw-candidates" aria-label="디자인 시안">
          {candidates.map((candidate) => (
            <figure key={candidate.id}>
              {candidate.preview ? <img src={candidate.preview} alt={picture(candidate).name} /> : null}
              {candidate.tool === 'asset' ? <figcaption>{provenance(candidate)}</figcaption> : null}
              <button type="button" className="ws-btn" aria-pressed={picked?.id === candidate.id} disabled={locked}
                onClick={() => choose(candidate.id)}>{picture(candidate).name}{picked?.id === candidate.id && <span className="dw-picked" aria-hidden="true">고름</span>}</button>
            </figure>
          ))}
        </div>
      : picked && secondary ? pair(picture(picked), picture(secondary))
        : secondary && candidates[1] ? pair(picture(secondary), picture(candidates[1])) : null)
      : <div className="dw-empty"><strong>{state}</strong>{detail ? <ErrorDetail text={detail} /> : null}</div>
  } else if (step === '남길 특징') {
    next = action('이미지 개선', () => { open('이미지 개선'); void improve.start() }, improve.why)
    bar = (
      <>
        <button type="button" className="ws-btn" aria-pressed={model.showFeatures} onClick={() => model.setShowFeatures(!model.showFeatures)}>특징 표시</button>
        <SideBySideToggle style={model.candidateStyle} on={model.sideBySide} setOn={model.setSideBySide} unreadable={model.styleUnreadable} />
        <button type="button" className="ws-btn" disabled={locked} onClick={() => { improve.skip(); open('픽셀화') }}>건너뛰기</button>
      </>
    )
    canvas = model.featurePicture
    state = `시안 ${picked?.number} · 특징 ${model.featureCount}개`
  } else if (step === '이미지 개선') {
    const working = improve.state.kind === 'running'
    const ready = improve.state.kind === 'ready'
    next = working ? action('개선 중', idle, '이미지 개선 중')
      : ready ? action('개선한 시안 받기', () => { improve.decide(true); open('픽셀화') }, p.busy ? '작업 중' : null)
        : improve.received ? action('픽셀화로', () => open('픽셀화')) : action('이미지 개선', () => void improve.start(), improve.why)
    bar = (
      <>
        {compareControls(!!improve.after)}
        {working ? <button type="button" className="ws-btn" onClick={() => void improve.stop()}>그만두기</button> : null}
        {ready ? <button type="button" className="ws-btn" disabled={p.busy} onClick={() => improve.decide(false)}>결과 버리기</button> : null}
        {!working ? <button type="button" className="ws-btn" disabled={locked || ready} onClick={() => { improve.skip(); open('픽셀화') }}>건너뛰기</button> : null}
        {improve.received && !ready && !working ? <button type="button" className="ws-btn" disabled={!!improve.why}
          onClick={() => void improve.start()}>다시 개선</button> : null}
      </>
    )
    canvas = pair({ name: `시안 ${picked?.number}`, src: improve.before }, { name: '개선한 시안', src: improve.after })
    if (improve.state.kind === 'failed') detail = improve.state.error
  } else {
    const working = pixel.state.kind === 'draft' || pixel.state.kind === 'ai'
    const ready = pixel.state.kind === 'ready'
    next = working ? action('픽셀화 중', idle, '픽셀화 중')
      : ready && !pixel.staleWhy ? action(pixel.takeLabel, () => pixel.decide(true), sizeOpen ? '목표 크기 고치는 중' : pixel.takeWhy)
        : pixel.handed && !pixel.staleWhy && p.handoff ? action('손질 열기', p.handoff)
          : action('픽셀화 요청', () => void pixel.start(), sizeOpen ? '목표 크기 고치는 중' : pixel.why)
    bar = (
      <>
        {pixel.target ? <button type="button" className="ws-btn" disabled={locked} onClick={() => setSizeOpen(true)}>{pixel.words}</button> : <span>{pixel.words}</span>}
        <select className="ws-btn" aria-label="픽셀화 원본" value={pixel.source} disabled={locked || sizeOpen}
          onChange={(event) => pixel.selectSource(event.currentTarget.value === 'improved' ? 'improved' : 'design')}>
          <option value="design">{picked?.tool === 'asset' ? provenance(picked) : `시안 ${picked?.number}`}</option>
          <option value="improved" disabled={!improve.received}>개선한 시안</option>
        </select>
        <span className="hint">팔레트 · {pixel.paletteName}</span>
        {compareControls(!!pixel.shown && !pixel.staleWhy)}
        {ready && !pixel.staleWhy ? <>
          <button type="button" className="ws-btn" disabled={locked || !!pixel.why} title={pixel.why ?? '다시 픽셀화'}
            onClick={() => void pixel.start()}>다시 픽셀화</button>
          <button type="button" className="ws-btn dw-result-menu-button" popoverTarget={resultMenu} disabled={locked} aria-label="결과 더">⋯</button>
          <div className="dw-result-menu" id={resultMenu} popover="auto" aria-label="픽셀화 결과">
            <PixelEngineField tool={pixel.tool} onChange={pixel.selectTool} />
            <button type="button" className="ws-btn" disabled={locked} popoverTarget={resultMenu} popoverTargetAction="hide"
              onClick={() => pixel.decide(false)}>결과 버리기</button>
          </div>
        </> : null}
        {working ? <button type="button" className="ws-btn" onClick={() => void pixel.stop()}>그만두기</button> : null}
        {previous ? <button type="button" className="ws-btn" onClick={() => setPrior('pixel')}>이전 결과 열기</button> : null}
      </>
    )
    const shown = pixel.staleWhy ? null : pixel.shown
    canvas = pair({ name: shown ? '요청 당시 원본' : sourceWord, src: shown?.source ?? pixel.sourcePicture },
      shown ? { name: showDraft ? '앱 초안' : '픽셀화 결과', src: showDraft ? shown.draft : shown.result, pixel: true } : null)
    if (pixel.state.kind === 'failed') detail = pixel.state.error
    else detail = pixel.staleWhy ?? pixel.heightWhy ?? detail
  }
  const assets = flow.redraw.view
  const shownStyle = shownCandidateId ? assets?.candidates[shownCandidateId]?.style : version ? null : assets?.style
  const finish = p.confirm.disabledWhy || !picked ? [] : [p.confirm]
  const versions = stage.versions.map((item) => ({
    id: `version-${item.version}`, label: `디자인 ${item.version}판`, status: item.version === stage.versions.at(-1)?.version ? '최근 확정' : '확정',
    current: prior === item.version, open: () => setPrior(item.version)
  }))
  return (
    <div className="dw" data-workspace-design="">
      <WorkspaceFrame root={p.root} crumbs={[{ label: '라이브러리', onClick: p.onLibrary }, { label: p.assetName }]}
        task={prior === 'pixel' ? '이전 픽셀화 결과' : version ? `디자인 ${version.version}판` : step}
        tasks={[
          { tasks: STEPS.map((label) => ({ id: label, label, status: step === label && prior === null ? '지금' : '', current: step === label && prior === null,
            open: () => open(label), disabledWhy: label !== '시안 고르기' && !picked ? '시안을 골라 주세요' : null })) },
          ...(p.taskLinks?.length ? [{ tasks: p.taskLinks }] : []),
          ...(versions.length ? [{ title: '앞선 판', tasks: versions }] : [])
        ]}
        viewMenu={[action('단계 화면', p.onClassic), ...finish]}
        side={renderPicker ? <section className="dw-side">
          <button type="button" className="ws-btn" onClick={() => setRenderPicker(false)}>닫기</button>
          <DesignRenderPicker target={{ root: p.root, assetId: p.assetId, stageId: stage.def.id }} disabled={locked}
            onAdded={(message) => { setRenderPicker(false); setRenderNote(message); open('시안 고르기') }} />
        </section> : showSettings ? <section className="dw-side"><button className="ws-btn" type="button" onClick={() => setShowSettings(false)}>닫기</button>
          {p.settings}{flow.useSeg}</section> : undefined}
        bar={bar} state={state} next={next}
        tools={<>
          <button className="ws-btn dw-tool" type="button" aria-pressed={showSettings} onClick={() => setShowSettings(!showSettings)}>설정</button>
          {step === '시안 고르기' || step === '픽셀화' ? <button className="ws-btn dw-tool" type="button"
            aria-pressed={renderPicker} disabled={locked} onClick={() => setRenderPicker(!renderPicker)}>3D 렌더</button> : null}
          {step === '픽셀화' && pixel.shown && !pixel.staleWhy && prior === null ? <button type="button" className="ws-btn dw-tool"
            aria-pressed={showDraft} onClick={() => setShowDraft(!showDraft)}>초안</button> : null}
        </>}
        canvas={<div className="dw-canvas">
          {step === '남길 특징' && prior === null && !showSettings && !renderPicker ? <aside className="dw-features">{flow.features}</aside> : null}
          {canvas}
        </div>} palette={null}
        timeline={<WorkspaceRows head="디자인" selectedId={prior === null ? step : null} label="디자인 작업 기록"
          rows={[
            { id: '시안 고르기', name: '시안', cells: <div className="dw-cells">{candidates.map((c) => <button type="button" key={c.id}
              className="ws-btn" disabled={locked} aria-pressed={c.id === picked?.id}
              onClick={() => { choose(c.id); open('시안 고르기') }}>{picture(c).name}</button>)}</div> },
            { id: '남길 특징', name: '남길 특징', cells: picked ? <button className="ws-btn" type="button" onClick={() => open('남길 특징')}>특징 {model.featureCount}개</button> : null },
            { id: '이미지 개선', name: '이미지 개선', cells: improve.after ? <button className="ws-btn" type="button" onClick={() => open('이미지 개선')}>개선한 시안</button> : null },
            { id: '픽셀화', name: '픽셀화', cells: <div className="dw-cells">
              {pixel.shown && !pixel.staleWhy ? <button className="ws-btn" type="button" onClick={() => open('픽셀화')}>픽셀화 결과</button> : null}
              {previous ? <button className="ws-btn" type="button" onClick={() => setPrior('pixel')}>이전 결과</button> : null}
              {versions.map((v) => <button className="ws-btn" type="button" key={v.id} onClick={v.open}>{v.label}</button>)}
            </div> }
          ]} />}
        checks={null} undo={undo} redo={redo} note={detail ?? p.note ?? renderNote}
        info={[provenance(shownCandidate), shownStyle ? `화풍 ${styleWord(shownStyle)}` : '', assets?.palette ? `${assets.palette.name ?? '팔레트'} · ${assets.palette.colors.length}색` : ''].filter(Boolean).join(' · ')}>
        {p.dialogs}
        {step === '픽셀화' && sizeOpen && pixel.target && <PixelSizeDialog target={pixel.target} game={pixel.pixelSizeGame}
          picture={pixel.sourcePicture} palette={pixel.paletteName} tool={pixel.tool} onTool={pixel.selectTool} onApply={pixel.selectTarget}
          onClose={() => setSizeOpen(false)} />}
      </WorkspaceFrame>
    </div>
  )
}

function DesignPictures({ before, after, mode, value, onSlide, flipped }: {
  before: StepPicture
  after?: StepPicture | null
  mode: Compare
  value: number
  onSlide: (value: number) => void
  flipped: boolean
}): React.JSX.Element {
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
