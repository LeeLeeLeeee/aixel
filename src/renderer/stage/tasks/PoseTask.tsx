import { useState } from 'react'
import type { CharacterTasksView, CharacterTaskTarget, CharacterTaskView } from '../../../shared/characterTasks'
import { MANNEQUIN_STAGE } from '../../../shared/mannequin'
import { RUN_TOOL_LABELS, type RunRigSnapshot, type RunView } from '../../../shared/runs'
import type { InputVersionRef, PartEditCounts, PartGuide, StageView } from '../../../shared/stages'
import { fitScale, useImageSize } from '../../common/images'
import { useRunChoice } from '../../common/RunChoice'
import { JointOverlay } from '../JointOverlay'
import { RigChainQuestion, useRigChain } from '../RigChainCard'
import { PartHighlight, PoseParts } from './PoseParts'
import { AiFitCard, PoseFirst, posePrepareCall, PoseSteps, PoseViews, poseSteps, prepareModelDraft, sendAiFit, type PosePrepareRequest, type PoseRecutKind, type PoseStepsAt, type PoseUpstreamChoice, type PoseView } from './PoseFirst'
export type { PoseRecutKind, PoseUpstreamChoice } from './PoseFirst'
import { compareLine, TaskCompareBar, TaskPicture, useTaskDiff, type useTaskCompare } from './TaskCompare'
import './pose.css'

const TOUCH = '04-touch'
const JOINTS = '05-joints'
const PARTS = '06-parts'
/** The picture box the layers are fitted into (시안 Pose: 448px of a 520px stage). */
const BOX = { width: 480, height: 480 }

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export interface PoseStages {
  touch?: StageView
  model?: StageView
  joints?: StageView
  parts?: StageView
}

export function poseStages(stages: readonly StageView[]): PoseStages {
  const find = (id: string): StageView | undefined => stages.find(({ def }) => def.id === id)
  return { touch: find(TOUCH), model: find(MANNEQUIN_STAGE), joints: find(JOINTS), parts: find(PARTS) }
}

const made = (stage: StageView | undefined): boolean => !!stage && (stage.draft !== null || stage.versions.length > 0)

/**
 * Whether the model has been fitted to the picture (계획 2: a 모형 draft alone does not say so — reading or opening the
 * task may have made it from the 손질 untouched). Fitted: an edit in the draft's history (by hand, or a taken AI
 * result), a draft that is the confirmed version, or a confirmed version and no draft.
 */
export function modelFitted(model: StageView | undefined): boolean {
  if (!model) return false
  if (!model.draft) return model.versions.length > 0
  return !!model.model?.lastEdit || model.draft.matchesLatest === true
}

/** Where the four steps inside 자세 확인 stand. */
export function poseStepsAt(task: Pick<CharacterTaskView, 'versions' | 'hasDraft'>, s: PoseStages, fitting: boolean): PoseStepsAt {
  if (!modelFitted(s.model)) return fitting ? 'fitting' : 'fit'
  if (!made(s.joints)) return 'joints'
  if (!made(s.parts)) return 'parts'
  return task.versions.length && !task.hasDraft ? 'done' : 'look'
}

/**
 * 앞 판 변경 (시안 PoseStale, 계획 2.4): the 손질 version the shown 자세 확인 version used and the newest one, and the
 * stage that asks (its state is upstream-changed) with the input it asks about. null when the pose is not behind.
 */
export interface PoseStale {
  used: number | null
  now: number | null
  /** The 자세 stages that still ask which input to use, each with the input that changed. Empty once answered. */
  asking: { stageId: string; inputStageId: string }[]
  /** A6b: the answer goes back with this (preparePose upstream). Absent on the stage paths. */
  sourceHash?: string
}

/**
 * A6b 자세 연결의 view.pose (리드와 맞춘 계약). Read here by this shape until the shared type comes with A6b; when
 * absent (a build without A6b) the screen works the state out from the stages.
 */
