/**
 * W81 joint: the pose's own work on the character work screen (관절 and 자세 확인 places), so nothing goes to the old pose
 * task screen. The 마네킹 (the body plan the 모형 reads, and 「새 판 받기」), an AI 모형 fit asked on the second line and its
 * candidate over the canvas, the 관절 and 부위 worked out again whenever the 모형 or the 관절 change, the 다시 자르기 and
 * 새 손질 판 questions, 「자세 확정」, and after it the motions still built on the old 관절.
 */
import { useEffect, useState, type ReactNode } from 'react'
import type { CharacterTasksView, PoseRecutDecision } from '../../../shared/characterTasks'
import { bodyPlan, rigForPlan } from '../../../shared/bodyPlan'
import { MANNEQUIN_STAGE } from '../../../shared/mannequin'
import type { BodyPlanItem } from '../../../shared/mannequinLibrary'
import type { MotionList } from '../../../shared/motions'
import { RUN_TOOL_LABELS, type RunView } from '../../../shared/runs'
import { OpacityControl } from '../../common/OpacityControl'
import type { useRunChoice } from '../../common/RunChoice'
import { calculateWithInitialModel, prepareModelDraft, sendAiFit } from '../../stage/tasks/PoseFirst'
import { recutWords } from '../../stage/tasks/PoseTask'
import { useRunReview } from '../../stage/useRunReview'
import type { WorkspaceCheck, WorkspaceCommand } from '../contract'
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
  checks: WorkspaceCheck[]
}

