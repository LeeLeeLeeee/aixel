import { useId, useState, type ReactNode } from 'react'
import './selectionInspector.css'

/** The inspector takes up a rail while nothing is selected, or when closed by hand. */
export function SelectionInspector({ selection, title, children, className }: {
  selection: string | null
  title: string
  children: ReactNode
  className?: string
}): React.JSX.Element {
  const id = useId()
  const [closed, setClosed] = useState<string | null>(null)
  const open = selection !== null && closed !== selection
  return (
    <aside className={`selection-inspector ${className ?? ''}`} data-open={open}>
      <button type="button" className="ed-btn-sm selection-inspector-toggle" aria-expanded={open} aria-controls={id}
        aria-label={open ? '값 접기' : '값 펼치기'} disabled={selection === null}
        onClick={() => setClosed(open ? selection : null)}>값 <span aria-hidden="true">{open ? '›' : '‹'}</span></button>
      <section id={id} className="selection-inspector-content" hidden={!open} aria-label={title}>
        {open ? <><h2>{title}</h2>{children}</> : null}
      </section>
    </aside>
  )
}