export interface PoseTaskState {
  status: 'fit' | 'calculate' | 'review' | 'confirmed'
  recut: PoseRecutAsk | null
  upstream: { sourceHash: string; used: InputVersionRef; latest: InputVersionRef; asking: boolean } | null
  confirmReason: { checks: string[]; text: string } | null
}

export function poseTaskState(view: CharacterTasksView): PoseTaskState | null {
  return (view as CharacterTasksView & { pose?: PoseTaskState | null }).pose ?? null
}

/** The answer to 앞 판 바뀜 as A6b takes it, or null on the stage paths (no preparePose or no sourceHash). */
export function upstreamRequest(stale: PoseStale | null, choice: PoseUpstreamChoice, hasPrepare: boolean): PosePrepareRequest | null {
  return hasPrepare && stale?.sourceHash ? { kind: 'upstream', choice, sourceHash: stale.sourceHash } : null
}

/** Where the screen stands: from view.pose when A6b sends it, else from the stages. */
export function poseNow(task: Pick<CharacterTaskView, 'versions' | 'hasDraft'>, s: PoseStages, pose: PoseTaskState | null, fitting: boolean): {
  first: boolean
  at: PoseStepsAt
  stale: PoseStale | null
  recut: PoseRecutAsk | null
  confirmReason: PoseTaskState['confirmReason']
} {
  if (!pose) {
    const stale = poseStale(task, s)
    return { first: !modelFitted(s.model) && !stale?.asking.length, at: poseStepsAt(task, s, fitting), stale, recut: null, confirmReason: null }
  }
  const up = pose.upstream
  const stale: PoseStale | null = up ? {
    used: up.used.version, now: up.latest.version, sourceHash: up.sourceHash,
    asking: up.asking ? [{ stageId: MANNEQUIN_STAGE, inputStageId: up.used.stageId }] : []
  } : null
  const at: PoseStepsAt = pose.status === 'fit' ? fitting ? 'fitting' : 'fit'
    : pose.status === 'calculate' ? made(s.joints) ? 'parts' : 'joints'
      : pose.status === 'review' ? 'look' : 'done'
  return { first: pose.status === 'fit' && !up?.asking, at, stale, recut: pose.recut, confirmReason: pose.confirmReason }
}

export function poseStale(task: Pick<CharacterTaskView, 'versions'>, s: PoseStages): PoseStale | null {
  const latest = task.versions.at(-1)
  const asking = [s.model, s.joints, s.parts].filter((stage): stage is StageView => stage?.state === 'upstream-changed')
    .flatMap((stage) => stage.upstream.map(({ stageId }) => ({ stageId: stage.def.id, inputStageId: stageId })))
  if (!latest?.stale && !asking.length) return null
  const used = latest?.inputs.find(({ stageId }) => stageId === TOUCH)?.version ?? null
  return { used, now: s.touch?.versions.at(-1)?.version ?? null, asking }
}

/** What 「처음부터 다시」 loses, said before it starts again (계획 2.4). */
export function freshLoses(s: PoseStages): string[] {
  const lost: string[] = []
  if (s.model?.model?.lastEdit) lost.push(`모형 맞춤(${s.model.model.lastEdit})`)
  const counts = partCounts(s.parts)
  if (counts?.points) lost.push(`옮긴 관절 점 ${counts.points}개`)
  if (counts?.moved) lost.push(`옮긴 부위 경계 ${counts.moved}칸`)
  if (counts?.hidden) lost.push(`칠한 가려진 칸 ${counts.hidden}칸`)
  return lost
}

function partCounts(parts: StageView | undefined): PartEditCounts | null {
  if (!parts?.partEdits) return null
  const latest = parts.versions.at(-1)?.version
  return parts.partEdits.draft ?? (latest ? parts.partEdits.versions[latest] ?? null : null)
}