/** The 모형 candidate (the result picture with the model drawn over it) laid over the canvas at its size. */
function ModelCandidate({ src, at, opacity }: { src: string; at: CanvasAt; opacity: number }): React.JSX.Element {
  return (
    <div className="wa-candidate" aria-label="모형 후보" style={{ width: at.width * at.zoom, height: at.height * at.zoom, opacity: opacity / 100 }}>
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
  const modelRuns = p.runs.filter((run) => run.target.stageId === MANNEQUIN_STAGE)
  const modelRun = modelRuns.find((run) => run.state === 'queued' || run.state === 'running') ?? null
  const waiting = modelRuns.find((run) => run.state === 'done' && run.decision === 'waiting') ?? null
  const candidate = useRunReview(waiting?.runId ?? null, draftKey)
  const result = waiting && !candidate.reading ? candidate.result : null

  // ── 부위 다시 계산: whenever the 모형 or the 관절 changed, once per draft state ──
  // `kept`: the person answered 「취소」 to the 다시 자르기 question; not worked out again until something changes.
  const [calc, setCalc] = useState<{ key: string; state: 'running' | 'kept' } | { key: string; state: 'failed'; text: string } | null>(null)
  const guideStuck = pose?.guidesChanged || pose?.guideStatus === '멈춤' || pose?.guideStatus === '자르지 못함'
  const needCalc = pose?.status === 'calculate' && !pose.recut && !pose.upstream?.asking && !guideStuck && !modelRun && !waiting
  const calculate = async (decision?: PoseRecutDecision): Promise<void> => {
    const key = draftKey
    setCalc({ key, state: 'running' })
    try {
      const r = await window.aixelStages.preparePose(target, { kind: 'calculate', ...(decision && { decision }) })
      if (!r.ok) {
        setCalc(CHANGED.test(r.error) ? null : { key, state: 'failed', text: r.error })
        return
      }
      setCalc(decision?.kind === 'cancel' ? { key, state: 'kept' } : null)
      if (r.message) setNote(r.message)
    } catch (e) {
      setCalc({ key, state: 'failed', text: messageOf(e) })
    } finally {
      await p.reload(true)
    }
  }
  useEffect(() => {
    if (!active || !p.autoCalc || !needCalc || busy || p.reading || calc?.state === 'running' || calc?.key === draftKey) return
    const timer = setTimeout(() => { void calculate() }, 400)
    return () => clearTimeout(timer)
  }, [active, needCalc, busy, p.reading, calc, draftKey])

  const job = async (words: string, work: () => Promise<string | null>): Promise<void> => {
    if (busy) return
    setBusy(words)
    try {
      const said = await work()
      if (said) setNote(said)
    } catch (e) {
      setNote(messageOf(e))
    } finally {
      setBusy(null)
    }
  }
  const takePlan = () => job('새 몸 틀 판 받는 중', async () => {
    const model = await prepareModelDraft({ root, assetId })
    if (!model.ok) throw new Error(model.error)
    const r = await window.aixelMannequin.act({ root, assetId, stageId: MANNEQUIN_STAGE }, { type: 'takePlan', hash: model.stage.draft!.documentHash })
    if (!r.ok) throw new Error(r.error)
    await p.reload(true)
    return `몸 틀 ${r.value.plan.version}판 받음`
  })
  const sendFit = () => job('모형 맞추기 보내는 중', async () => {
    // The app's AI runs say their effort: medium unless picked.
    const r = await sendAiFit({ root, assetId }, { ...runChoice.choice, effort: runChoice.choice.effort ?? 'medium' }, fitAsk?.words)
    if (!r.ok) throw new Error(r.error)
    setFitAsk(null)
    await p.reload(false)
    return r.message
  })
  const take = () => job('받는 중', async () => {
    if (!waiting || !result || candidate.picks === null) return null
    const r = await window.aixelRuns.acceptRun({ runId: waiting.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: candidate.picks, destination: 'cells' })
    if (!r.ok) throw new Error(r.error)
    await p.reload(true)
    return '모형 후보를 받음 · 관절과 부위 다시 계산'
  })
  const discard = () => job('버리는 중', async () => {
    if (!waiting) return null
    const r = await window.aixelRuns.discardRun(waiting.runId)
    if (!r.ok) throw new Error(r.error)
    return '모형 후보를 버림'
  })
  const decide = (kind: PoseRecutDecision['kind']) => {
    if (!pose?.recut || busy) return
    void calculate({ kind, sourceHash: pose.recut.sourceHash })
  }
  const upstream = (choice: 'keep' | 'previous' | 'fresh') => job('새 손질 판 쓰는 중', async () => {
    if (!pose?.upstream) return null
    const r = await window.aixelStages.preparePose(target, { kind: 'upstream', choice, sourceHash: pose.upstream.sourceHash })
    if (!r.ok) throw new Error(r.error)
    await p.reload(true)
    return r.message ?? null
  })

  // ── 확정 ──
  const [reason, setReason] = useState('')
  const askReason = !!pose?.confirmReason
  const canConfirm = !!poseTask?.confirmHash && !poseTask.confirmWhy
  const confirmed = pose?.status === 'confirmed'
  // After 확정: motions still built on the 관절 and 부위 before it (their source is older than the newest 부위 판).
  const stale = confirmed ? (p.list?.motions ?? []).filter(({ upstreamChanged, direction }) => upstreamChanged && !direction) : []
  const checks: WorkspaceCheck[] = stale.map((m) => ({ id: `stale-${m.stageId}`, level: 'warn', label: `옛 관절을 쓰는 동작 · ${m.name}`, where: m.version ? `${m.version}판` : '작업본' }))

  const calcFailed = calc?.state === 'failed' && calc.key === draftKey ? calc.text : null
  const recut = pose?.recut ? recutWords(pose.recut) : null
  const tool = <select className="ws-input" aria-label="맞출 AI" value={runChoice.choice.tool} onChange={(e) => {
    const next = runChoice.tools.find((x) => x === e.target.value)
    if (next) runChoice.setTool(next)
  }}>{runChoice.tools.map((t) => <option key={t} value={t}>{RUN_TOOL_LABELS[t]}</option>)}</select>

  let bar: ReactNode
  let next: WorkspaceCommand | null = null
  let state: string | null = null
  let live = true
  if (fitAsk) {
    bar = <>
      <span className="wa-bar-text">AI 모형 맞추기</span>
      <input className="ws-input wa-ask" aria-label="맞출 곳" placeholder="맞출 곳(비우면 검사에 걸린 곳)" maxLength={300} autoFocus value={fitAsk.words}
        onChange={(e) => setFitAsk({ words: e.target.value })} />
      {tool}
      <button type="button" className="ws-btn" onClick={() => setFitAsk(null)}>그만두기</button>
    </>
    next = { id: 'fit', label: '모형 맞추기 요청', run: () => void sendFit(), disabledWhy: busy ?? runChoice.why }
    state = '모형 맞추기 요청'
  } else if (waiting) {
    bar = <>
      <span className="wa-bar-text">모형 후보</span>
      <OpacityControl label="후보" value={opacity} onChange={setOpacity} />
      <button type="button" className="ws-btn" disabled={!!busy} onClick={() => void discard()}>버리기</button>
    </>
    next = { id: 'take', label: '받기', run: () => void take(), disabledWhy: !result ? (candidate.error ?? '후보 읽는 중') : busy }
    state = '모형 후보 겹쳐 봄'
  } else {
    bar = <>
      {p.tools && planLabel ? <select className="ws-input wa-mannequin" aria-label="마네킹" value={shownPlan!.id} onChange={() => undefined}>
        {/* The plans this rig reads; another plan would cut other parts, so only the 모형's own is picked. */}
        {[{ id: shownPlan!.id, label: planLabel }, ...fitting.filter(({ id }) => id !== shownPlan!.id).map(({ id, confirmed, label }) => ({ id, label: confirmed?.label ?? label }))]
          .map((item) => <option key={item.id} value={item.id} disabled={item.id !== shownPlan!.id}>마네킹 · {item.label}</option>)}
      </select> : null}
      {p.tools && newer ? <button type="button" className="ws-btn" disabled={!!busy || !!modelRun} onClick={() => void takePlan()}>새 판 받기 · {newer}판</button> : null}
      {p.tools ? <button type="button" className="ws-btn" disabled={!!modelRun} onClick={() => setFitAsk({ words: '' })}>AI에게 모형 맞추기</button> : null}
      {recut ? <>
        <span className="wa-sep" aria-hidden="true" />
        <span className="wa-bar-text">{recut.title}</span>
        {recut.buttons.map(({ kind, label }) => <button key={kind} type="button" className="ws-btn" disabled={!!busy || calc?.state === 'running'} onClick={() => decide(kind)}>{label}</button>)}
      </> : null}
      {pose?.upstream?.asking ? <>
        <span className="wa-sep" aria-hidden="true" />
        <span className="wa-bar-text">새 손질 {pose.upstream.latest.version}판</span>
        <button type="button" className="ws-btn" disabled={!!busy} onClick={() => void upstream('keep')}>새 판 쓰기 · 편집 유지</button>
        <button type="button" className="ws-btn" disabled={!!busy} onClick={() => void upstream('previous')}>이전 판 그대로</button>
        <button type="button" className="ws-btn" disabled={!!busy} onClick={() => void upstream('fresh')}>처음부터 다시</button>
      </> : null}
      {askReason && canConfirm ? <input className="ws-input" aria-label="확정 까닭" placeholder="그대로 확정하는 까닭" maxLength={200}
        value={reason} onChange={(e) => setReason(e.target.value)} /> : null}
    </>
    if (modelRun) {
      state = modelRun.state === 'queued' ? 'AI 대기 중' : 'AI가 모형 맞추는 중'
      next = { id: 'take', label: '받기', run: () => undefined, disabledWhy: state }
    } else if (calc?.state === 'running') {
      state = '관절과 부위 다시 계산 중'
      next = { id: 'confirm', label: '자세 확정', run: () => undefined, disabledWhy: state }
    } else if (calcFailed) {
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
      state = pose?.guideError ? `부위 자르지 못함 · ${pose.guideError}` : `울타리 · ${pose?.guideStatus ?? '바뀜'}`
      next = { id: 'calc', label: '다시 계산', run: () => void calculate(), disabledWhy: busy }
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
      next = { id: 'as-is', label: '처음 모형 그대로 쓰기', disabledWhy: busy, run: () => void job('관절과 부위 계산 중', async () => {
        const r = await calculateWithInitialModel({ root, assetId })
        if (!r.ok) throw new Error(r.error)
        await p.reload(true)
        return r.message ?? '처음 모형으로 관절과 부위를 계산함'
      }) }
    } else if (canConfirm) {
      live = false
      state = `자세 확정 전 · 관절과 부위 계산됨`
      next = { id: 'confirm', label: '자세 확정', disabledWhy: busy ?? (p.reading ? '자세 읽는 중' : askReason && !reason.trim() ? '확정 까닭 먼저' : null),
        run: () => void p.confirm(askReason ? { reason: reason.trim(), checks: pose!.confirmReason!.checks } : undefined).then(() => setReason('')) }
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
  const overlay = waiting && result?.afterPreview ? (at: CanvasAt) => <ModelCandidate src={result.afterPreview!} at={at} opacity={opacity} /> : undefined
  return { bar, next, state, live, overlay, checks }
}
