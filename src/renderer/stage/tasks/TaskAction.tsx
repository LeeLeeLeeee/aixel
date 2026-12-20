import { StateChip } from '../StateChip'
import { WorkProgress } from '../WorkProgress'
import type { Chip } from '../words'

/** 「지금 할 일」 keeps the task state and its actions in one card. Pose puts its main action row beneath the heading. */
export function TaskAction({ heading = '지금 할 일', chip, title, text, since, reading, top, children }: {
  heading?: string
  chip: Chip
  title: string | null
  text: string | null
  /** W75real2-06: while a run goes, its time follows the headline (「모형 맞추는 중 · 2분 10초」). */
  since?: string | null
  reading?: boolean
  top?: React.ReactNode
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <section className="card task-action" aria-label={heading}>
      <div className="task-action-head"><h2>{heading}</h2><StateChip chip={chip} /></div>
      {top}
      {title ? <p className="task-action-title" role="status">{since ? <WorkProgress phase={title} startedAt={since} /> : title}</p> : null}
      <p className="hint">{text}</p>
      {reading !== undefined ? <p className="hint task-action-reading" aria-live="polite">{reading ? '작업본을 읽는 중입니다…' : null}</p> : null}
      <div className="task-action-buttons">{children}</div>
    </section>
  )
}
