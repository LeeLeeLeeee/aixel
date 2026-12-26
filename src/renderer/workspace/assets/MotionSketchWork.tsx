/** W228 「AI 그림 8컷으로 시작」: asks for one picture of a motion in eight cuts, and picks the cuts its poses are read from. */
import { useEffect, useRef, useState } from 'react'
import { BODY_TURNS, TURN_WORDS, type BodyTurn } from '../../../shared/bodyTurn'
import { MANNEQUIN_STAGE } from '../../../shared/mannequin'
import { canFill, sketchAskProblem, SKETCH_MS, type MotionSketchAction, type MotionSketchAsk, type MotionSketchView, type SketchCut } from '../../../shared/motionSketch'
import type { PoseSession } from '../../../shared/motionPose'
import type { RunView } from '../../../shared/runs'
import { useRunChoice } from '../../common/RunChoice'
import { isEnded } from '../../stage/words'
import type { WorkspaceCommand } from '../contract'
import { askPose } from './poseReading'
import { SketchCell } from './SketchCell'
import './motionSketch.css'

const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
const NEW: MotionSketchAsk = { name: '', request: '', ms: SKETCH_MS.value, turn: 'none' }

export function TurnSelect({ value, disabled, onChange }: { value: BodyTurn; disabled?: boolean; onChange: (turn: BodyTurn) => void }): React.JSX.Element {
  return <label>도는 방향 <select value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as BodyTurn)}>
    {BODY_TURNS.map((turn) => <option key={turn} value={turn}>{TURN_WORDS[turn]}</option>)}</select></label>
}

export interface MotionSketchWork {
  view: React.ReactNode
  /** The motion's name for the path. */
  name: string
  /** The 할 일 line: what is done here, why, and what ends it. */
  work: { name: string; why: string; done: string }
  state: string
  /** The one orange button, on the 할 일 line, which stays in sight while the cuts scroll. */
  next: WorkspaceCommand
}

