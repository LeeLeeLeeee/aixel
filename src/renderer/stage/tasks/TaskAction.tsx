import { StateChip } from '../StateChip'
import { WorkProgress } from '../WorkProgress'
import type { Chip } from '../words'

/**
 * 「지금 할 일」: one card for the open task, always in the same place and height. Its chip, headline and line say the
 * state in words; the buttons (확정, 다시 시도, 받기 …) sit in its last row, so they are seen without scrolling.
 */
export function TaskAction({ chip, title, text, since, reading, children }: {
  chip: Chip
  title: string
  text: string | null
  /** W75real2-06: while a run goes, its time follows the headline (「모형 맞추는 중 · 2분 10초」). */
  since?: string | null
  reading?: boolean
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <section className="card task-action" aria-label="지금 할 일">
      <div className="task-action-head"><h2>지금 할 일</h2><StateChip chip={chip} /></div>
      <p className="task-action-title" role="status">{since ? <WorkProgress phase={title} startedAt={since} /> : title}</p>
      <p className="hint">{text}</p>
      {reading !== undefined ? <p className="hint task-action-reading" aria-live="polite">{reading ? '작업본을 읽는 중입니다…' : null}</p> : null}
      <div className="task-action-buttons">{children}</div>
    </section>
  )
}
