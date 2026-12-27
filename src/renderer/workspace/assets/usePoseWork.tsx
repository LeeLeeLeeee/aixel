/**
 * W81 joint: the pose's own work on the character work screen (관절 and 자세 확인 places), so nothing goes to the old pose
 * task screen. The 마네킹 (the body plan the 모형 reads, and 「새 판 받기」), an AI 모형 fit asked on the second line and its
 * candidate over the canvas, the 관절 and 부위 worked out again whenever the 모형 or the 관절 change, the 다시 자르기 and
 * 새 손질 판 questions, 「자세 확정」, and after it the motions still built on the old 관절.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { CharacterTasksView, PoseRecutDecision } from '../../../shared/characterTasks'
import { bodyPlan, rigForPlan } from '../../../shared/bodyPlan'
import { MANNEQUIN_STAGE } from '../../../shared/mannequin'
import type { BodyPlanItem } from '../../../shared/mannequinLibrary'
import type { MotionList } from '../../../shared/motions'
import type { RunView } from '../../../shared/runs'
import { RunButton } from '../../common/RunChoice'
import { BasisRefit } from '../../stage/tasks/BasisRefit'
import { OpacityControl } from '../../common/OpacityControl'
import type { useRunChoice } from '../../common/RunChoice'
import { calculateWithInitialModel, prepareModelDraft, sendAiFit } from '../../stage/tasks/PoseFirst'
import { GuideReview } from './GuideReview'
import { guideResult, recutWords, type GuideComparison } from '../../stage/tasks/PoseTask'
import { useRunReview } from '../../stage/useRunReview'
import type { WorkspaceCheck, WorkspaceCommand } from '../contract'
import { useBlocksHold } from './blocks/useBlocks'
import type { CanvasAt } from './types'

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
/** The core's answer when the pose changed under a calculation (an edit meanwhile): worked out again, not a failure. */
const CHANGED = /바뀌었습니다/

export interface PoseWork {
  bar: ReactNode
  /** Null: the place's own next (the pose is confirmed and nothing else waits). */
  next: WorkspaceCommand | null
  state: string | null
  /** The state is the live work (a calculation, a run, a question): kept over the last note. */
  live: boolean
  overlay?: (at: CanvasAt) => ReactNode
  fitted?: (at: CanvasAt) => ReactNode
  /** W132: the fitted 모형 confirmed alone, without 관절 and 부위. Null once confirmed, or when the character has 부위. */
  confirmModel: WorkspaceCommand | null
  modelState: string
  checks: WorkspaceCheck[]
  modelMenu: WorkspaceCommand[]
  modelMethods: ReactNode
  dialog: ReactNode
  reasonField: ReactNode
  onReason?: () => void
  refit?: WorkspaceCommand
  recutActions: WorkspaceCommand[]
  guideDetails: () => void
  recutGuides: (source: CharacterTasksView) => void
  stopCut?: WorkspaceCommand
  newCut: () => void
}

/** The 모형 candidate (the result picture with the model drawn over it) laid over the canvas at its size. */
function ModelCandidate({ src, at, opacity }: { src: string; at: CanvasAt; opacity: number }): React.JSX.Element {
  return (
    <div className="wa-candidate" aria-label="모형 후보" style={{ width: at.width * at.zoom, height: at.height * at.zoom, opacity: opacity / 100, transform: at.flip ? 'scaleX(-1)' : undefined }}>
      <img src={src} alt="" draggable={false} style={{ left: 0, top: 0, width: '100%', height: '100%' }} />
    </div>
  )
}