export function useMotionSketch({ open, root, assetId, runs, pickAI, onPose, onBack }: {
  open: boolean
  root: string
  assetId: string
  runs: RunView[]
  /** The AI that reads the poses. Only Codex draws the picture. */
  pickAI: ReturnType<typeof useRunChoice>
  onPose: (session: PoseSession) => void
  onBack: () => void
}): MotionSketchWork | null {
  const drawAI = useRunChoice('none', null, { root, assetId, exclude: 'claude' })
  const [sketches, setSketches] = useState<MotionSketchView[] | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [ask, setAsk] = useState<MotionSketchAsk | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const asset = { root, assetId }
  const drawings = runs.filter((run) => run.task.kind === 'motionSketch').sort((a, b) => b.number - a.number)
  const going = drawings.find((run) => !isEnded(run))
  const latest = drawings[0]
  const ended = drawings.filter(isEnded).length
  const seen = useRef(ended)

  const act = async (action: MotionSketchAction): Promise<MotionSketchView[]> => {
    const list = await window.aixelMotions.sketch(asset, action)
    setSketches(list)
    return list
  }
  useEffect(() => {
    if (!open) return
    let live = true
    void window.aixelMotions.sketch({ root, assetId }, { type: 'list' }).then((list) => {
      if (!live) return
      setSketches(list)
      if (ended === seen.current) return
      seen.current = ended
      // A picture that just came opens by itself.
      if (latest && list.some(({ id }) => id === latest.runId)) {
        setOpenId(latest.runId)
        setAsk(null)
        setIndex(0)
      }
    }, (error: unknown) => { if (live) setNote(messageOf(error)) })
    return () => { live = false }
  }, [open, root, assetId, ended])

  const sketch = sketches?.find(({ id }) => id === openId) ?? sketches?.[0]
  const form = ask ?? (sketches && !sketch ? NEW : null)
  const run = async (job: () => Promise<unknown>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setPlaying(false)
    setNote('')
    try {
      await job()
    } catch (error) {
      setNote(messageOf(error))
    } finally {
      setBusy(false)
    }
  }
  const draw = (wanted: MotionSketchAsk): Promise<void> => run(async () => {
    const result = await window.aixelRuns.startRun({ target: { ...asset, stageId: MANNEQUIN_STAGE }, worker: { type: 'cli', choice: drawAI.choice }, seenDraftHash: null,
      task: { kind: 'motionSketch', name: wanted.name.trim(), request: wanted.request.trim(), ms: wanted.ms, turn: wanted.turn } })
    if (!result.ok) throw new Error(result.error)
    setAsk(wanted)
  })
  const save = (next: MotionSketchView): Promise<void> => run(() => act({ type: 'save', id: next.id, sketch: { name: next.name, turn: next.turn, cuts: next.cuts } }))
  const mark = (at: number, change: Partial<SketchCut>): void => {
    if (sketch) void save({ ...sketch, cuts: sketch.cuts.map((cut, i) => i === at ? { ...cut, ...change } : cut) })
  }
  const read = (picked: MotionSketchView): Promise<void> => run(async () => {
    if (picked.poseId) return onPose(await window.aixelMotions.pose(asset, { type: 'open', id: picked.poseId }))
    const session = await window.aixelMotions.pose(asset, { type: 'create', name: picked.name, request: picked.request, sketch: picked.id })
    try {
      await askPose(asset, session, { type: 'cli', choice: pickAI.choice }, picked.request)
    } catch (error) {
      // The copy is there already: 「읽은 자세 열기」 goes on with it.
      await act({ type: 'list' })
      throw error
    }
    onPose(session)
  })

  const cut = sketch?.cuts[index]
  useEffect(() => {
    if (!playing || !sketch || !cut) return
    const timer = setTimeout(() => {
      if (index + 1 < sketch.cuts.length) return setIndex(index + 1)
      setPlaying(false)
    }, cut.ms)
    return () => clearTimeout(timer)
  }, [playing, index, sketch])
  // A filled cut has no picture of its own: playback holds the one before it for its time.
  const shown = sketch ? sketch.cuts.findLastIndex(({ between }, i) => i <= index && !between) : 0
  const formWhy = !form ? null : sketchAskProblem(form) ?? drawAI.why
  const failed = !going && latest && latest.state !== 'done' ? latest.failure?.reason ?? '그리기를 멈췄습니다' : null

  if (!open) return null
  const drawing = going?.task.kind === 'motionSketch' ? going.task.name : null
  const picked = !form && sketch ? sketch : null
  const name = picked?.name || form?.name.trim() || drawing || 'AI 그림 8컷'
  const waiting = busy ? '처리 중' : null
  const next: WorkspaceCommand = !picked
    ? { id: 'sketch-draw', label: '8컷 시안 받기', ai: drawAI, generations: 1, pending: !!(waiting || going || !form || formWhy),
        disabledWhy: waiting ?? (going ? '시안 그리는 중' : !form ? '시안 읽는 중' : formWhy), run: () => { if (form) void draw(form) } }
    : picked.poseId ? { id: 'sketch-pose', label: '읽은 자세 열기', pending: busy, disabledWhy: waiting, run: () => void read(picked) }
    : { id: 'sketch-read', label: '자세 읽기', ai: pickAI, pending: !!(waiting || pickAI.why), disabledWhy: waiting ?? pickAI.why, run: () => void read(picked) }
  const work = !picked ? { name: `${name} · 8컷 시안 받기`, why: '설명대로 움직임 여덟 컷을 AI가 한 장에 그린다', done: '시안 도착' }
    : picked.poseId ? { name: `${name} · 8컷 시안`, why: '이 시안에서 읽은 자세가 있다', done: '자세를 고쳐 내 동작으로 저장' }
    : { name: `${name} · 8컷 고르기`, why: '살릴 컷에 별을 달고, 어색한 컷은 사이 컷으로 바꾼다', done: '자세 읽기' }

  const view = <div className="mb-main mb-picker sk-work" aria-label="AI 그림 8컷" aria-busy={busy}>
    <header>
      <button type="button" className="btn" onClick={onBack}>‹ 동작 고르기</button>
      <h2>AI 그림 8컷으로 시작</h2>
      {sketches?.map((one) => <button key={one.id} type="button" className="btn" aria-pressed={!form && one.id === sketch?.id} onClick={() => { setOpenId(one.id); setAsk(null); setIndex(0); setPlaying(false) }}>
        {one.name} · {new Date(one.createdAt).toLocaleString('ko', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</button>)}
      {!form && <button type="button" className="btn" onClick={() => setAsk(NEW)}>＋ 새 시안</button>}
    </header>
    <p className="mb-note" role="status">{note || (going ? `「${going.task.kind === 'motionSketch' ? going.task.name : ''}」 8컷 시안 그리는 중 · 몇 분 걸립니다`
      : failed ? `시안을 받지 못했습니다 · ${failed}` : sketches ? '' : '시안 읽는 중…')}
      {going && <button type="button" className="btn" disabled={going.stopping} onClick={() => void window.aixelRuns.cancelRun(going.runId)}>멈추기</button>}</p>
    {form && <form onSubmit={(event) => event.preventDefault()}>
      <label>동작 이름 <input className="input" value={form.name} maxLength={80} placeholder="공중제비" onChange={(event) => setAsk({ ...form, name: event.target.value })} /></label>
      <label>한 줄 설명 <input className="input sk-request" value={form.request} maxLength={1000} placeholder="제자리에서 뛰어올라 앞으로 한 바퀴 돌고 착지한다" onChange={(event) => setAsk({ ...form, request: event.target.value })} /></label>
      <label>재생 시간 <input className="input" type="number" min={SKETCH_MS.min / 1000} max={SKETCH_MS.max / 1000} step={0.1} value={form.ms / 1000}
        onChange={(event) => setAsk({ ...form, ms: Math.round(Number(event.target.value) * 1000) })} /> 초</label>
      <TurnSelect value={form.turn} onChange={(turn) => setAsk({ ...form, turn })} />
      <small>제자리에서 한 번 하는 맨손 동작에 씁니다. 점프와 공중제비도 됩니다.</small>
    </form>}
    {!form && sketch && <>
      <div className="sk-tools">
        <label>동작 이름 <input key={sketch.id + sketch.name} className="input" defaultValue={sketch.name} maxLength={80} disabled={busy || !!sketch.poseId}
          onBlur={(event) => { if (event.target.value.trim() !== sketch.name) void save({ ...sketch, name: event.target.value.trim() }) }} /></label>
        <TurnSelect value={sketch.turn} disabled={busy || !!sketch.poseId} onChange={(turn) => void save({ ...sketch, turn })} />
        <span>{sketch.request} · {sketch.ms / 1000}초</span>
        <button type="button" className="btn" disabled={busy} onClick={() => setAsk({ name: sketch.name, request: sketch.request, ms: sketch.ms, turn: sketch.turn })}>다시 요청</button>
        <button type="button" className="btn" disabled={busy} onClick={() => {
          if (window.confirm('이 시안을 버릴까요? 시안에서 읽은 동작은 남습니다.')) void run(() => act({ type: 'discard', id: sketch.id }))
        }}>시안 버리기</button>
      </div>
      <div className="sk-body">
        <figure>
          <SketchCell sheet={sketch.sheet} index={playing ? shown : index} filled={!playing && cut?.between} />
          <button type="button" className="btn" onClick={() => { setIndex(0); setPlaying(!playing) }}>{playing ? '■ 멈춤' : '▶ 원래 속도'}</button>
        </figure>
        <ol>{sketch.cuts.map((one, i) => <li key={one.id} aria-current={i === index}>
          <button type="button" className="sk-pick" aria-label={`${i + 1}번 컷 보기`} onClick={() => { setPlaying(false); setIndex(i) }}><SketchCell sheet={sketch.sheet} index={i} filled={one.between} /></button>
          <span>{i + 1} · {one.ms}ms{one.air ? ' · 공중' : ''}</span>
          <small>{one.label}</small>
          <span className="sk-marks">
            <button type="button" className="btn" aria-pressed={!!one.star} aria-label={`${i + 1}번 별`} title="꼭 살릴 컷" disabled={busy || !!one.between} onClick={() => mark(i, { star: one.star ? undefined : true })}>{one.star ? '★' : '☆'}</button>
            <button type="button" className="btn" aria-pressed={!!one.between} disabled={busy || !!sketch.poseId || !canFill(i)}
              title={sketch.poseId ? '자세를 읽은 뒤에는 자세 화면에서 바꿉니다' : canFill(i) ? '이 그림은 쓰지 않고 앞뒤 자세로 채웁니다' : '처음과 끝 컷은 그림을 씁니다'}
              onClick={() => mark(i, one.between ? { between: undefined } : { between: true, star: undefined })}>{one.between ? '그림 쓰기' : '사이 컷으로'}</button>
          </span>
        </li>)}</ol>
      </div>
    </>}
  </div>
  return { view, name, work, state: going ? '시안 그리는 중' : failed ? '시안 받지 못함' : picked ? '시안 도착' : '설명 쓰기', next }
}
