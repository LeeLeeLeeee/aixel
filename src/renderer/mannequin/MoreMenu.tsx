import { useEffect, useRef, useState } from 'react'

/** U6: a button that opens a small panel under it for the editor's less used tools; Esc or a click outside closes it. */
export function MoreMenu({ label = '더 보기', children }: { label?: string; children: React.ReactNode }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent): void => {
      if (!box.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', away)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('pointerdown', away)
      window.removeEventListener('keydown', escape)
    }
  }, [open])
  return (
    <div className="mq-more" ref={box}>
      <button type="button" className="ed-btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{label} {open ? '▴' : '▾'}</button>
      {open ? <div className="mq-more-menu" role="group" aria-label={label}>{children}</div> : null}
    </div>
  )
}
