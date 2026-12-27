import { MANNEQUIN_STAGE } from '../../../shared/mannequin'
import { RUN_TOOL_LABELS, type RunChoice } from '../../../shared/runs'
import type { PosePrepareRequest, PoseRecutDecision } from '../../../shared/characterTasks'
import type { StageBody, StageTarget, StageView } from '../../../shared/stages'
import { RunChoiceFields, saveTool, type useRunChoice } from '../../common/RunChoice'
import { modelLegProblems } from '../stageModel'

/** The words sent with 「AI로 모형 맞추기」: the failing model checks, or the first fit's request when none fail. */
export function aiFitReason(problems: string[]): string {
  return problems.length
    ? `모형 맞추기 검사에 걸렸습니다. ${problems.join(' ')}`
    : '손질 그림에 모형을 맞춰 주세요. 모형의 크기, 바닥, 체형, 팔다리 방향을 그림에 맞춥니다.'
}

type Answer = { ok: true; message: string } | { ok: false; error: string }

/** A6b 자세 연결 (src/shared/characterTasks.ts): the answer to a recut question and to 앞 판 바뀜. */
export type PoseRecutKind = PoseRecutDecision['kind']
export type PoseUpstreamChoice = Extract<PosePrepareRequest, { kind: 'upstream' }>['choice']

/**
 * 「모형 직접 맞추기」 and 「AI로 모형 맞추기」 both need the 모형 draft first: the editor's store and a 다시 요청 run work on
 * a draft. Reading the task makes none (계획 2.1), so preparePose({ kind: 'model' }) registers the draft for the task,
 * making it only when it is missing.
 */
export async function prepareModelDraft(target: Omit<StageTarget, 'stageId'>, modelOnly = false): Promise<{ ok: true; stage: StageView } | { ok: false; error: string }> {
  if (modelOnly) {
    const r = await window.aixelStages.openStage({ ...target, stageId: MANNEQUIN_STAGE })
    if (!r.ok) return { ok: false, error: r.error }
    if (!r.stage.draft) return { ok: false, error: '모형 작업본 없음 · 픽셀 손질 확정 확인' }
    return { ok: true, stage: r.stage }
  }
  const r = await window.aixelStages.preparePose({ ...target, taskId: 'pose' }, { kind: 'model' })
  if (!r.ok) return { ok: false, error: r.error }
  const stage = r.view.stages.find(({ def }) => def.id === MANNEQUIN_STAGE)
  if (!stage?.draft) return { ok: false, error: '모형 작업본 없음 · 픽셀 손질 확정 확인' }
  return { ok: true, stage }
}

/**
 * 「처음 모형 그대로 쓰기」 (리뷰 6): the model the app first put down already fits, so the joints and parts are worked out
 * from it as it is. A6b makes the missing 모형 draft itself; after a stopped calculation the plain calculate retries.
 */
export function calculateWithInitialModel(target: Omit<StageTarget, 'stageId'>): ReturnType<typeof window.aixelStages.preparePose> {
  return window.aixelStages.preparePose({ ...target, taskId: 'pose' }, { kind: 'calculate', useInitialModel: true })
}

/**
 * 「보내기」 of 「AI로 모형 맞추기」 (계획 3.4 1): the same run the 모형 단계 sends (StageBody.aiFitModel) — a model with a
 * hidden leg goes back to its 그리기 자세 first, and when its legs then lie on the picture nothing is sent. A model
 * whose checks pass gets the first fit's request. The result waits to be compared and taken; nothing is put in here.
 */
