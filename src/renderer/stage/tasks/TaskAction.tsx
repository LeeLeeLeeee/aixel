import { StateChip } from '../StateChip'
import type { Chip } from '../words'

/**
 * 「지금 할 일」: one card for the open task, always in the same place and height. Its chip, headline and line say the
 * state in words; the buttons (확정, 다시 시도, 받기 …) sit in its last row, so they are seen without scrolling.
 */
export function TaskAction({ chip, title, text, children }: {
  chip: Chip
  title: string
  text: string | null
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <section className="card task-action" aria-label="지금 할 일">
      <div className="task-action-head"><h2>지금 할 일</h2><StateChip chip={chip} /></div>
      <p className="task-action-title" role="status">{title}</p>
      <p className="hint">{text}</p>
      <div className="task-action-buttons">{children}</div>
    </section>
  )
}