/** 「그림에 안 보이는 변경」: edits a 0-cell picture difference does not show (계획 3.4 3). */
export function unseenEdits(counts: PartEditCounts | null): string {
  if (!counts) return '그림에 안 보이는 변경: 아직 셀 부위가 없습니다.'
  const rows = [
    counts.hidden ? `가려진 칸 ${counts.hidden}칸 칠함` : null,
    counts.points ? `관절 점 ${counts.points}개 옮김` : null,
    counts.moved ? `부위 경계 ${counts.moved}칸 옮김` : null
  ].filter(Boolean)
  return `그림에 안 보이는 변경: ${rows.length ? rows.join(', ') : '없음'}`
}

/**
 * The line under the picture (시안 Pose): the picture difference even with the comparison off (「다른 칸 0개」), and
 * beside it the edits it cannot show. `before` null: no pair to compare yet.
 */
export function poseCompareLine(mode: ReturnType<typeof useTaskCompare>['mode'], before: string | null, after: string, diff: number | null, counts: PartEditCounts | null): string {
  if (before === null) return unseenEdits(counts)
  const amount = diff === null ? '그림 차이 세는 중' : `그림 차이: 다른 칸 ${diff.toLocaleString()}개`
  const line = mode === null ? `비교: ${before} ↔ ${after} · 지금 꺼짐 · ${amount}` : compareLine(mode, before, after, diff)
  return `${line} · ${unseenEdits(counts)}`
}

/**
 * C1 다시 자르기 전 물음 (taskPose.calculatePoseParts): `choice` — painted hidden cells would change, so keep,
 * cut afresh or cancel; `conflict` — some edits could not be moved, so the previous parts and the new cut are
 * compared. A6b hands the outcome over; the screen only words it and sends the answer back with its sourceHash.
 */
export type PoseRecutAsk =
  | { kind: 'choice'; sourceHash: string; hidden: number | null }
  | {
    kind: 'conflict'; sourceHash: string
    /** Hidden cells that could not be kept; null when the old paint could not be compared. */
    unkept: number | null
    unkeptPoints: number
    unkeptMoves: number
    unkeptFx: number
    previousPreview: string | null
    cutPreview: string | null
  }

export function recutWords(ask: PoseRecutAsk): { title: string; text: string; buttons: { kind: PoseRecutKind; label: string }[] } {
  if (ask.kind === 'choice') {
    return {
      title: ask.hidden === null ? '칠해 둔 가려진 칸을 견주지 못했습니다' : `칠해 둔 가려진 칸 ${ask.hidden}칸이 걸립니다`,
      text: `${ask.hidden === null ? '처음 자른 부위를 찾지 못해 어느 칸을 칠했는지 모릅니다. ' : ''}유지: 같은 부위의 같은 칸이 계속 가려져 있으면 칠한 색을 옮깁니다. 옮기지 못한 칸이 있으면 멈추고 두 그림을 견주게 합니다. 새로 자르기: 칠한 칸을 버리고 새로 자릅니다. 취소: 자르지 않고 지금 부위를 그대로 둡니다.`,
      buttons: [{ kind: 'keep', label: '유지하며 자르기' }, { kind: 'fresh', label: '새로 자르기' }, { kind: 'cancel', label: '취소' }]
    }
  }
  const rows = [
    ask.unkept === null ? '칠한 가려진 칸을 견주지 못함' : ask.unkept ? `가려진 칸 ${ask.unkept}칸` : null,
    ask.unkeptPoints ? `관절 점 ${ask.unkeptPoints}개` : null,
    ask.unkeptMoves ? `부위 경계 ${ask.unkeptMoves}칸` : null,
    ask.unkeptFx ? `이펙트 부위 ${ask.unkeptFx}개(새 팔레트에 없는 색)` : null
  ].filter(Boolean)
  return {
    title: '새 부위로 옮기지 못한 편집이 있습니다',
    text: `옮기지 못한 것: ${rows.join(', ')}. 그림에서 지금 부위와 새로 자른 부위를 견주어 봅니다. 새로 자르기: 옮기지 못한 편집은 버리고, 옮길 수 있는 것은 옮깁니다. 취소: 지금 부위를 그대로 둡니다.`,
    buttons: [{ kind: 'fresh', label: '새로 자르기' }, { kind: 'cancel', label: '취소' }]
  }
}

