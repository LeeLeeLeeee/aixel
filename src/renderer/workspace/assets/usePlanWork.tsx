/**
 * W99 k4 동작 ②안 on the work screen: an AI-planned motion's plan is edited in the cut row (time, 자세 글, 디딤, and the
 * selected cut's add · delete · order on the second line), its state is said in the one state place, and 「그림 만들기」
 * draws one sheet from it. Before the first drawing the plan is the timeline itself; after it, its rows join the
 * editor's cut row under the drawn cuts (the editor's own time edits are the plan's times).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { newPlanCutId, PLAN_FOOT_WORDS, PLAN_PIXEL_PHASE, planLength, planProblems, unverifiedFeature, type AiPlanCut, type AiPlanLimits, type PlanProblem } from '../../../shared/motionPlan'
import type { MotionView } from '../../../shared/motions'
import type { RunView, RunWorker } from '../../../shared/runs'
import type { StageTarget } from '../../../shared/stages'
import type { WorkspaceCheck, WorkspaceCommand } from '../contract'
import { planNoteChecks } from '../checkList'
import { WorkspaceTimeline } from '../timeline/WorkspaceTimeline'
import type { TimelineColumn, TimelineRow } from '../timeline/types'
import type { CanvasAt, CharacterSlots } from './types'

export const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')

/** The plan's limits from `resources/rules/motionPlan.json` (via preload); null with why when the file cannot be read. */
export function planLimits(): { limits: AiPlanLimits; generationLimit: number } | { error: string } {
  const file = window.aixelMotions.planRules
  if ('error' in file) return file
  try {
    const raw = JSON.parse(file.text) as Record<string, unknown>
    const keys = ['maxCuts', 'minMs', 'maxMs', 'maxPoseText'] as const
    if (typeof raw.generationLimit !== 'number' || !Number.isInteger(raw.generationLimit) || raw.generationLimit < 1 || keys.some((key) => typeof raw[key] !== 'number')) throw new Error()
    return { generationLimit: raw.generationLimit, limits: Object.fromEntries(keys.map((key) => [key, raw[key]])) as unknown as AiPlanLimits }
  } catch {
    return { error: '동작 계획 규칙 파일의 형식이 올바르지 않습니다.' }
  }
}

export const seconds = (ms: number): string => `${(ms / 1000).toFixed(2)}초`

export interface PlanWorkArgs {
  target: StageTarget | null
  view: MotionView | null
  /** The motion's run going on now, and the last one (a plan request that failed is asked again). */
  run: RunView | null
  last: RunView | null
  /** Why it is not known yet whether a drawn sheet is kept (`view` or the runs are being read), or null. */
  reading: string | null
  /** W144: the runs could not be read: nothing is drawn (and paid for) until they are read again. */
  runsFailed: { error: unknown; again: () => void } | null
  busy: string | null
  setBusy: (busy: string | null) => void
  setNote: (text: string) => void
  /** A plan saved: the last note (a refused time, an old failure) leaves the state place to the plan's state. */
  clearNote: () => void
  /** The AI picked to draw (and plan), or why none can be. */
  worker: () => RunWorker
  workerWhy: string | null
  onView: (view: MotionView) => void
  /** The draft's frames changed outside the editor (cuts added, deleted, moved, timed): open it again. */
  onFrames: () => void
  onRedraw?: (cutId: string, reason: string) => void
}

export interface PlanWork {
  planned: boolean
  generationLimit?: number
  /** Planned and not drawn yet (the first sheet is still to come or waiting to be taken). */
  firstDrawing: boolean
  /** Before the first drawing: the plan as the timeline, and the 기준 그림 with the selected cut's words over it. */
  timeline: React.ReactNode | null
  overlay: ((at: CanvasAt) => React.ReactNode) | undefined
  /** After it: the plan's rows under the editor's cuts (cells by cut id, which is the frame id). */
  rows: TimelineRow[]
  bar: React.ReactNode
  /** What the motion place's next button and state say for the plan, or null when the drawn draft's own flow goes on. */
  next: WorkspaceCommand | null
  state: string | null
  checks: WorkspaceCheck[]
  /** Cuts to draw again (plan changed or missing), for 「다시 그리기」. */
  redraw: string[]
  /**
   * The plan saves started so far, or null while one waits: a motion read begun before a save, or ending while one
   * waits, holds an older plan than the screen's.
   */
  saves: () => number | null
  saveError: string | null
  order: NonNullable<CharacterSlots['planOrder']>
}

