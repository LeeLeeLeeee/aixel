import { MANNEQUIN_STAGE } from '../../../shared/mannequin'
import { RUN_TOOL_LABELS, type RunChoice } from '../../../shared/runs'
import type { PosePrepareRequest, PoseRecutDecision } from '../../../shared/characterTasks'
import type { StageBody, StageTarget, StageView } from '../../../shared/stages'
import { RunChoiceFields, saveTool, type useRunChoice } from '../../common/RunChoice'
import { StateChip } from '../StateChip'
import { modelLegProblems } from '../stageModel'
import type { Chip } from '../words'
import { wordJosa } from '../../../shared/korean'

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
export async function prepareModelDraft(target: Omit<StageTarget, 'stageId'>): Promise<{ ok: true; stage: StageView } | { ok: false; error: string }> {
  const r = await window.aixelStages.preparePose({ ...target, taskId: 'pose' }, { kind: 'model' })
  if (!r.ok) return { ok: false, error: r.error }
  const stage = r.view.stages.find(({ def }) => def.id === MANNEQUIN_STAGE)
  if (!stage?.draft) return { ok: false, error: '모형 작업본을 만들지 못했습니다. 픽셀 손질을 확정했는지 확인해 주세요.' }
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
export async function sendAiFit(target: Omit<StageTarget, 'stageId'>, choice: RunChoice): Promise<Answer> {
  const prepared = await prepareModelDraft(target)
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
    if (!problems.length) return { ok: true, message: '모형을 그리기 자세로 다시 놓았더니 다리가 그림에 맞습니다. 보내지 않았습니다. 겹쳐 보고 이어 갑니다.' }
  }
  saveTool(choice.tool)
  const started = await window.aixelRuns.startRun({
    target: model, task: { kind: 'redo', redo: { kind: 'reason', reason: aiFitReason(problems) } },
    worker: { type: 'cli', choice }, seenDraftHash: hash
  })
  return started.ok ? { ok: true, message: started.message ?? 'AI에 모형 맞추기를 보냈습니다.' } : { ok: false, error: started.error }
}

/** The four steps inside 자세 확인, with the state of each (시안 PoseFirst 「자세 확인 안에서 일어나는 일」). */
export interface PoseStep {
  name: string
  who: string
  chip: Chip
}

export type PoseStepsAt = 'fit' | 'fitting' | 'joints' | 'parts' | 'look' | 'done'

export function poseSteps(at: PoseStepsAt, ai: string): PoseStep[] {
  const order: PoseStepsAt[] = ['fit', 'joints', 'parts', 'look']
  const now = at === 'fitting' ? 0 : at === 'done' ? order.length : order.indexOf(at)
  const state = (i: number): Chip => i < now ? { text: '끝남', tone: 'wait' }
    : i > now ? { text: '기다림', tone: 'wait' }
      : at === 'fitting' ? { text: 'AI가 맞추는 중', tone: 'work' } : { text: '지금 할 차례', tone: 'mine' }
  return [
    { name: '모형을 그림에 맞추기', who: '사람이 고릅니다: AI에 맡기거나 직접 맞춥니다. 크기, 바닥, 체형, 방향을 맞춥니다.', chip: state(0) },
    { name: '관절 점 놓기', who: '모형이 맞으면 앱이 모형에서 채웁니다. AI를 쓰지 않습니다.', chip: state(1) },
    { name: '부위 나누기', who: `앱이 관절에서 부위를 자릅니다. ${ai}에는 「가려진 픽셀 다시 받기」나 「가려진 곳 그리기」에서 부위와 AI를 확인하고 보낼 때만 요청합니다.`, chip: state(2) },
    { name: '한 그림에서 보고 확정', who: '모형, 관절, 부위를 겹쳐 보고 고칠 부위만 고친 뒤 한 번 확정합니다.', chip: state(3) }
  ]
}

export function PoseSteps({ steps }: { steps: PoseStep[] }): React.JSX.Element {
  return (
    <section className="card pose-steps" aria-label="자세 확인 안에서 일어나는 일">
      <h2>자세 확인 안에서 일어나는 일 <span className="hint">· 사람의 확정은 맨 끝에 한 번입니다</span></h2>
      <ol>
        {steps.map((step) => (
          <li key={step.name} className="pose-step">
            <div><div className="pose-step-name">{step.name}</div><div className="hint">{step.who}</div></div>
            <StateChip chip={step.chip} />
          </li>
        ))}
      </ol>
    </section>
  )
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
        <p className="hint">「AI로 모형 맞추기」를 누르면 보낼 내용과 AI를 먼저 보여 줍니다. 앱이 저절로 보내지 않습니다.</p>
      </section>
    )
  }
  const off = why ?? pick.why
  return (
    <section className="card pose-send" aria-label="AI로 모형 맞추기">
      <h2>AI로 모형 맞추기 <span className="hint">· 보내기 전 확인</span></h2>
      <p className="hint">보내는 것: 확정한 손질 그림과 모형 작업본. {tool}{wordJosa(tool, '이', '가')} 그림을 보고 모형의 크기, 바닥, 체형, 방향을 맞춘 초안을 줍니다. 그림에 따라 6분 넘게 걸릴 수 있습니다.</p>
      <RunChoiceFields pick={pick} toolLabel="맞출 AI" />
      <div className="task-action-buttons">
        <button type="button" className="btn btn-primary" disabled={busy || off !== null} onClick={onSend}>보내기</button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>그만두기</button>
      </div>
      <p className="hint" role="status">{off ?? '결과는 바로 넣지 않습니다. 작업본과 견주어 본 뒤 받거나 버립니다.'}</p>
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
  return `확정을 막는 검사는 지금 앱과 같습니다: ${['꼭 있어야 하는 관절 점', legs, '부위를 합친 그림이 손질 그림과 다름'].filter(Boolean).join(', ')}.`
}

export function PoseFirst(p: {
  /** W75: the character's body plan (the stage views' `body`), for the words of the checks. */
  body?: StageBody | null
  touchName: string
  touchPreview: string | null
  ai: string
  aiOpen: boolean
  busy: boolean
  /** Why neither fit can start now (a run of the task going, 손질 not confirmed …), or null. */
  why: string | null
  head: React.ReactNode
  checks: React.ReactNode
  records: React.ReactNode
  side: React.ReactNode
  aiCard: React.ReactNode
  fitting: boolean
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
  const text = p.why ?? `AI로 맞추기: ${p.ai}${wordJosa(p.ai, '이', '가')} 그림을 보고 모형의 크기, 바닥, 체형, 방향을 맞춘 초안을 줍니다. 직접 맞추기: 모형 맞추기 화면에서 손으로 맞추고, 저장하면 이 화면으로 돌아옵니다. 처음 모형 그대로 쓰기: 앱이 처음 놓은 모형으로 관절과 부위를 바로 준비합니다. 어느 쪽이든 뒤에 고칠 수 있습니다.`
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
          <h2>검사 <span className="hint">· 모형을 맞춘 뒤에 검사합니다</span></h2>
          <p className="hint">{firstBlockLine(p.body)}</p>
        </section>
        {p.checks}
        {p.records}
      </main>
      <aside className="task-side">
        {p.action(buttons, text)}
        {p.aiCard}
        <section className="card" aria-label="자세 확인 확정">
          <button type="button" className="btn btn-primary pose-wide" disabled>자세 확인 확정</button>
          <p className="hint">부위까지 준비되면 확정이 켜지고, 이 단추는 「지금 할 일」로 올라갑니다.</p>
        </section>
        <PoseSteps steps={poseSteps(p.fitting ? 'fitting' : 'fit', p.ai)} />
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