export function PoseRecutCard({ ask, busy, onDecide }: { ask: PoseRecutAsk; busy: boolean; onDecide: (kind: PoseRecutKind) => void }): React.JSX.Element {
  const words = recutWords(ask)
  return (
    <section className="card pose-recut" aria-label="다시 자르기 전 물음">
      <h2>{words.title}</h2>
      <p className="hint">{words.text}</p>
      <div className="task-action-buttons">
        {words.buttons.map(({ kind, label }, i) => (
          <button key={kind} type="button" className={i === 0 ? 'btn btn-primary' : 'btn'} disabled={busy} onClick={() => onDecide(kind)}>{label}</button>
        ))}
      </div>
    </section>
  )
}

/**
 * What A6b connects (계획 2차 A6b 자세 연결): working out 관절 and 부위 from the fitted model (C1), and the recut
 * question read from its view. `prepare` and `decideRecut` default to preparePose({ kind: 'calculate' }) when the
 * build has it; without it the screen opens the stage screens for those steps, as before.
 */
export interface PoseConnect {
  prepare?: () => Promise<{ ok: true; message: string } | { ok: false; error: string }>
  recut?: PoseRecutAsk | null
  decideRecut?: (kind: PoseRecutKind, sourceHash: string) => Promise<{ ok: true; message: string } | { ok: false; error: string }>
}

/** The picture with its four views on top; the layers keep one place and one size. */
export function PoseLayers({ touch, guide, parts, rig, views, label, mark = null, focus = null }: {
  touch: string | null
  guide: string | null
  parts: string | null
  rig: RunRigSnapshot | null
  views: Record<PoseView, boolean>
  label: string
  /** W74 C3: the hovered or picked part's cells, lit on the picture. */
  mark?: PartGuide | null
  /** Its joint, drawn big. */
  focus?: string | null
}): React.JSX.Element {
  const size = useImageSize(touch)
  const scale = size ? fitScale(size, BOX) : 1
  const box = size ? { width: size.width * scale, height: size.height * scale } : BOX
  return (
    <div className="task-picture pose-picture">
      <div className="pose-stack" style={box}>
        {touch ? <img className="pose-layer" src={touch} alt="손질 그림" /> : null}
        {parts ? <img className="pose-layer pose-parts" src={parts} alt="부위마다 다른 색으로 칠한 그림" hidden={!views.parts} /> : null}
        {guide ? <img className="pose-layer" src={guide} alt="그림 위에 겹친 모형" hidden={!views.model} /> : null}
        {mark && size ? <PartHighlight guide={mark} width={size.width} height={size.height} scale={scale} /> : null}
        {rig && views.joints && size ? <JointOverlay rig={rig} moved={new Set()} side="after" scale={scale} focus={focus} /> : null}
      </div>
      <span className="pose-label">{label}</span>
    </div>
  )
}

/**
 * 자세 확인 (시안 PoseFirst, Pose, PoseStale): 모형 → 관절 → 부위 in one picture, confirmed once. Before a model is
 * fitted it is PoseFirst; behind a newer 손질 its 「지금 할 일」 offers the three choices of 계획 2.4.
 */