const problemAt = (problems: PlanProblem[], cutId: string, field: PlanProblem['field']): string | null =>
  problems.find((p) => p.cutId === cutId && p.field === field)?.text ?? null

interface PlanSaves {
  current: Promise<void>
  locked: number
  seq: number
  frames: boolean
  pending: AiPlanCut[] | null
  error: string | null
}

export function usePlanWork(args: PlanWorkArgs): PlanWork {
  // The motion is not read again while a run goes on: its plan stays shown (read only) from the last reading.
  const [kept, setKept] = useState<MotionView | null>(null)
  useEffect(() => { if (args.view) setKept(args.view) }, [args.view])
  const a = { ...args, view: args.view ?? (kept && kept.stageId === args.target?.stageId ? kept : null) }
  const plan = a.view?.aiPlan ?? null
  const planning = a.run?.task.kind === 'motionPlan'
  const rules = useMemo(planLimits, [])
  const limits = 'limits' in rules ? rules.limits : null
  const [selected, setSelected] = useState<string | null>(null)
  // A save belongs to its motion even after the person switches away and back.
  const queues = useRef(new Map<string, PlanSaves>())
  const key = JSON.stringify([a.target?.root, a.target?.assetId, a.target?.stageId])
  const active = useRef(key)
  active.current = key
  if (!queues.current.has(key)) queues.current.set(key, { current: Promise.resolve(), locked: 0, seq: 0, frames: false, pending: null, error: null })
  const queue = queues.current.get(key)!
  const [, refresh] = useState(0)
  const cuts = queue.pending ?? plan?.cuts ?? []
  const planKey = JSON.stringify(cuts)
  const settled = a.view?.confirmedSame && !queue.pending
  const problems = limits && plan?.state === 'ready'
    ? planProblems(cuts, limits).filter(p => !settled || p.field !== 'poseText' || p.text !== '자세 글 없음')
    : []
  const drawn = !!a.view?.draftHash
  const sel = cuts.find(({ cutId }) => cutId === selected) ?? cuts[0] ?? null
  const selIndex = sel ? cuts.indexOf(sel) : -1
  const editWhy = a.busy ?? (queue.locked ? '편집 처리 중' : a.run ? '실행 중' : !limits ? ('error' in rules ? rules.error : null) : null)

  // The editor, plan saves and actions consuming the draft share one order. While a history step is pending,
  // no full list assembled from the old view can slip in behind it.
  const run = <T,>(action: () => Promise<T>, history = false): Promise<T> => {
    if (!plan) return action()
    queue.locked++
    refresh((n) => n + 1)
    const result = queue.current.then(async () => {
      if (queue.error) throw new Error(queue.error)
      const value = await action()
      if (history && a.target) {
        const view = await window.aixelMotions.open(a.target)
        queue.seq++
        if (active.current === key) a.onView(view)
      }
      return value
    }).finally(() => {
      queue.locked--
      if (active.current === key) refresh((n) => n + 1)
    })
    queue.current = result.then(() => undefined, () => undefined)
    return result
  }
  const order = { queue, run, hash: async () => (await window.aixelMotions.open(a.target!)).draftHash }
  const saves = (): number | null => queue.pending && !queue.error ? null : queue.seq
  const save = (next: AiPlanCut[], framesChange: boolean): void => {
    const target = a.target
    if (!target) return
    queue.pending = next
    queue.error = null
    queue.frames ||= framesChange
    refresh((n) => n + 1)
    const seq = ++queue.seq
    queue.current = queue.current.then(async () => {
      if (seq !== queue.seq) return
      try {
        const view = await window.aixelMotions.editPlan(target, next)
        if (seq !== queue.seq) return
        queue.pending = null
        if (active.current === key) {
          a.onView(view)
          a.clearNote()
          if (queue.frames && view.draftHash) a.onFrames()
        }
        queue.frames = false
      } catch (e) {
        if (seq !== queue.seq) return
        queue.error = `계획 저장 안 됨 · ${messageOf(e)} · 컷을 고쳐 다시 저장해 주세요`
        if (active.current === key) refresh((n) => n + 1)
      }
    })
  }
  const change = (cutId: string, patch: Partial<AiPlanCut>, framesChange = false): void => {
    const next = (queue.pending ?? cuts).map((cut) => {
      if (cut.cutId !== cutId) return cut
      const merged = { ...cut, ...patch }
      if (!merged.grounded) delete merged.supportFoot
      return merged
    })
    save(next, framesChange)
  }
  // 리뷰 13: an empty plan (saved before this rule) takes a first cut again; the last cut is not deleted.
  const add = (): void => {
    if (!limits) return
    const cut: AiPlanCut = { cutId: newPlanCutId(cuts.map(({ cutId }) => cutId)), durationMs: sel?.durationMs ?? limits.minMs, poseText: '', grounded: sel?.grounded ?? true }
    setSelected(cut.cutId)
    const latest = queue.pending ?? cuts
    save([...latest.slice(0, selIndex + 1), cut, ...latest.slice(selIndex + 1)], true)
  }
  const remove = (): void => {
    if (!sel || cuts.length <= 1) return
    setSelected(cuts[selIndex + 1]?.cutId ?? cuts[selIndex - 1]?.cutId ?? null)
    save((queue.pending ?? cuts).filter(({ cutId }) => cutId !== sel.cutId), true)
  }
  const move = (by: -1 | 1): void => {
    const to = selIndex + by
    if (!sel || to < 0 || to >= cuts.length) return
    const next = [...(queue.pending ?? cuts)]
    const [moved] = next.splice(selIndex, 1)
    next.splice(to, 0, moved)
    save(next, true)
  }

  // ── cells: 자세 글 (saved when it is left), 디딤 and 지지발, what stops drawing in that cut ──
  const poseCell = (cut: AiPlanCut, i: number): React.ReactNode => (
    <PoseText key={`${cut.cutId}:${cut.poseText}`} value={cut.poseText} label={`${i + 1}번 컷 자세 글`} disabled={!!editWhy}
      max={limits?.maxPoseText} onFocus={() => setSelected(cut.cutId)}
      onSave={(poseText) => { if (poseText !== cut.poseText) change(cut.cutId, { poseText }) }} />
  )
  const groundCell = (cut: AiPlanCut, i: number): React.ReactNode => (
    <select className="ws-input ms-plan-ground" aria-label={`${i + 1}번 컷 디딤`} disabled={!!editWhy || !!plan?.posed} title={plan?.posed ? '디딤은 자세 화면에서 바꿉니다' : undefined} onFocus={() => setSelected(cut.cutId)}
      value={cut.grounded ? cut.supportFoot ?? 'both' : 'air'}
      onChange={(e) => {
        const v = e.target.value
        change(cut.cutId, v === 'air' ? { grounded: false } : { grounded: true, ...(v === 'left' || v === 'right' ? { supportFoot: v } : { supportFoot: undefined }) })
      }}>
      <option value="both">디딤</option>
      <option value="left">디딤 · {PLAN_FOOT_WORDS.left}</option>
      <option value="right">디딤 · {PLAN_FOOT_WORDS.right}</option>
      <option value="air">뜸</option>
    </select>
  )
  const checkCell = (cut: AiPlanCut): React.ReactNode => {
    const own = (a.view?.planChecks ?? []).filter(({ cutId }) => cutId === cut.cutId)
    const unverified = own.filter(unverifiedFeature).length
    const words = [problemAt(problems, cut.cutId, 'durationMs'), problemAt(problems, cut.cutId, 'poseText'),
      ...own.filter((check) => !unverifiedFeature(check)).map(({ level, text }) => level === 'block' ? text : `확인 · ${text}`)].filter(Boolean)
    if (!words.length && unverified) return <span className="ms-word">앱이 확인하지 못한 특징 {unverified}곳</span>
    return words.length ? <span className="ms-word-warn" title={words.join(' / ')}>{words.join(' · ')}</span> : <span className="ms-word">없음</span>
  }
  const rows: TimelineRow[] = [
    { id: 'plan-pose', name: '자세 글', cells: Object.fromEntries(cuts.map((cut, i) => [cut.cutId, poseCell(cut, i)])) },
    { id: 'plan-ground', name: '디딤', cells: Object.fromEntries(cuts.map((cut, i) => [cut.cutId, groundCell(cut, i)])) },
    { id: 'plan-check', name: '확인', cells: Object.fromEntries(cuts.map((cut) => [cut.cutId, checkCell(cut)])) }
  ]

  if (!plan && !planning) return { planned: false, firstDrawing: false, timeline: null, overlay: undefined, rows: [], bar: null, next: null, state: null, checks: [], redraw: [], saves, order, saveError: queue.error }

  const columns: TimelineColumn[] = cuts.map((cut, i) => ({
    id: cut.cutId, label: `${i + 1}`, durationMs: cut.durationMs, note: cut.poseText.trim() || '자세 글 없음',
    blocked: problems.some(({ cutId }) => cutId === cut.cutId),
    // The time is typed or dragged in the cut's own head, as in the editor's cut row.
    ...(limits && !editWhy && { durationEdit: { minMs: limits.minMs, maxMs: limits.maxMs } })
  }))
  const timeline = drawn || !plan?.cuts.length ? null : (
    <WorkspaceTimeline axis={{ kind: 'columns', columns }} rows={rows} selection={{ rowId: 'plan-pose', cutId: sel?.cutId ?? null }}
      draftHash={planKey} onNote={(text) => a.setNote(text)}
      onCommand={(command) => {
        if (command.type === 'selectCut' || command.type === 'selectCell') setSelected(command.cutId)
        if (command.type === 'setCutDuration' && command.expectedHash === planKey) change(command.cutId, { durationMs: command.durationMs })
      }} />
  )
  const overlay = drawn || !a.view ? undefined : (at: CanvasAt): React.ReactNode => (
    <div className="ms-guide" style={{ width: at.width * at.zoom, height: at.height * at.zoom }} aria-label="기준 그림과 고른 컷">
      <img src={a.view!.planReference} alt="" style={{ width: at.width * at.zoom, height: at.height * at.zoom, imageRendering: 'pixelated' }} />
      {sel ? <span className="ms-caption">기준 그림 · {selIndex + 1}번 컷 · {sel.poseText.trim() || '자세 글 없음'}</span> : null}
    </div>
  )
  // W137: before drawing the model's body is known to pass the side; after it a cut may have been moved in. One left empty makes this the next button (CharacterWork).
  const widen = !plan?.widen?.blocked && plan?.widen
  const widenCanvas = async (wide: number): Promise<void> => {
    if (!a.target) return
    a.setBusy('캔버스 넓히는 중')
    try {
      const target = a.target
      a.onView(await run(() => window.aixelMotions.widenPlan(target, wide)))
      if (drawn) a.onFrames()
    } catch (e) {
      a.setNote(messageOf(e))
    } finally {
      a.setBusy(null)
    }
  }
  const bar = widen ? <div className="wa-bar-group" role="group" aria-label="캔버스">
    <span className="wa-bar-text">{drawn ? '캔버스에 맞추려고 옮긴 컷이 있음' : '몸이 캔버스 옆으로 나감'}</span>
    <button type="button" className="ws-btn" disabled={!!editWhy} title={editWhy ?? undefined} onClick={() => void widenCanvas(widen.wide)}>캔버스 넓히기 · 양쪽 {widen.by}칸</button>
  </div> : plan?.state === 'ready' && !plan.posed ? <div className="wa-bar-group" role="group" aria-label="계획 컷">
    <span className="wa-bar-text">{sel ? `${selIndex + 1}번 컷` : '컷 없음'}</span>
    <button type="button" className="ws-btn" disabled={!!editWhy || (!!limits && cuts.length >= limits.maxCuts)} onClick={add}>컷 추가</button>
    <button type="button" className="ws-btn" disabled={!!editWhy || !sel || cuts.length <= 1} title={cuts.length === 1 ? '마지막 컷은 지우지 않습니다' : undefined} onClick={remove}>컷 삭제</button>
    <button type="button" className="ws-btn" aria-label="앞으로 옮기기" disabled={!!editWhy || selIndex <= 0} onClick={() => move(-1)}>◀</button>
    <button type="button" className="ws-btn" aria-label="뒤로 옮기기" disabled={!!editWhy || selIndex < 0 || selIndex >= cuts.length - 1} onClick={() => move(1)}>▶</button>
  </div> : null

  const where = (p: PlanProblem): string => p.cutId ? `${cuts.findIndex(({ cutId }) => cutId === p.cutId) + 1}번 컷 · ${p.text}` : p.text
  const checks: WorkspaceCheck[] = [
    ...problems.map((p, i): WorkspaceCheck => ({ id: `plan-${i}`, level: 'block', label: p.text, where: p.cutId ? `컷 ${cuts.findIndex(({ cutId }) => cutId === p.cutId) + 1}` : '계획' })),
    // What stops confirming is in the motion's own check list (drawnBlocks); the notes are added here.
    ...planNoteChecks(a.view?.planChecks ?? [], cuts, queue.pending ? undefined : a.onRedraw),
    // 리뷰 14: the floor sent with the motion was not found from the feet; a person checks it.
    ...(plan?.groundGuess ? [{ id: 'plan-ground', level: 'warn' as const, label: '바닥선 · 발을 찾지 못해 기준 그림 맨 아래 줄로 정함', where: '기준 그림' }] : [])
  ]
  const redraw = drawn ? (plan?.stale ?? []).filter((id) => cuts.some(({ cutId }) => cutId === id)) : []
  const length = `${cuts.length}컷 · ${seconds(planLength(cuts))}`
  const draw = async (): Promise<void> => {
    if (!a.target || !a.view) return
    a.setBusy('그림 요청 보내는 중')
    try {
      const target = a.target
      const answer = await run(async () => window.aixelRuns.startRun({ target, task: { kind: 'stage' }, worker: a.worker(), seenDraftHash: await order.hash() }))
      if (!answer.ok) throw new Error(answer.error)
    } catch (e) {
      a.setNote(messageOf(e))
    } finally {
      a.setBusy(null)
    }
  }
  const askPlan = async (): Promise<void> => {
    if (!a.target) return
    a.setBusy('계획 요청 보내는 중')
    try {
      const target = a.target
      const answer = await run(() => window.aixelMotions.requestPlan(target, a.worker()))
      if (answer.error) throw new Error(answer.error)
    } catch (e) {
      a.setNote(messageOf(e))
    } finally {
      a.setBusy(null)
    }
  }

  // ── the state place and the next button, in the flow's order (계획 중 → 계획 확인 → 그리는 중 → 확인 필요) ──
  let next: WorkspaceCommand | null = null
  let state: string | null = null
  // 리뷰 15: the shared pixel step's phase (부위 찾기, 격자 복원, 색, 컷별 손질) as it goes.
  const line = a.run?.progress.lastLine
  const phase = line?.startsWith(PLAN_PIXEL_PHASE) ? line.slice(PLAN_PIXEL_PHASE.length) : null
  if (planning) {
    state = a.run?.state === 'queued' ? '계획 대기 중' : '계획 중'
    next = { id: 'draw', label: '그림 만들기', run: () => undefined, disabledWhy: state }
  } else if (plan?.state === 'planning') {
    const failed = a.last?.task.kind === 'motionPlan' && (a.last.state === 'failed' || a.last.state === 'canceled')
    const reason = a.last?.failure?.detail || a.last?.failure?.reason
    state = failed ? `계획 요청 ${a.last!.state === 'failed' ? '실패' : '그만둠'}${reason ? ` · ${reason}` : ''}` : '계획 전'
    next = { id: 'plan-again', label: '계획 다시 요청', run: () => void askPlan(), disabledWhy: a.busy ?? (a.run ? '실행 중' : a.workerWhy) }
  } else if (plan && !drawn && a.runsFailed && !a.run) {
    state = `실행 기록 읽기 실패 · ${messageOf(a.runsFailed.error)}`
    next = { id: 'read-runs', label: '실행 기록 다시 읽기', run: a.runsFailed.again, disabledWhy: a.busy }
  } else if (plan && !drawn) {
    const drawing = a.run && (a.run.task.kind === 'stage' || a.run.task.kind === 'redo')
    state = drawing ? (a.run!.state === 'queued' ? '그리기 대기 중' : `그리는 중 · ${phase ?? length}`) : `계획 확인 · ${length}`
    next = { id: 'draw', label: '그림 만들기', run: () => void draw(), pending: !drawing && !a.busy && !a.run && !!a.reading,
      disabledWhy: drawing ? state : a.busy ?? (a.run ? '실행 중' : a.reading ?? (problems[0] ? where(problems[0]) : a.workerWhy ?? ('error' in rules ? rules.error : null))) }
  } else if (plan && a.run && (a.run.task.kind === 'stage' || a.run.task.kind === 'redo')) {
    state = a.run.state === 'queued' ? '그리기 대기 중' : `그리는 중${phase ? ` · ${phase}` : ''}`
  } else if (plan && redraw.length) {
    state = `확인 필요 · 다시 그릴 컷 ${redraw.length}`
  }
  return { planned: true, generationLimit: 'limits' in rules ? rules.generationLimit : undefined, firstDrawing: !drawn, timeline, overlay, rows: drawn ? rows : [], bar, next, state, checks, redraw, saves, order, saveError: queue.error }
}

/** A cut's 자세 글: typed freely, saved when it is left (Enter leaves it). */
function PoseText({ value, label, disabled, max, onSave, onFocus }: { value: string; label: string; disabled: boolean; max?: number; onSave: (text: string) => void; onFocus: () => void }): React.JSX.Element {
  const [text, setText] = useState(value)
  return <input className="ws-input ms-plan-pose" aria-label={label} title={text} value={text} disabled={disabled} maxLength={max ? max * 2 : undefined}
    onFocus={onFocus} onChange={(e) => setText(e.target.value)} onBlur={() => onSave(text.trim())}
    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
}