export async function sendAiFit(target: Omit<StageTarget, 'stageId'>, choice: RunChoice, words?: string, modelOnly = false): Promise<Answer> {
  const prepared = await prepareModelDraft(target, modelOnly)
  if (!prepared.ok) return prepared
  const model = { ...target, stageId: MANNEQUIN_STAGE }
  const { stage } = prepared
  let hash = stage.draft!.documentHash
  let problems = modelLegProblems(stage)
  if (stage.checks?.checks.some((c) => c.id === 'mannequin-legs-hidden' && !c.ok)) {
    const again = await window.aixelMannequin.act(model, { type: 'drawPose', hash })
    if (!again.ok) return { ok: false, error: again.error }
    hash = again.value.hash
    problems = again.value.checks.filter((c) => !c.ok && c.level === 'block' && (c.id === 'legs-hidden' || c.id === 'legs-off')).map((c) => c.text)
    // W81jointfix: words the person wrote are a request of their own: they go even when the legs now fit.
    if (!problems.length && !words?.trim()) return { ok: true, message: '그리기 자세에서 다리가 그림에 맞음 · AI에 보내지 않음' }
  }
  saveTool(choice.tool)
  const started = await window.aixelRuns.startRun({
    // W81 joint: the work screen's request words go first; the failing checks follow.
    target: model, task: { kind: 'redo', redo: { kind: 'reason', reason: [words?.trim(), aiFitReason(problems)].filter(Boolean).join(' ') } },
    worker: { type: 'cli', choice }, seenDraftHash: hash
  })
  return started.ok ? { ok: true, message: started.message ?? 'AI에 모형 맞추기 보냄' } : { ok: false, error: started.error }
}

/**
 * 「AI로 모형 맞추기」 opens this card; the request goes only with its 「보내기」 (공통 규칙: pick, then send). It says what
 * goes (손질 그림과 모형 작업본) and which AI, and that the answer waits to be compared before it is taken.
 */
export function AiFitCard({ pick, open, why, busy, onSend, onClose }: {
  pick: ReturnType<typeof useRunChoice>
  open: boolean
  why: string | null
  busy: boolean
  onSend: () => void
  onClose: () => void
}): React.JSX.Element {
  const tool = RUN_TOOL_LABELS[pick.choice.tool]
  if (!open) {
    return (
      <section className="card" aria-label="그릴 AI">
        <h2>그릴 AI <span className="hint">· {tool}</span></h2>
      </section>
    )
  }
  const off = why ?? pick.why
  return (
    <section className="card pose-send" aria-label="AI로 모형 맞추기">
      <h2>AI로 모형 맞추기 <span className="hint">· 보내기 전 확인</span></h2>
      <p className="hint">보낼 내용 · 확정한 손질 그림과 모형 작업본 · 6분 이상 걸릴 수 있음</p>
      <p className="hint">결과 · 견준 뒤 받기 또는 버리기</p>
      <RunChoiceFields pick={pick} toolLabel="맞출 AI" />
      <div className="task-action-buttons">
        <button type="button" className="btn btn-primary" disabled={busy || off !== null} onClick={onSend}>보내기</button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>그만두기</button>
      </div>
      {off ? <p className="hint" role="status">{off}</p> : null}
    </section>
  )
}

/**
 * 자세 확인 첫 진입 (시안 PoseFirst): the 손질 그림 alone, the views off until a model is fitted, and the two ways to fit
 * it. 「모형 직접 맞추기」 makes the missing 모형 draft and opens the 모형 맞추기 editor, which comes back here.
 */
/**
 * W75: the first screen's list of the checks that block 확정. The 모형 다리 check blocks on a body standing on two or more
 * 디딤 parts; a plan made of parts (물개) names them 디딤 부위, and a body without them (물고기, 탈것) has no such check.
 */
export function firstBlockLine(body: StageBody | null | undefined): string {
  const legs = !body || body.limbs ? '모형 다리가 그림에서 벗어나거나 가려짐' : body.plants >= 2 ? '모형의 디딤 부위가 그림에서 벗어나거나 가려짐' : null
  return `확정 검사 · ${['필수 관절 점', legs, '부위를 합친 그림이 손질 그림과 다름'].filter(Boolean).join(' · ')}`
}