export function usePoseWork(p: {
  root: string
  assetId: string
  /** On the 관절 or 자세 확인 place (the work runs only there). */
  active: boolean
  /** The 마네킹 and the AI 모형 fit on the second line (the 관절 place and the first fit; 자세 확인 has its part tools). */
  tools: boolean
  /**
   * The 관절 and 부위 worked out again by themselves (the 관절 place: a joint moved, a 모형 taken). On 자세 확인 the
   * person's 부위 edits could be cut away, so there it waits for 「관절과 부위 계산」.
   */
  autoCalc: boolean
  tasks: CharacterTasksView | null
  list: MotionList | null
  runs: RunView[]
  runChoice: ReturnType<typeof useRunChoice>
  busy: string | null
  setBusy: (busy: string | null) => void
  setNote: (text: string) => void
  /** Read the character again; `editor`: the stage drafts changed under the open editor, which opens them again. */
  reload: (editor: boolean) => Promise<unknown>
  reading: boolean
  mapped: boolean
  /** On the 모형 place: the first 모형 is put down by itself. */
  modelPlace: boolean
  onModel: () => void
  onBody: (id: string) => void
  onJoints: () => void
  confirm: (note?: { reason: string; checks: string[] }) => Promise<void>
}): PoseWork {
  const { root, assetId, tasks, active, busy, setBusy, setNote, runChoice } = p
  const target = { root, assetId, taskId: 'pose' as const }
  const pose = tasks?.pose ?? null
  const poseTask = tasks?.tasks.find(({ id }) => id === 'pose') ?? null
  const stage = (id: string) => tasks?.stages.find(({ def }) => def.id === id)
  const draftKey = ['mannequin', '05-joints', '06-parts'].map((id) => stage(id === 'mannequin' ? MANNEQUIN_STAGE : id)?.draft?.documentHash ?? '').join('|')

  // ── 마네킹: the plan the 모형 reads (its draft when there is one, else the confirmed 모형) ──
  const [bodies, setBodies] = useState<BodyPlanItem[] | null>(null)
  const [plan, setPlan] = useState<{ key: string; id: string; version: number; newer: number | null } | null>(null)
  const modelDraft = stage(MANNEQUIN_STAGE)?.draft?.documentHash ?? null
  useEffect(() => {
    if (!active || bodies) return
    let live = true
    void window.aixelMannequinLibrary.bodies(root).then((r) => { if (live && r.ok) setBodies(r.value.items) })
    return () => { live = false }
  }, [active, root, bodies])
  useEffect(() => {
    if (!active || !modelDraft) return
    let live = true
    void window.aixelMannequin.open({ root, assetId, stageId: MANNEQUIN_STAGE }).then((r) => {
      if (live && r.ok) setPlan({ key: modelDraft, id: r.value.plan.id, version: r.value.plan.version, newer: r.value.plan.newer })
    })
    return () => { live = false }
  }, [active, root, assetId, modelDraft])
  const fit = p.list?.pick?.fit ?? null
  const shownPlan = plan && plan.key === modelDraft ? plan
    : fit ? { id: fit.template, version: fit.templateVersion, newer: bodies?.find(({ id }) => id === fit.template)?.version ?? null } : null
  const newer = shownPlan?.newer && shownPlan.newer > shownPlan.version ? shownPlan.newer : null
  const rig = shownPlan ? rigForPlan(shownPlan.id) : null
  // The plans this rig can read: the built-in plan of a 두발 or 네발 rig, the character's own plan for 직접 구성.
  const fitting = (bodies ?? []).filter(({ id, version }) => version !== null && rig !== null && rigForPlan(id) === rig && (rig !== 'custom' || id === shownPlan?.id))
  const planLabel = shownPlan ? `${bodyPlan(shownPlan.id, shownPlan.version)?.label ?? bodies?.find(({ id }) => id === shownPlan.id)?.label ?? '몸 틀'} ${shownPlan.version}판` : null

  // ── AI 모형 맞추기 ──
  const [fitAsk, setFitAsk] = useState<{ words: string } | null>(null)
  const [opacity, setOpacity] = useState(70)
  const modelRuns = p.runs.filter((run) => run.target.stageId === MANNEQUIN_STAGE && run.task.kind !== 'blocks')
  // W82 I5: a 덩어리 request or its waiting candidate holds the automatic calculation (it would change the candidate's work).
  const blocksHold = useBlocksHold(root, assetId, p.runs, active)
  const modelRun = modelRuns.find((run) => run.state === 'queued' || run.state === 'running') ?? null
  const waiting = modelRuns.find((run) => run.state === 'done' && run.decision === 'waiting') ?? null
  // The newest 모형 run stopped without a result: said until the person asks again or closes it.
  const [seenFailure, setSeenFailure] = useState<string | null>(null)
  const newest = modelRuns.reduce<RunView | null>((a, b) => !a || b.number > a.number ? b : a, null)
  const runFailed = newest && newest.state === 'failed' && newest.runId !== seenFailure ? newest : null
  const candidate = useRunReview(waiting?.runId ?? null, draftKey)
  const result = waiting && !candidate.reading ? candidate.result : null

  // ── 부위 다시 계산: whenever the 모형 or the 관절 changed, once per draft state ──
  // A finished calculation is tied to the drafts read after it (it saves the 관절 itself), so it is not asked again for
  // the same state: `done`, `kept` (the person answered 「취소」) and `failed` hold until the 모형 or the 관절 change or the
  // person presses 「다시 계산」. Key null: the drafts after it are being read; it is running until then.
  type Calc = { key: string | null; state: 'running' | 'done' | 'kept' } | { key: string | null; state: 'failed'; text: string }
  const [calc, setCalc] = useState<Calc | null>(null)
  useEffect(() => {
    if (calc && calc.state !== 'running' && calc.key === null) setCalc({ ...calc, key: draftKey })
  }, [calc, draftKey])
  const [guideOpen, setGuideOpen] = useState(false)
  useEffect(() => { if (!active) setGuideOpen(false) }, [active])
  const [lastCut, setLastCut] = useState<GuideComparison | null>(null)
  const guideStuck = pose?.guidesChanged || pose?.guideStatus === '멈춤' || pose?.guideStatus === '자르지 못함'
  const needCalc = pose?.status === 'calculate' && !pose.recut && !pose.upstream?.asking && !guideStuck && !modelRun && !waiting && !blocksHold
  const calculate = async (decision?: PoseRecutDecision, request?: { guideHash?: string | null; newCut?: true }, source = tasks): Promise<void> => {
    if (busy || calc?.state === 'running') return
    setCalc({ key: null, state: 'running' })
    // Changed under it (an edit meanwhile): worked out again on the new drafts, not a failure.
    let showResult = false
    let after: Calc | null = { key: null, state: decision?.kind === 'cancel' ? 'kept' : 'done' }
    try {
      const r = await window.aixelStages.preparePose(target, { kind: 'calculate', ...request, ...(decision && { decision }) })
      if (!r.ok) after = CHANGED.test(r.error) ? null : { key: null, state: 'failed', text: r.error }
      else {
        if (r.message) setNote(r.message)
        if (p.mapped && source && request?.guideHash !== undefined && decision?.kind !== 'cancel') {
          setLastCut(guideResult(source, r.view))
          showResult = true
        }
        if (p.mapped && !decision && !request) p.onJoints()
      }
    } catch (e) {
      after = { key: null, state: 'failed', text: messageOf(e) }
    }
    await p.reload(true).catch(() => undefined)
    setCalc(after)
    if (showResult) setGuideOpen(true)
  }
  useEffect(() => {
    if (!active || !p.autoCalc || !needCalc || busy || p.reading || calc?.state === 'running' || calc?.key === null || calc?.key === draftKey) return
    const timer = setTimeout(() => { void calculate() }, 400)
    return () => clearTimeout(timer)
  }, [active, p.autoCalc, needCalc, busy, p.reading, calc, draftKey])

  // A failed request, take or 몸 틀 판 (the state, over the 요청 and 후보 lines that hide the note), until the next try.
  const [failed, setFailed] = useState<string | null>(null)
  const job = async (words: string, work: () => Promise<string | null>, fail = '실패'): Promise<void> => {
    if (busy) return
    setBusy(words)
    setFailed(null)
    try {
      const said = await work()
      if (said) setNote(said)
    } catch (e) {
      setFailed(`${fail} · ${messageOf(e)}`)
    } finally {
      setBusy(null)
    }
  }
  const takePlan = () => job('새 몸 틀 판 받는 중', async () => {
    const model = await prepareModelDraft({ root, assetId }, !poseTask)
    if (!model.ok) throw new Error(model.error)
    const r = await window.aixelMannequin.act({ root, assetId, stageId: MANNEQUIN_STAGE }, { type: 'takePlan', hash: model.stage.draft!.documentHash })
    if (!r.ok) throw new Error(r.error)
    await p.reload(true)
    return `몸 틀 ${r.value.plan.version}판 받음`
  }, '새 판 받기 실패')
  const sendFit = () => job('모형 맞추기 보내는 중', async () => {
    const r = await sendAiFit({ root, assetId }, runChoice.choice, fitAsk?.words, !poseTask)
    if (!r.ok) throw new Error(r.error)
    setFitAsk(null)
    await p.reload(false)
    return r.message
  }, '모형 맞추기 요청 실패')
  const take = () => job('받는 중', async () => {
    if (!waiting || !result || candidate.picks === null) return null
    const r = await window.aixelRuns.acceptRun({ runId: waiting.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: candidate.picks, destination: 'cells' })
    if (!r.ok) throw new Error(r.error)
    await p.reload(true)
    return '모형 후보를 받음 · 관절과 부위 다시 계산'
  }, '받기 실패')
  const discard = () => job('버리는 중', async () => {
    if (!waiting) return null
    const r = await window.aixelRuns.discardRun(waiting.runId)
    if (!r.ok) throw new Error(r.error)
    return '모형 후보를 버림'
  }, '버리기 실패')
  const decide = (kind: PoseRecutDecision['kind']) => {
    if (!pose?.recut || busy) return
    setGuideOpen(false)
    void calculate({ kind, sourceHash: pose.recut.sourceHash }, guideStuck ? { guideHash: pose.guideHash } : undefined)
  }
  const upstream = (choice: 'keep' | 'previous' | 'fresh') => job('새 손질 판 쓰는 중', async () => {
    if (!pose?.upstream) return null
    const r = await window.aixelStages.preparePose(target, { kind: 'upstream', choice, sourceHash: pose.upstream.sourceHash })
    if (!r.ok) throw new Error(r.error)
    await p.reload(true)
    return r.message ?? null
  }, '새 손질 판 쓰기 실패')

  // ── 모형만 확정 (W132) ──
  const modelStage = stage(MANNEQUIN_STAGE)
  const hasParts = !!stage('06-parts')?.versions.length
  const needsModel = p.modelPlace && !busy && !p.reading && (!poseTask || pose?.status === 'fit') && !!modelStage && !modelStage.draft &&
    !modelStage.versions.length && !!stage('04-touch')?.versions.length
  const placed = useRef(false)
  useEffect(() => {
    if (!needsModel || placed.current) return
    placed.current = true
    void job('모형 맞추는 중', async () => {
      const r = await prepareModelDraft({ root, assetId }, !poseTask)
      if (!r.ok) throw new Error(r.error)
      await p.reload(false)
      return null
    }, '모형 맞추기 실패')
  }, [needsModel])
  const [modelReason, setModelReason] = useState('')
  const askModel = modelStage?.confirmReason
  const calculating = calc?.state === 'running' ? '관절과 부위 다시 계산 중' : null
  const confirmModel: WorkspaceCommand | null = p.modelPlace && modelStage?.draft && !modelStage.draft.matchesLatest && !hasParts ? {
    id: 'confirm-model', label: '모형만 확정',
    disabledWhy: busy ?? calculating ?? (p.reading ? '모형 읽는 중' : modelStage.confirmWhy ?? (askModel && !modelReason.trim() ? '확정 까닭 먼저' : null)),
    run: () => void job('모형 확정 중', async () => {
      const r = await window.aixelStages.confirmStage({ root, assetId, stageId: MANNEQUIN_STAGE }, modelStage.draft!.documentHash,
        askModel ? { reason: modelReason.trim(), checks: askModel.checks } : undefined)
      if (!r.ok) throw new Error(r.error)
      setModelReason('')
      await p.reload(true)
      return '모형을 확정함 · 관절과 부위 없이 방향 그림과 동작을 만들 수 있음'
    }, '모형 확정 실패')
  } : null

  // ── 확정 ──
  const [reason, setReason] = useState('')
  const [reasonFor, setReasonFor] = useState<string | null>(null)
  const [refitSource, setRefitSource] = useState<string | null>(null)
  const reasonOpen = reasonFor !== null && reasonFor === poseTask?.confirmHash
  const reasonInput = useRef<HTMLInputElement>(null)
  const openReason = (): void => {
    if (reasonOpen) return reasonInput.current?.focus()
    setReason('')
    setReasonFor(poseTask?.confirmHash ?? null)
  }
  const reasonField = <input ref={reasonInput} className="ws-input" aria-label="확정 까닭" placeholder="그대로 확정하는 까닭" maxLength={200}
    autoFocus={p.mapped} value={reason} onChange={(e) => setReason(e.target.value)} />
  const refit: WorkspaceCommand | undefined = p.mapped && pose?.upstream?.asking ? {
    id: 'body-refit', label: '몸 다시 맞추기', disabledWhy: busy, run: () => setRefitSource(pose.upstream!.sourceHash)
  } : undefined
  const asIs: WorkspaceCommand = { id: 'as-is', label: '처음 모형 그대로 쓰기', disabledWhy: busy ?? (pose?.status !== 'fit' ? '모형을 이미 맞춤' : null),
    run: () => void job('관절과 부위 계산 중', async () => {
      const r = await calculateWithInitialModel({ root, assetId })
      if (!r.ok) throw new Error(r.error)
      await p.reload(true)
      if (p.mapped) p.onJoints()
      return r.message ?? '처음 모형으로 관절과 부위를 계산함'
    }) }
  const fitButton = () => { setFailed(null); setFitAsk({ words: '' }) }
  const modelWhy = busy ?? (modelRun || waiting ? '모형 맞추기 결과 먼저 확인' : blocksHold ? '덩어리 결과 먼저 확인' : null)
  const openModel = () => void job('모형 여는 중', async () => {
    const result = await prepareModelDraft({ root, assetId }, !poseTask)
    if (!result.ok) throw new Error(result.error)
    p.onModel()
    return null
  }, '모형 열기 실패')
  const fitMethods = <>
    <button type="button" className="ws-btn" disabled={!!modelWhy} title={modelWhy ?? undefined}
      onClick={openModel}>모형 맞추기</button>
    <RunButton pick={runChoice} className="ws-btn" label="AI로 모형 맞추기" disabled={!!modelWhy}
      title={modelWhy ?? undefined} onClick={fitButton} />
  </>
  const modelMenu: WorkspaceCommand[] = [
    ...(poseTask ? [{ ...asIs, disabledWhy: modelWhy ?? asIs.disabledWhy }] : []),
    ...(planLabel ? [{ id: 'body-plan', label: planLabel, run: () => undefined, disabledWhy: '모형에서 쓰는 몸 틀' }] : []),
    ...(newer ? [{ id: 'take-plan', label: `새 판 받기 · ${newer}판`, disabledWhy: modelWhy, run: () => void takePlan() }] : []),
    ...(shownPlan ? [{ id: 'open-plan', label: '몸 틀 열기', run: () => p.onBody(shownPlan.id) }] : [])
  ]
  const askReason = !!pose?.confirmReason
  const canConfirm = !!poseTask?.confirmHash && !poseTask.confirmWhy
  const confirmed = pose?.status === 'confirmed'
  // After 확정: motions still built on the 관절 and 부위 before it: a confirmed motion by the 판 it was confirmed on (a
  // draft made again on the new 판 does not change it), else its draft; the 방향 motions too.
  const stale = confirmed ? (p.list?.motions ?? []).filter(({ upstreamChanged, confirmedOnOld, version }) => version === null ? upstreamChanged : !!confirmedOnOld) : []
  const checks: WorkspaceCheck[] = stale.map((m) => ({ id: `stale-${m.stageId}`, level: 'warn', label: `옛 관절을 쓰는 동작 · ${m.name}${m.direction ? ` · ${m.direction.dir}` : ''}`, where: m.version ? `${m.version}판` : '작업본' }))

  const calcFailed = calc?.state === 'failed' && calc.key === draftKey ? calc.text : null
  const recut = pose?.recut ? recutWords(pose.recut) : null
  const recutActions: WorkspaceCommand[] = recut?.buttons.slice(1).map(({ kind, label }) => ({
    id: `recut-${kind}`, label, disabledWhy: busy ?? (calc?.state === 'running' ? '관절과 부위 다시 계산 중' : null), run: () => decide(kind)
  })) ?? []
  const fitFields = <input className="ws-input wa-ask" aria-label="맞출 곳" placeholder="맞출 곳(비우면 검사에 걸린 곳)" maxLength={300}
    autoFocus value={fitAsk?.words ?? ''} onChange={(e) => setFitAsk({ words: e.target.value })} />
  const dialog = p.mapped && active && guideOpen && tasks && poseTask && pose
    ? <GuideReview view={tasks} task={poseTask} pose={pose} runs={p.runs} last={lastCut} busy={!!busy || calc?.state === 'running'}
        decide={decide} close={() => setGuideOpen(false)} />
    : p.mapped && fitAsk ? <div className="bk-pop" role="dialog" aria-label="AI 모형 맞추기">
    <div className="bk-sec-title">AI 모형 맞추기</div>
    {fitFields}
    <p className="hint">6분 이상 · 모형 후보를 겹쳐 보고 받을 수 있습니다.</p>
    {failed && <p role="alert">{failed}</p>}
    <div className="bk-pop-foot">
      <button type="button" className="ws-btn" disabled={!!busy} onClick={() => setFitAsk(null)}>그만두기</button>
      <RunButton pick={runChoice} label="모형 맞추기 요청" disabled={!!(busy ?? runChoice.why)} onClick={() => void sendFit()} />
    </div>
  </div> : p.mapped && refitSource ? <BasisRefit root={root} assetId={assetId} sourceHash={refitSource}
    close={() => setRefitSource(null)} allowPrevious onAccepted={() => { setRefitSource(null); void p.reload(true) }} /> : null
  let bar: ReactNode
  let next: WorkspaceCommand | null = null
  let state: string | null = null
  let live = true
  if (fitAsk) {
    bar = p.mapped ? null : <>
      <span className="wa-bar-text">AI 모형 맞추기</span>
      {fitFields}
      <button type="button" className="ws-btn" onClick={() => setFitAsk(null)}>그만두기</button>
    </>
    next = p.mapped ? { id: 'fit', label: '모형 맞추기 요청', run: () => undefined, disabledWhy: '요청 창에서 확인', pending: true } : { id: 'fit', ai: runChoice, aiTask: 'redo', label: '모형 맞추기 요청', run: () => void sendFit(), disabledWhy: busy ?? runChoice.why }
    state = failed ?? '모형 맞추기 요청'
  } else if (waiting) {
    bar = <>
      <span className="wa-bar-text">모형 후보</span>
      <OpacityControl label="후보" value={opacity} onChange={setOpacity} />
      <button type="button" className="ws-btn" disabled={!!busy} onClick={() => void discard()}>버리기</button>
    </>
    next = { id: 'take', label: '받기', run: () => void take(), disabledWhy: !result ? (candidate.error ?? '후보 읽는 중') : busy }
    state = failed ?? (candidate.error ? `후보 읽기 실패 · ${candidate.error}` : '모형 후보 겹쳐 봄')
  } else {
    bar = <>
      {!p.mapped && p.tools && planLabel ? <select className="ws-input wa-mannequin" aria-label="마네킹" value={shownPlan!.id} onChange={() => undefined}>
        {/* The plans this rig reads; another plan would cut other parts, so only the 모형's own is picked. */}
        {[{ id: shownPlan!.id, label: planLabel }, ...fitting.filter(({ id }) => id !== shownPlan!.id).map(({ id, confirmed, label }) => ({ id, label: confirmed?.label ?? label }))]
          .map((item) => <option key={item.id} value={item.id} disabled={item.id !== shownPlan!.id}>마네킹 · {item.label}</option>)}
      </select> : null}
      {!p.mapped && p.tools && newer ? <button type="button" className="ws-btn" disabled={!!busy || !!modelRun} onClick={() => void takePlan()}>새 판 받기 · {newer}판</button> : null}
      {!p.mapped && p.tools ? <button type="button" className="ws-btn" disabled={!!modelRun} onClick={() => { setFailed(null); setFitAsk({ words: '' }) }}>AI로 모형 맞추기</button> : null}
      {runFailed && !modelRun ? <button type="button" className="ws-btn" onClick={() => setSeenFailure(runFailed.runId)}>실패 닫기</button> : null}
      {!p.mapped && recut ? <>
        <span className="wa-sep" aria-hidden="true" />
        <span className="wa-bar-text">{recut.title}</span>
        {recut.buttons.map(({ kind, label }) => <button key={kind} type="button" className="ws-btn" disabled={!!busy || calc?.state === 'running'} onClick={() => decide(kind)}>{label}</button>)}
      </> : null}
      {pose?.upstream?.asking ? !p.mapped && <>
        <span className="wa-sep" aria-hidden="true" />
        <span className="wa-bar-text">새 손질 {pose.upstream.latest.version}판</span>
        <button type="button" className="ws-btn" disabled={!!busy} onClick={() => void upstream('keep')}>새 판 쓰기 · 편집 유지</button>
        <button type="button" className="ws-btn" disabled={!!busy} onClick={() => void upstream('previous')}>이전 판 그대로</button>
        <button type="button" className="ws-btn" disabled={!!busy} onClick={() => void upstream('fresh')}>처음부터 다시</button>
      </> : pose?.upstream ? <span className="wa-bar-text">픽셀 손질 {pose.upstream.used.version}판 기준 · 최신 아님</span> : null}
      {!p.mapped && askReason && canConfirm ? reasonField : null}
      {confirmModel && askModel ? <input className="ws-input" aria-label="모형 확정 까닭" placeholder="그대로 확정하는 까닭" title={askModel.text} maxLength={200}
        value={modelReason} onChange={(e) => setModelReason(e.target.value)} /> : null}
    </>
    if (modelRun) {
      state = modelRun.state === 'queued' ? 'AI 대기 중' : 'AI가 모형 맞추는 중'
      next = { id: 'stop', label: '멈추기', disabledWhy: busy, run: () => void job('멈추는 중', async () => {
        const result = await window.aixelRuns.cancelRun(modelRun.runId)
        if (!result.ok) throw new Error(result.error)
        return result.message
      }, '멈추기 실패') }
    } else if (runFailed) {
      state = `모형 맞추기 실패 · ${runFailed.failure?.reason ?? 'AI가 결과 없이 멈춤'}`
      next = { id: 'fit', label: '다시 요청', disabledWhy: busy, run: () => { setSeenFailure(runFailed.runId); setFitAsk({ words: '' }) } }
    } else if (calc?.state === 'running') {
      state = '관절과 부위 다시 계산 중'
      next = { id: 'confirm', label: '자세 확정', run: () => undefined, disabledWhy: state }
    } else if (calcFailed && !guideStuck) {
      state = `다시 계산 실패 · ${calcFailed}`
      next = { id: 'calc', label: '다시 계산', run: () => void calculate(), disabledWhy: busy }
    } else if (recut && pose?.recut) {
      state = `${recut.title} · ${recut.text}`
      // As on the pose task: its first answer leads (it never cuts the person's edits away); the others are on the bar.
      const first = recut.buttons[0]
      next = { id: `recut-${first.kind}`, label: first.label, run: () => decide(first.kind), disabledWhy: busy }
    } else if (pose?.upstream?.asking) {
      state = `새 손질 ${pose.upstream.latest.version}판 · 쓸 방법 고르기`
    } else if (guideStuck) {
      state = calcFailed ?? (pose?.guideError ? `부위 자르지 못함 · ${pose.guideError}` : `울타리 · ${pose?.guideStatus ?? '바뀜'}`)
      next = p.mapped && pose
        ? { id: 'recut-guides', label: '울타리로 다시 자르기',
          run: () => void calculate(undefined, { guideHash: pose.guideHash ?? null }),
          disabledWhy: busy ?? (pose.guideStatus === '멈춤' ? '울타리 고치기 먼저' : null) }
        : { id: 'calc', label: '다시 계산', run: () => void calculate(), disabledWhy: busy }
    } else if (needCalc && calc?.state === 'kept' && calc.key === draftKey) {
      state = '부위 그대로 둠 · 관절과 맞지 않음'
      next = { id: 'calc', label: '다시 계산', run: () => void calculate(), disabledWhy: busy }
    } else if (needCalc && !p.autoCalc) {
      state = poseTask?.confirmWhy ?? '관절과 부위 계산 필요'
      next = { id: 'calc', label: '관절과 부위 계산', run: () => void calculate(), disabledWhy: busy ?? (p.reading ? '자세 읽는 중' : null) }
    } else if (needCalc) {
      state = '관절과 부위 다시 계산 중'
      next = { id: 'confirm', label: '자세 확정', run: () => undefined, disabledWhy: state }
    } else if (pose?.status === 'fit') {
      // 첫 맞춤: the 모형 the app first put down, fitted by the AI (above) or used as it is.
      state = '모형 맞추기 전'
      next = asIs
    } else if (canConfirm) {
      live = false
      state = p.mapped ? '관절과 부위 계산됨' : '자세 확정 전 · 관절과 부위 계산됨'
      next = { id: 'confirm', label: '자세 확정', disabledWhy: busy ?? (p.reading ? '자세 읽는 중' : askReason && (!p.mapped || reasonOpen) && !reason.trim() ? '확정 까닭 먼저' : null),
        run: () => {
          if (p.mapped && askReason && !reasonOpen) return openReason()
          void p.confirm(askReason ? { reason: reason.trim(), checks: pose!.confirmReason!.checks } : undefined)
        } }
    } else if (confirmed) {
      // The motions on the old 관절 stay said over the last note.
      live = stale.length > 0
      state = stale.length ? `자세 확정 · 옛 관절 쓰는 동작 ${stale.length}` : null
    } else {
      live = false
      state = poseTask?.confirmWhy ?? null
      next = { id: 'confirm', label: '자세 확정', run: () => undefined, disabledWhy: poseTask?.confirmWhy ?? '확정할 것 없음' }
    }
  }
  // A failed request or take is said over the line's own state until the next try.
  if (failed && !fitAsk && !waiting) {
    state = failed
    live = true
  }
  const overlay = waiting && result?.afterPreview ? (at: CanvasAt) => <ModelCandidate src={result.afterPreview!} at={at} opacity={opacity} /> : undefined
  const guide = modelStage?.model?.guide
  const fitted = guide ? (at: CanvasAt) => <button type="button" className="wa-candidate wa-fitted" aria-label="맞춘 모형" disabled={!!modelWhy}
    title="눌러서 끌어 고치기" style={{ width: at.width * at.zoom, height: at.height * at.zoom }} onPointerDown={(e) => e.stopPropagation()} onClick={openModel}>
    <img src={guide} alt="" draggable={false} style={{ left: 0, top: 0, width: '100%', height: '100%' }} />
  </button> : undefined
  const modelState = failed ?? busy ?? calculating ?? (calcFailed ? `관절과 부위 계산 실패 · ${calcFailed}`
    : confirmModel ? askModel?.text ?? '모형을 그림에 맞춤 · 확정 전' : '모형 확정')
  return { bar, next, state, live, overlay, fitted, confirmModel, modelState, checks, modelMenu, modelMethods: fitMethods, dialog, refit, recutActions,
    onReason: askReason && canConfirm && !busy ? openReason : undefined,
    reasonField: reasonOpen && askReason && canConfirm ? reasonField : null,
    guideDetails: () => setGuideOpen(true),
    recutGuides: (source) => void calculate(undefined, { guideHash: source.pose?.guideHash ?? null }, source),
    stopCut: calc?.state === 'running' ? { id: 'stop-cut', label: '자르기 그만두기',
      run: () => void window.aixelStages.cancelPoseCut(target).catch((error) => setNote(messageOf(error))) } : undefined,
    newCut: () => void calculate(undefined, { newCut: true }) }
}