export function PoseTask(p: {
  root: string
  assetId: string
  method: string
  task: CharacterTaskView
  view: CharacterTasksView
  run: RunView | null
  compare: ReturnType<typeof useTaskCompare>
  busy: boolean
  setBusy: (busy: boolean) => void
  setMessage: (text: string | null) => void
  setFailed: (text: string | null) => void
  reload: () => void
  /** `note` and `hiddenPartId` as App's editor screen takes them (C3: 가려진 칸 칠하기 opens on its part). */
  onEditor: (stageId: string, method: string, note?: string, hiddenPartId?: string | null) => void
  onClassic?: (stageId: string) => void
  head: React.ReactNode
  checks: React.ReactNode
  records: React.ReactNode
  side: React.ReactNode
  action: (buttons: React.ReactNode, text: string | null) => React.ReactNode
  connect?: PoseConnect
}): React.JSX.Element {
  const { root, assetId, task, view, run, busy, setBusy, setMessage } = p
  const target: CharacterTaskTarget = { root, assetId, taskId: 'pose' }
  const s = poseStages(view.stages)
  const pick = useRunChoice()
  const ai = RUN_TOOL_LABELS[pick.choice.tool]
  const [aiOpen, setAiOpen] = useState(false)
  const [freshAsked, setFreshAsked] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [views, setViews] = useState<Record<PoseView, boolean>>({ model: true, joints: true, parts: true, hidden: false })
  const [picked, setPicked] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const calculate = posePrepareCall()
  const connect: PoseConnect = {
    ...(calculate && {
      prepare: async () => {
        const r = await calculate(target, { kind: 'calculate' })
        return r.ok ? { ok: true as const, message: r.message ?? '모형에서 관절과 부위를 준비했습니다.' } : r
      },
      decideRecut: async (kind: PoseRecutKind, sourceHash: string) => {
        const r = await calculate(target, { kind: 'calculate', decision: { kind, sourceHash } })
        return r.ok ? { ok: true as const, message: r.message ?? (kind === 'cancel' ? '다시 자르지 않고 지금 부위를 그대로 둡니다.' : '부위를 다시 잘랐습니다.') } : r
      }
    }),
    ...p.connect
  }
  const chain = useRigChain({
    root, assetId, busy, setBusy,
    // All three stages are on this screen: a question about another stage stays here, an end says what happened.
    onStage: (_stageId, note) => {
      if (note) setMessage(note)
      p.reload()
    }
  })

  const going = run !== null
  const runWhy = going ? '이 일의 실행이 끝난 뒤 할 수 있습니다.' : null
  const why = task.lockedWhy ?? runWhy
  const modelRun = run && run.target.stageId === MANNEQUIN_STAGE ? run : null
  const fitting = modelRun !== null && run?.state !== 'done'
  const waiting = run && run.state === 'done' && run.decision === 'waiting' ? run : null

  const once = async (job: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await job()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const send = (): Promise<void> => once(async () => {
    const r = await sendAiFit({ root, assetId }, pick.choice)
    if (!r.ok) return setError(r.error)
    setAiOpen(false)
    setMessage(r.message)
    p.reload()
  })
  const direct = (): Promise<void> => once(async () => {
    const r = await prepareModelDraft({ root, assetId })
    if (!r.ok) return setError(r.error)
    p.onEditor(MANNEQUIN_STAGE, p.method)
  })
  const aiCard = <AiFitCard pick={pick} open={aiOpen} why={why} busy={busy} onSend={() => void send()} onClose={() => setAiOpen(false)} />
  const resultButton = waiting && p.onClassic
    ? <button type="button" className="btn" onClick={() => p.onClassic?.(waiting.target.stageId)}>결과 보기 · 단계 화면</button> : null

  const touchVersion = s.touch?.versions.at(-1)?.version ?? null
  const touchName = touchVersion ? `픽셀 손질 ${touchVersion}판` : '픽셀 손질 확정 전'
  const touchPreview = s.touch?.versions.at(-1)?.preview ?? null
  const errorLine = error ? <p className="hint hint-warn" role="alert">{error}</p> : null

  // Hooks first: the picture pair (a recut conflict, else 손질 ↔ the confirmed 부위) is worked out on every render.
  const pose = poseTaskState(view)
  const now = poseNow(task, s, pose, fitting)
  const { stale, at } = now
  const recut = connect.recut ?? now.recut
  const [reason, setReason] = useState('')
  const conflict = recut?.kind === 'conflict' ? recut : null
  const before = conflict ? { name: '지금 부위', src: conflict.previousPreview } : { name: '손질 그림', src: touchPreview }
  const after = conflict ? { name: '새로 자른 부위', src: conflict.cutPreview } : { name: '부위를 합친 그림', src: s.parts && !s.parts.draft ? s.parts.versions.at(-1)?.preview ?? null : null }
  const diff = useTaskDiff(before.src, after.src)

  // A fresh 모형 (first time, or 처음부터 다시 from a newer 손질) is fitted first; a stage still asking keeps its choices.
  if (now.first) {
    return (
      <PoseFirst touchName={touchName} touchPreview={touchPreview} ai={ai} aiOpen={aiOpen} busy={busy} why={why} fitting={fitting}
        head={p.head} checks={p.checks} records={p.records}
        side={<>{errorLine}{p.side}</>} aiCard={aiCard}
        action={(buttons, text) => p.action(<>{buttons}{resultButton}</>, text)}
        onAi={() => setAiOpen(true)} onDirect={() => void direct()} />
    )
  }

  // ── 맞춘 뒤 ──
  const counts = partCounts(s.parts)
  const partsPicture = s.parts?.draft?.preview ?? s.parts?.versions.at(-1)?.preview ?? null
  const rig = s.joints?.draft?.rig ?? null
  const viewWhy: Partial<Record<PoseView, string>> = {
    ...(!s.model?.model?.guide && { model: '모형 그림을 읽지 못했습니다.' }),
    ...(!rig && { joints: made(s.joints) ? '확정한 관절 점은 관절 작업본을 열면 보입니다.' : '관절 점을 놓으면 켤 수 있습니다.' }),
    ...(!partsPicture && { parts: '부위를 자르면 켤 수 있습니다.' }),
    hidden: counts?.hidden ? `가려진 칸 ${counts.hidden}칸은 편집기의 「가려진 곳 보기」에서 봅니다.` : '칠한 가려진 칸이 없습니다.'
  }

  const confirm = (): Promise<void> => once(async () => {
    if (!task.confirmHash) return
    const note = now.confirmReason ? { reason: reason.trim(), checks: now.confirmReason.checks } : undefined
    const r = await window.aixelStages.confirmTask(target, { confirmHash: task.confirmHash, ...(note && { note }) })
    if (!r.ok) return p.setFailed(r.error)
    p.setFailed(null)
    setMessage(r.message ?? '자세 확인을 확정했습니다.')
    p.reload()
  })
  const prepare = (): Promise<void> => once(async () => {
    if (!connect.prepare) return
    const r = await connect.prepare()
    if (!r.ok) return setError(r.error)
    setMessage(r.message)
    p.reload()
  })
  const decide = (kind: PoseRecutKind): Promise<void> => once(async () => {
    if (!recut || !connect.decideRecut) return
    const r = await connect.decideRecut(kind, recut.sourceHash)
    if (!r.ok) return setError(r.error)
    setMessage(r.message)
    p.reload()
  })
  // A6b: the three answers go back with the upstream's sourceHash (preparePose upstream).
  const answerUpstream = async (choice: PoseUpstreamChoice, done: string): Promise<boolean> => {
    const request = upstreamRequest(stale, choice, calculate !== null)
    if (!calculate || !request) return false
    const r = await calculate(target, request)
    if (!r.ok) setError(r.error)
    else {
      setFreshAsked(false)
      setMessage(r.message ?? done)
      p.reload()
    }
    return true
  }
  const keepEdits = (): Promise<void> => once(async () => {
    if (await answerUpstream('keep', '고친 것을 유지하며 새 손질 그림으로 다시 만들었습니다.')) return
    await chain.run({})
  })
  // 「이전 판 그대로」 answers this change only: the version keeps its 기준 판 and 최신 아님 (계획 2.4).
  const keepOld = (): Promise<void> => once(async () => {
    if (await answerUpstream('previous', `자세 확인을 이전 판 그대로 씁니다. 픽셀 손질 ${stale?.used ?? ''}판 기준이라 최신 아님으로 남습니다.`)) return
    for (const { stageId, inputStageId } of stale?.asking ?? []) {
      const r = await window.aixelStages.chooseUpstream({ root, assetId, stageId }, inputStageId, 'keep')
      if (!r.ok) return setError(r.error)
    }
    setMessage(`자세 확인 ${task.versions.at(-1)?.representative.version ?? ''}판을 그대로 씁니다. 픽셀 손질 ${stale?.used ?? ''}판 기준이라 최신 아님으로 남습니다.`)
    p.reload()
  })
  // 「처음부터 다시」: what is lost is said first; then the 모형 starts again from the new 손질 and is fitted anew.
  const restart = (): Promise<void> => once(async () => {
    if (await answerUpstream('fresh', '새 손질 그림으로 모형부터 다시 시작합니다. 모형을 맞춰 주세요.')) return
    const r = await window.aixelStages.chooseUpstream({ root, assetId, stageId: MANNEQUIN_STAGE }, TOUCH, 'restart')
    if (!r.ok) return setError(r.error)
    setFreshAsked(false)
    setMessage('새 손질 그림으로 모형부터 다시 시작합니다. 모형을 맞춰 주세요.')
    p.reload()
  })

  let buttons: React.ReactNode
  let text: string | null = null
  const question = <RigChainQuestion chain={chain} stageId={chain.asked?.stageId ?? PARTS} busy={busy} onStage={() => {}} />
  if (chain.asked) {
    buttons = null
    text = '이어서 만들다가 손으로 고친 곳에서 멈췄습니다. 아래 물음에 답하면 이어 갑니다.'
  } else if (stale?.asking.length) {
    const lost = freshLoses(s)
    buttons = freshAsked ? (
      <>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void restart()}>잃는 것 확인 · 처음부터 다시</button>
        <button type="button" className="btn" disabled={busy} onClick={() => setFreshAsked(false)}>그만두기</button>
      </>
    ) : (
      <>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void keepEdits()}>유지하며 다시 만들기</button>
        <button type="button" className="btn" disabled={busy} onClick={() => setFreshAsked(true)}>처음부터 다시…</button>
        <button type="button" className="btn" disabled={busy} onClick={() => void keepOld()}>이전 판 그대로</button>
      </>
    )
    text = freshAsked
      ? `처음부터 다시 하면 잃는 것: ${lost.length ? lost.join(', ') : '손으로 고친 것 없음'}. 지금 작업본은 기록에 남습니다.`
      : `자세 확인은 픽셀 손질 ${stale.used ?? '?'}판 기준인데 지금 픽셀 손질은 ${stale.now ?? '?'}판입니다. 유지하며 다시 만들기: 맞춘 모형과 옮긴 점, 칠한 칸을 새 그림에 옮깁니다. 옮기지 못한 것은 멈추고 묻습니다. 처음부터 다시: 모형부터 새로 맞춥니다. 이전 판 그대로: 지금 판을 그대로 쓰고 이 알림만 남깁니다.`
  } else if (at === 'joints' || at === 'parts') {
    buttons = connect.prepare
      ? <button type="button" className="btn btn-primary" disabled={busy || why !== null} onClick={() => void prepare()}>관절과 부위 준비</button>
      : p.onClassic ? <button type="button" className="btn btn-primary" onClick={() => p.onClassic?.(at === 'joints' ? JOINTS : PARTS)}>{at === 'joints' ? '관절 단계 화면에서 이어 하기' : '부위 단계 화면에서 이어 하기'}</button> : null
    text = `모형을 맞췄습니다. 다음은 앱이 모형에서 관절 점을 채우고 부위를 자릅니다. AI를 쓰지 않습니다.${stale ? ` 이전 판 그대로 쓰는 중 · 픽셀 손질 ${stale.used ?? '?'}판 기준.` : ''}`
  } else {
    const reasonWhy = now.confirmReason && !reason.trim() ? '넘어가는 까닭을 적어 주세요.' : null
    buttons = (
      <>
        {now.confirmReason ? (
          <label className="pose-reason">
            <span className="hint">{now.confirmReason.text}</span>
            <input className="input" value={reason} placeholder="까닭" onChange={(e) => setReason(e.target.value)} disabled={busy} />
          </label>
        ) : null}
        <button type="button" className="btn btn-primary" disabled={busy || !task.confirmHash || !!recut || reasonWhy !== null}
          title={task.confirmWhy ?? reasonWhy ?? undefined} onClick={() => void confirm()}>자세 확인 확정</button>
      </>
    )
    text = recut ? '부위를 다시 자르기 전에 물어볼 것이 있습니다. 답하기 전에는 확정이 꺼져 있습니다.'
      : stale ? `이전 판 그대로 쓰는 중입니다. 픽셀 손질 ${stale.used ?? '?'}판 기준이라 최신 아님으로 남습니다.`
        : '모형, 관절, 부위를 한 그림에서 보고 확정합니다. 확정을 누르면 세 작업본이 함께 저장됩니다. 하나라도 저장하지 못하면 확정으로 치지 않습니다.'
  }

  const comparing = p.compare.mode !== null && !!before.src && !!after.src
  // The hovered part, else the picked one, is lit on the picture with its joint.
  const lit = hovered ?? picked
  const mark = lit ? s.parts?.partGuide?.find(({ id }) => id === lit) ?? null : null
  const sub = stale ? `확정한 판은 픽셀 손질 ${stale.used ?? '?'}판 기준이라 최신이 아닙니다` : '모형, 관절, 부위를 한 그림에서 봅니다'

  return (
    <div className="task-body">
      <main className="task-main">
        {p.head}
        {comparing || conflict
          ? <div className="task-picture"><TaskPicture compare={p.compare} before={before.src} after={after.src} beforeName={before.name} afterName={after.name} diff={diff} /></div>
          : <PoseLayers touch={touchPreview} guide={s.model?.model?.guide ?? null} parts={partsPicture} rig={rig} views={views}
            label={`자세 미리보기 · ${touchName} · ${sub}`} mark={mark} focus={lit} />}
        <PoseViews views={views} why={viewWhy} offWhy="" onToggle={(v) => setViews((now) => ({ ...now, [v]: !now[v] }))} />
        <TaskCompareBar compare={p.compare} missing={before.src && after.src ? null : '부위를 합친 그림은 확정한 부위가 있을 때 손질 그림과 견줍니다.'} />
        <p className="hint task-compare-line">{poseCompareLine(p.compare.mode, before.src && after.src ? before.name : null, after.name, diff?.length ?? null, counts)}</p>
        {p.checks}
        {p.records}
      </main>
      <aside className="task-side">
        {p.action(<>{buttons}{resultButton}</>, text)}
        {errorLine}
        {question}
        {recut ? <PoseRecutCard ask={recut} busy={busy || !connect.decideRecut} onDecide={(kind) => void decide(kind)} /> : null}
        <section className="card" aria-label="모형">
          <h2>모형 <span className="hint">· 크기, 바닥, 체형, 방향</span></h2>
          <div className="task-action-buttons">
            <button type="button" className="btn" disabled={busy || why !== null} onClick={() => void direct()}>모형 다시 맞추기</button>
            <button type="button" className="btn" disabled={busy || why !== null || aiOpen} onClick={() => setAiOpen(true)}>AI로 다시</button>
          </div>
          <p className="hint">모형을 바꾸면 관절부터 다시 준비합니다. 칠해 둔 가려진 칸이 걸리면 자르기 전에 멈추고 묻습니다.</p>
        </section>
        {aiOpen ? aiCard : null}
        {s.parts && made(s.parts) ? (
          <PoseParts root={root} assetId={assetId} method={p.method} graph={view.graph} stages={view.stages} parts={s.parts} joints={s.joints}
            rig={rig} picked={picked} onPick={setPicked} onHover={setHovered} busy={busy} setBusy={setBusy} setMessage={setMessage}
            reload={p.reload} onEditor={p.onEditor} onClassic={p.onClassic} />
        ) : null}
        <PoseSteps steps={poseSteps(at, ai)} />
        {p.side}
      </aside>
    </div>
  )
}