export function PoseFirst(p: {
  /** W75: the character's body plan (the stage views' `body`), for the words of the checks. */
  body?: StageBody | null
  touchName: string
  touchPreview: string | null
  aiOpen: boolean
  busy: boolean
  /** Why neither fit can start now (a run of the task going, 손질 not confirmed …), or null. */
  why: string | null
  head: React.ReactNode
  checks: React.ReactNode
  records: React.ReactNode
  side: React.ReactNode
  aiCard: React.ReactNode
  action: (buttons: React.ReactNode, text: string | null) => React.ReactNode
  onAi: () => void
  onDirect: () => void
  onAsIs: () => void
}): React.JSX.Element {
  const buttons = (
    <>
      <button type="button" className="btn btn-primary" disabled={p.busy || p.why !== null || p.aiOpen} onClick={p.onAi}>AI로 모형 맞추기</button>
      <button type="button" className="btn" disabled={p.busy || p.why !== null} onClick={p.onDirect}>모형 직접 맞추기</button>
      <button type="button" className="btn" disabled={p.busy || p.why !== null} onClick={p.onAsIs}>처음 모형 그대로 쓰기</button>
    </>
  )
  return (
    <div className="task-body pose-body">
      <main className="task-main">
        {p.head}
        <div className="task-picture pose-picture">
          {p.touchPreview ? <img className="pose-layer" src={p.touchPreview} alt="픽셀 손질을 마친 그림" /> : <p className="hint pose-empty">손질 그림이 없습니다.</p>}
          <span className="pose-label">손질 그림 · {p.touchName} · 모형은 아직 없음</span>
        </div>
        <PoseViews views={null} onToggle={() => {}} />
        <section className="card" aria-label="검사">
          <h2>검사 <span className="hint">· 모형 맞추기 전</span></h2>
          <p className="hint">{firstBlockLine(p.body)}</p>
        </section>
        {p.checks}
        {p.records}
      </main>
      <aside className="task-side">
        {p.action(buttons, p.why)}
        {p.aiCard}
        <section className="card" aria-label="자세 확인 확정">
          <button type="button" className="btn btn-primary pose-wide" disabled>자세 확인 확정</button>
          <p className="hint">관절·부위 준비 필요</p>
        </section>
        {p.side}
      </aside>
    </div>
  )
}

/** The four views over the picture. Turning one on or off never moves the picture. */
export type PoseView = 'model' | 'joints' | 'parts' | 'hidden'
export const POSE_VIEW_NAMES: Record<PoseView, string> = { model: '모형', joints: '관절 점', parts: '부위 색', hidden: '가려진 픽셀' }

export function PoseViews({ views, onToggle, why = {}, guide }: {
  /** null: all off and disabled (no model yet). */
  views: Record<PoseView, boolean> | null
  onToggle: (view: PoseView) => void
  guide?: { on: boolean; disabled: boolean; toggle: () => void }
  /** Per view: why it cannot be shown now. */
  why?: Partial<Record<PoseView, string>>
}): React.JSX.Element {
  const names = Object.keys(POSE_VIEW_NAMES) as PoseView[]
  return (
    <div className="pose-views" role="group" aria-label="보이는 것">
      <span className="hint">보이는 것</span>
      <div className="seg">
        {names.map((name) => {
          const on = views?.[name] === true && !why[name]
          return (
            <button key={name} type="button" aria-pressed={on} disabled={!views || !!why[name]} title={why[name]} onClick={() => onToggle(name)}>
              {POSE_VIEW_NAMES[name]} · {on ? '켬' : '끔'}
            </button>
          )
        })}
        {guide ? <button type="button" aria-pressed={guide.on && !guide.disabled} disabled={guide.disabled}
          onClick={guide.toggle}>울타리 · {guide.on && !guide.disabled ? '켬' : '끔'}</button> : null}
      </div>
    </div>
  )
}
