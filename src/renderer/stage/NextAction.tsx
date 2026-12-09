import { useState } from 'react'
import type { Chip } from './words'
import { StateChip } from './StateChip'

/**
 * U2 (3, 27, 30): the top of 「할 일」 on the open stage or motion. One sentence or headline, then the button to press
 * now (the screen's one orange button when `primary`), and other buttons beside it.
 */
export function NextAction({ chip, title, time, text, children }: {
  chip?: Chip | null
  title?: string | null
  /** 걸린 시간, on the headline's right. */
  time?: string | null
  text?: string | null
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      {title || chip ? (
        <p className="todo-next-head">
          {chip ? <StateChip chip={chip} /> : null}
          <span>{title}</span>
          {time ? <span className="todo-time">{time}</span> : null}
        </p>
      ) : null}
      {text ? <p className={title ? 'hint' : undefined}>{text}</p> : null}
      {children}
    </>
  )
}

/** The AI a run would use, in one line; 「바꾸기」 opens the fields in place (기획과 다르게 정한 곳 2). */
export function WorkerLine({ text, fields }: { text: string; fields: React.ReactNode }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <>
      <div className="todo-next-worker">
        <span className="hint">{text}</span>
        <button type="button" className="btn btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '닫기' : '바꾸기'}</button>
      </div>
      {open ? fields : null}
    </>
  )
}
