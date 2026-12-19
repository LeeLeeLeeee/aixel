import type { CharacterTaskId, CharacterTasksView, CharacterTaskView } from '../../../shared/characterTasks'
import type { RunView } from '../../../shared/runs'
import type { StageView } from '../../../shared/stages'
import { wordJosa } from '../../../shared/korean'
import { StateChip } from '../StateChip'
import { motionButtonFor, motionFromStage, taskEntryStage, touchOnlyPicture } from '../stageModel'
import { TASK_NAMES, taskBasis, taskChip, taskLatest, taskSub, type Chip } from '../words'

/** A card after the tasks (게임에 보내기, 동작 만들기): opens elsewhere, or says what opens it. */
export interface LaterCard {
  name: string
  sub: string
  lockedWhy: string | null
  /** 2차 화면 리뷰 2: 「최신 아님」 when the version it uses is behind an earlier task. */
  chip?: Chip | null
  /** B7: the motion or send screen that shows this strip is this card's. */
  on?: boolean
  onOpen: () => void
}

type LaterWords = Pick<LaterCard, 'sub' | 'lockedWhy'> & { chip: Chip | null }

/**
 * 게임에 보내기 and 동작 만들기 (2차 화면 리뷰 2): each uses the newest version of the task ending at its stage (부위 for
 * a character with a part rig, else 손질), so each says that version's basis and 「최신 아님」 when it is behind. The
 * task screen does not read the export record: it says what can be sent, not what was.
 */
export function laterWords(view: Pick<CharacterTasksView, 'graph' | 'stages' | 'tasks'>, labels: ReadonlyMap<string, string>): { send: LaterWords; motion: LaterWords } {
  const behind: Chip = { text: '최신 아님', tone: 'changed' }
  const usedBy = (stageId: string) => {
    const task = view.tasks.find(({ representativeStageId }) => representativeStageId === stageId) ?? null
    const latest = task ? taskLatest(task) : null
    return task && latest ? { task, latest } : null
  }
  const exportStage = view.graph.exportStage ?? '04-touch'
  const exported = view.stages.find(({ def }) => def.id === exportStage)
  const sentVersion = exported?.versions.at(-1)?.version
  const sent = usedBy(exportStage)
  const sentBasis = sent ? taskBasis(sent.task, view.tasks) : null
  const exportTask = view.tasks.find(({ representativeStageId }) => representativeStageId === exportStage)
  const sendAfter = exportTask ? TASK_NAMES[exportTask.id] : exported?.def.label
  const motion = motionButtonFor(view.stages, labels)
  const made = usedBy(motionFromStage(view.stages))
  return {
    send: {
      sub: sentVersion ? `${labels.get(exportStage) ?? exportStage} ${sentVersion}판을 보낼 수 있음${sentBasis ? ` · ${sentBasis}` : ''}` : '아직 보낼 판 없음',
      lockedWhy: sentVersion ? null : sendAfter ? `${sendAfter}${wordJosa(sendAfter, '을', '를')} 확정하면 열림` : '확정한 판이 없음',
      chip: sentVersion && sent?.latest.stale ? behind : null
    },
    motion: {
      sub: `지은 동작과 새 동작${made ? ` · ${TASK_NAMES[made.task.id]} ${made.latest.representative.version}판 기준` : ''}`,
      lockedWhy: motion.why,
      chip: made?.latest.stale ? behind : null
    }
  }
}

/**
 * B7 review 5 (시안 「몸 틀 없음」): after the last task, 「동작 만들기」 sits beside 「게임에 보내기」 only for a character with a
 * 몸 틀 (a 자세 확인 task) that can make motions now; one without ends at 게임에 보내기 and keeps its motions on the stage screens.
 */
export function finishedMakesMotions(view: Pick<CharacterTasksView, 'tasks'>, later: { motion: LaterWords }): boolean {
  return !later.motion.lockedWhy && view.tasks.some(({ id }) => id === 'pose')
}

/**
 * 일 줄: the asset's tasks in order, then what comes after the last one. A task that cannot open yet is a plain
 * box with its condition; the open one says 「보는 중」 in its name, so nothing but the words changes.
 */
