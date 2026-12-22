import { useEffect, useRef, useState, type ReactNode } from 'react'

/**
 * 시간줄의 줄 이름을 위아래로 끌어 순서를 바꿉니다. 화살표 ↑↓도 됩니다. `fixed`는 끌 수 없는 줄(캐릭터)이고, 넘어가면 앞뒤가 바뀝니다.
 * 끄는 동안 시간줄은 다시 그리지 않고 놓을 자리의 선만 옮깁니다.
 */
export function RowOrder({ order, fixed, disabled, onOrder, className, style, children }: {
  order: readonly string[]; fixed: string; disabled: boolean; onOrder: (next: string[], id: string) => void
  className?: string; style?: React.CSSProperties; children: ReactNode
}): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const drag = useRef<{ pointer: number; id: string; y: number; to: number | null; name: HTMLElement } | null>(null)
  const dragged = useRef(false)
  const [line, setLine] = useState<number | null>(null)
  const rowOf = (id: string) => host.current?.querySelector<HTMLElement>(`.ws-row[data-row-id="${CSS.escape(id)}"]`)
  const nameOf = (target: EventTarget): { id: string; name: HTMLElement } | null => {
    const name = target instanceof Element ? target.closest<HTMLElement>('.wt-row-name') : null
    const id = name?.closest<HTMLElement>('.ws-row')?.dataset.rowId
    return name && id && id !== fixed && order.includes(id) ? { id, name } : null
  }
  const moved = (id: string, to: number): string[] => {
    const next = order.filter((item) => item !== id)
    next.splice(to, 0, id)
    return next
  }
  const drop = (id: string, to: number | null): void => {
    const next = to === null ? null : moved(id, to)
    if (next && next.join('\n') !== order.join('\n')) onOrder(next, id)
  }
  const stop = (): void => {
    const current = drag.current
    drag.current = null
    setLine(null)
    if (current?.name.hasPointerCapture(current.pointer)) current.name.releasePointerCapture(current.pointer)
  }
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !drag.current) return
      event.preventDefault()
      event.stopPropagation()
      stop()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [])
  return <div ref={host} className={`d4-row-order ${className ?? ''}`} style={style} data-dragging={line !== null || undefined}
    onPointerDown={(event) => {
      const row = nameOf(event.target)
      if (!row || disabled || event.button !== 0 || drag.current) return
      dragged.current = false
      drag.current = { pointer: event.pointerId, id: row.id, y: event.clientY, to: null, name: row.name }
      row.name.setPointerCapture(event.pointerId)
    }}
    onPointerMove={(event) => {
      const current = drag.current
      if (current?.pointer !== event.pointerId || !host.current) return
      if (current.to === null && Math.abs(event.clientY - current.y) < 5) return
      dragged.current = true
      const others = order.filter((id) => id !== current.id).flatMap((id) => {
        const box = rowOf(id)?.getBoundingClientRect()
        return box ? [box] : []
      })
      const at = others.findIndex((box) => event.clientY < box.top + box.height / 2)
      current.to = at < 0 ? others.length : at
      const edge = at < 0 ? others.at(-1)?.bottom : others[at].top
      const box = host.current.getBoundingClientRect()
      setLine(edge === undefined ? null : Math.max(40, Math.min(box.height - 2, edge - box.top)))
    }}
    onPointerUp={(event) => {
      const current = drag.current
      if (current?.pointer !== event.pointerId) return
      stop()
      drop(current.id, current.to)
    }}
    onPointerCancel={stop}
    onClickCapture={(event) => {
      if (!dragged.current) return
      dragged.current = false
      event.stopPropagation()
    }}
    onKeyDown={(event) => {
      const by = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
      const row = by && !disabled ? nameOf(event.target) : null
      if (!row) return
      event.preventDefault()
      const to = order.indexOf(row.id) + by
      if (to >= 0 && to < order.length) drop(row.id, to)
    }}>
    {children}
    {line !== null ? <span className="d4-row-line" aria-hidden="true" style={{ top: line }} /> : null}
  </div>
}
