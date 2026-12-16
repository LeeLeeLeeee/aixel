import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IconButton, type IconName } from '../common/IconButton'
import { ToolsFolded } from './WorkspaceFrame'

/** One button of the left tool column: an icon, its name and key in the tip. */
export interface WorkspaceTool {
  id: string
  icon: IconName
  label: string
  keyHint?: string
  /** The picked tool. */
  pressed?: boolean
  /** A switch (밑바탕 색): 「· 켜짐 / 꺼짐」 in the tip. */
  toggle?: boolean
  disabledWhy?: string | null
  /** 툴팁 둘째 줄. */
  note?: string | null
  run: () => void
}

/** 도구 묶음 사이 선. */
export function ToolSep(): React.JSX.Element {
  return <span className="ws-tool-sep" aria-hidden="true" />
}

const HOLD = 450

/**
 * A group of the tool column. With `fold`, while the timeline takes the column's height (ToolsFolded), the group is one
 * button with a corner triangle: it shows the picked tool of the group (or the first), a press uses it, and holding it,
 * a right click or → opens the whole group beside the column.
 */
export function ToolGroup({ tools, fold = false, label }: { tools: WorkspaceTool[]; fold?: boolean; label?: string }): React.JSX.Element {
  const folded = useContext(ToolsFolded) && fold && tools.length > 1
  const [open, setOpen] = useState<{ x: number; y: number } | null>(null)
  const anchor = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const hold = useRef<number | null>(null)
  const held = useRef(false)
  const close = useCallback((): void => {
    setOpen(null)
    anchor.current?.focus({ preventScroll: true })
  }, [])
  useLayoutEffect(() => {
    if (folded && open) menu.current?.querySelector('button')?.focus({ preventScroll: true })
  }, [folded, open])
  useEffect(() => {
    if (!folded || !open) return
    const away = (event: PointerEvent): void => {
      if (!menu.current?.contains(event.target as Node)) setOpen(null)
    }
    const key = (event: KeyboardEvent): void => { if (event.key === 'Escape') close() }
    window.addEventListener('pointerdown', away)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', away)
      window.removeEventListener('keydown', key)
    }
  }, [close, folded, open])
  if (!folded) return <>{tools.map((tool) => <ToolButton key={tool.id} tool={tool} />)}</>
  // The picked tool, else the first one that works. An off tool on top still opens the group: the button is only
  // aria-disabled, so holding it, a right click or → spreads the rest (밑바탕 색 while 색 바꾸기 is locked).
  const shown = tools.find((tool) => tool.pressed) ?? tools.find((tool) => !tool.disabledWhy) ?? tools[0]
  const spread = (): void => {
    const box = anchor.current?.getBoundingClientRect()
    if (box) setOpen({ x: box.right + 6, y: box.top })
  }
  const stopHold = (): void => {
    if (hold.current !== null) window.clearTimeout(hold.current)
    hold.current = null
  }
  const moveFocus = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const { key, shiftKey } = event
    if (key !== 'Escape' && key !== 'Tab' && !key.startsWith('Arrow')) return
    event.preventDefault()
    event.stopPropagation()
    if (key === 'Escape') {
      close()
      return
    }
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
    const backward = key === 'ArrowLeft' || key === 'ArrowUp' || (key === 'Tab' && shiftKey)
    const current = buttons.findIndex((button) => button === event.target)
    const next = (current + (backward ? buttons.length - 1 : 1)) % buttons.length
    buttons[next]?.focus({ preventScroll: true })
  }
  return (
    <>
      <IconButton ref={anchor} icon={shown.icon} label={shown.label} keyHint={shown.keyHint} tip="right" folded
        pressed={shown.pressed} toggle={shown.toggle} disabledWhy={shown.disabledWhy} note={shown.note} aria-haspopup="menu" aria-expanded={!!open}
        onPointerDown={() => {
          held.current = false
          hold.current = window.setTimeout(() => { held.current = true; spread() }, HOLD)
        }}
        onPointerUp={stopHold} onPointerLeave={stopHold}
        onContextMenu={(event) => { event.preventDefault(); spread() }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowRight') return
          event.preventDefault()
          event.stopPropagation()
          spread()
        }}
        onClick={(event) => { if (!held.current || event.detail === 0) shown.run() }} />
      {open ? createPortal(
        <div ref={menu} className="ws-tool-fly" role="menu" aria-label={label ?? '접힌 도구'} style={{ left: open.x, top: open.y }} onKeyDown={moveFocus}>
          {tools.map((tool) => <ToolButton key={tool.id} tool={{ ...tool, run: () => { tool.run(); close() } }} />)}
        </div>, document.body) : null}
    </>
  )
}

export function ToolButton({ tool }: { tool: WorkspaceTool }): React.JSX.Element {
  return <IconButton icon={tool.icon} label={tool.label} keyHint={tool.keyHint} tip="right" pressed={tool.toggle === undefined ? tool.pressed ?? false : undefined}
    toggle={tool.toggle} disabledWhy={tool.disabledWhy} note={tool.note} onClick={tool.run} />
}