export function TaskStrip({ tasks, stages, runs, current, onTask, later }: {
  tasks: readonly CharacterTaskView[]
  stages: readonly StageView[]
  runs: RunView[]
  current: CharacterTaskId | null
  onTask: (task: CharacterTaskView) => void
  later: readonly LaterCard[]
}): React.JSX.Element {
  const last = tasks.at(-1)
  return (
    <nav className="task-strip" aria-label="하는 일">
      <span className="hint task-strip-lead">기준 그림</span>
      {tasks.map((task, i) => {
        const basis = task.versions.at(-1)?.stale ? taskBasis(task, tasks) : null
        return (
          <TaskCard key={task.id} name={TASK_NAMES[task.id]} on={task.id === current} arrow={i > 0}
            sub={basis ? `${taskSub(task)} · ${basis}` : taskSub(task)} chip={taskChip(task, stages, runs)}
            lockedWhy={task.lockedWhy} open={touchOnlyPicture(task, stages) !== null || !!task.fromDesign} onOpen={() => onTask(task)} />
        )
      })}
      <span className="task-strip-gap" aria-hidden="true" />
      {last ? <span className="hint task-strip-after">{TASK_NAMES[last.id]} 뒤</span> : null}
      {later.map((card) => <TaskCard key={card.name} name={card.name} on={card.on ?? false} arrow={false} sub={card.lockedWhy ?? card.sub} chip={card.lockedWhy ? null : card.chip ?? null}
        lockedWhy={card.lockedWhy} onOpen={card.onOpen} />)}
    </nav>
  )
}

/**
 * W75final: the space 동작 화면 keeps while the strip is read. It has the strip's own parts (three task cards with
 * arrows, the 「… 뒤」 label and the two later cards), so it wraps to as many rows as the strip at any window width
 * and the screen below does not move when the strip arrives. Hidden by `.motion-task-space`.
 */
export function TaskStripSpace({ className }: { className: string }): React.JSX.Element {
  const card = <span className="task-card"><span className="task-card-name">&nbsp;</span><span className="task-card-sub"><span>&nbsp;</span></span></span>
  return (
    <div className={`task-strip ${className}`} aria-hidden="true">
      <span className="hint task-strip-lead">&nbsp;</span>
      {card}
      {[1, 2].map((i) => <span key={i} style={{ display: 'contents' }}><span className="task-strip-arrow">›</span>{card}</span>)}
      <span className="task-strip-gap" />
      <span className="hint task-strip-after">{TASK_NAMES.pose} 뒤</span>
      {card}
      {card}
    </div>
  )
}

function TaskCard({ name, on, arrow, sub, chip, lockedWhy, open = false, onOpen }: {
  name: string
  on: boolean
  arrow: boolean
  sub: string
  chip: Chip | null
  lockedWhy: string | null
  /** fix3: a locked 픽셀 손질 that still shows the 손질 picture and the way to go on (touchOnlyPicture) opens. */
  open?: boolean
  onOpen: () => void
}): React.JSX.Element {
  const visibleSub = lockedWhy?.includes('픽셀 원본이 없습니다.') ? '픽셀 원본 없음'
    : lockedWhy?.includes('부위를 먼저 확정해 주세요.') ? '부위 확정 필요' : sub
  return (
    <>
      {arrow ? <span className="task-strip-arrow" aria-hidden="true">›</span> : null}
      <button type="button" className="task-card" aria-current={on ? 'page' : undefined} disabled={lockedWhy !== null && !open}
        title={lockedWhy ?? sub} onClick={onOpen}>
        <span className="task-card-name">{name}{on ? ' · 보는 중' : ''}</span>
        <span className="task-card-sub"><span>{visibleSub}</span>{chip ? <StateChip chip={chip} /> : null}</span>
      </button>
    </>
  )
}

export function CharacterTaskAssetLine({ name }: { name: string }): React.JSX.Element {
  return (
    <div className="asset-line">
      <span className="asset-name">{name}</span>
      <span className="hint">캐릭터 · 픽셀</span>
    </div>
  )
}

/** Where the strip is shown: one of the tasks, or the motion or send screen after them. */
export type StripPlace = CharacterTaskId | 'send' | 'motion'

/**
 * B7: the same 일 줄 on the task screen, 동작 and 게임에 보내기, so each goes to the others and back.
 */
export function AssetTaskStrip({ view, runs, place, onTask, onSend, onMotions, hasMotions = true }: {
  view: Pick<CharacterTasksView, 'graph' | 'stages' | 'tasks'>
  runs: RunView[]
  place: StripPlace
  hasMotions?: boolean
  onTask: (stageId: string) => void
  onSend: () => void
  onMotions: () => void
}): React.JSX.Element {
  const labels = new Map(view.stages.map((s) => [s.def.id, s.def.label]))
  const words = laterWords(view, labels)
  const touchOnly = place === 'send' && !hasMotions && !view.tasks.some(({ id }) => id === 'pose')
  const later: LaterCard[] = [
    { name: '게임에 보내기', ...words.send, on: place === 'send', onOpen: onSend },
    touchOnly
      ? { name: '손질로 돌아가기', sub: '몸 틀 없음', lockedWhy: null, onOpen: () => onTask('04-touch') }
      : { name: '동작 만들기 · 선택', ...words.motion, on: place === 'motion', onOpen: onMotions }
  ]
  const current = place === 'send' || place === 'motion' ? null : place
  return <TaskStrip tasks={view.tasks} stages={view.stages} runs={runs} current={current}
    onTask={(task) => onTask(taskEntryStage(task, view))} later={later} />
}
