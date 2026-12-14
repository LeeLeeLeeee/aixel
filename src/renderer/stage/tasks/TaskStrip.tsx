import type { CharacterTaskId, CharacterTaskView } from '../../../shared/characterTasks'
import type { RunView } from '../../../shared/runs'
import type { StageView } from '../../../shared/stages'
import { wordJosa } from '../../../shared/korean'
import { StateChip } from '../StateChip'
import { TASK_NAMES, taskBasis, taskChip, taskSub, type Chip } from '../words'

/** A card after the tasks (게임에 보내기, 동작 만들기): opens elsewhere, or says what opens it. */
export interface LaterCard {
  name: string
  sub: string
  lockedWhy: string | null
  onOpen: () => void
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
  const count = tasks.length === 3 ? '세' : tasks.length === 2 ? '두' : `${tasks.length}`
  return (
    <nav className="task-strip" aria-label="하는 일">
      <span className="hint task-strip-lead">기준 그림 · {count} 가지 일을 차례로 확정합니다</span>
      {tasks.map((task, i) => {
        const basis = task.versions.at(-1)?.stale ? taskBasis(task, tasks) : null
        return (
          <TaskCard key={task.id} name={TASK_NAMES[task.id]} on={task.id === current} arrow={i > 0}
            sub={basis ? `${taskSub(task)} · ${basis}` : taskSub(task)} chip={taskChip(task, stages, runs)}
            lockedWhy={task.lockedWhy} onOpen={() => onTask(task)} />
        )
      })}
      <span className="task-strip-gap" aria-hidden="true" />
      {last ? <span className="hint task-strip-after">{TASK_NAMES[last.id]} 뒤</span> : null}
      {later.map((card) => <TaskCard key={card.name} name={card.name} on={false} arrow={false} sub={card.lockedWhy ?? card.sub} chip={null}
        lockedWhy={card.lockedWhy} onOpen={card.onOpen} />)}
    </nav>
  )
}

function TaskCard({ name, on, arrow, sub, chip, lockedWhy, onOpen }: {
  name: string
  on: boolean
  arrow: boolean
  sub: string
  chip: Chip | null
  lockedWhy: string | null
  onOpen: () => void
}): React.JSX.Element {
  return (
    <>
      {arrow ? <span className="task-strip-arrow" aria-hidden="true">›</span> : null}
      <button type="button" className="task-card" aria-current={on ? 'page' : undefined} disabled={lockedWhy !== null}
        title={lockedWhy ?? undefined} onClick={onOpen}>
        <span className="task-card-name">{name}{on ? ' · 보는 중' : ''}</span>
        <span className="task-card-sub"><span>{sub}</span>{chip ? <StateChip chip={chip} /> : null}</span>
      </button>
    </>
  )
}

/** 「픽셀 손질을 확정하면 열림」: the lock words of a card after `task`. */
export function opensAfter(task: CharacterTaskId): string {
  return `${TASK_NAMES[task]}${wordJosa(TASK_NAMES[task], '을', '를')} 확정하면 열림`
}
