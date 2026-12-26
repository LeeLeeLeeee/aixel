import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { CompareMode } from '../stage/Picture'
import { canvasWords } from '../stage/words'
import type { WorkspaceCommand } from './contract'

export type CanvasComparison = {
  mode: CompareMode | null
  setMode: (mode: CompareMode | null) => void
  target: string
  targets?: WorkspaceCommand[]
  available: boolean
  diff?: { count: number; on: boolean; toggle: () => void }
  splitOnly?: boolean
  overlayDisabled?: boolean
  shortcut?: boolean
  options?: ReactNode
}

export type CanvasBarProps = {
  comparison?: CanvasComparison
  versions?: { label: string; items: WorkspaceCommand[]; records?: ReactNode; pastRuns?: ReactNode; allowAction?: () => boolean }
  displays?: WorkspaceCommand[]
  /** Used less often: shown under 「더 보기」, with the preview choice. */
  folded?: WorkspaceCommand[]
  preview?: ReactNode
  controls?: ReactNode
}

const modes = [[null, canvasWords.off], ['wipe', canvasWords.wipe], ['overlay', canvasWords.overlay]] as const

export function CanvasBar({ comparison, versions, displays, folded, preview, controls }: CanvasBarProps): React.JSX.Element {
  const [open, setOpen] = useState<'target' | 'version' | 'more' | null>(null)
  const bar = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    const away = (event: PointerEvent): void => {
      if (event.target instanceof Node && !bar.current?.contains(event.target)) setOpen(null)
    }
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && open) {
        setOpen(null)
        trigger.current?.focus()
      }
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
        event.key.toLowerCase() !== 'c' || open || !comparison?.shortcut || !comparison.available ||
        document.querySelector('[data-ws-popup-open], [popover]:popover-open, dialog[open], [role="dialog"]:not([hidden]), [role="menu"]:not([hidden])') ||
        (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]'))) return
      const choices = modes.filter(([mode]) => mode === null || (mode === 'wipe' ? !comparison.splitOnly : !comparison.overlayDisabled))
      if (choices.length === 1) return
      event.preventDefault()
      const index = choices.findIndex(([mode]) => mode === comparison.mode)
      comparison.setMode(choices[(index + 1) % choices.length][0])
    }
    window.addEventListener('pointerdown', away)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', away)
      window.removeEventListener('keydown', key)
    }
  }, [open, comparison])
  const close = (): void => { setOpen(null); trigger.current?.focus() }
  const commands = (items: WorkspaceCommand[], closeMenu = true, allowAction?: () => boolean): ReactNode => items.map((item) => <button key={item.id} type="button"
    className="ws-btn" aria-pressed={item.on} disabled={!!item.disabledWhy} title={item.disabledWhy ?? undefined}
    onClick={() => { if (allowAction?.() === false) return; if (closeMenu) close(); item.run() }}>{item.label}</button>)
  const menu = (id: 'target' | 'version', label: string, value: string, contents: ReactNode): ReactNode => (
    <div className="ws-canvas-menu" data-ws-menu={id}>
      <button type="button" className="ws-btn" aria-expanded={open === id} onClick={(event) => {
        trigger.current = event.currentTarget
        setOpen(open === id ? null : id)
      }}>{label} · {value}<span aria-hidden="true"> ▾</span></button>
      {open === id && <div className="ws-canvas-pop" role="group" aria-label={label}>{contents}</div>}
    </div>
  )
  return <div className="ws-canvas-bar" role="toolbar" aria-label={canvasWords.toolbar} ref={bar}>
    {comparison && <>
      <div className="wa-seg" role="group" aria-label={canvasWords.compare}>
        <span>{canvasWords.compare}</span>
        {modes.map(([mode, label]) => <button type="button" key={label} aria-pressed={comparison.mode === mode}
          disabled={mode !== null && (!comparison.available || mode === 'wipe' && comparison.splitOnly || mode === 'overlay' && comparison.overlayDisabled)}
          onClick={() => comparison.setMode(mode)}>{label}</button>)}
      </div>
      {comparison.mode && comparison.diff && (comparison.diff.count
        ? <button type="button" className="ws-btn" aria-pressed={comparison.diff.on} onClick={comparison.diff.toggle}>바뀐 칸만</button>
        : <span className="hint">바뀐 칸 없음</span>)}
      {menu('target', canvasWords.target, comparison.target, <>
        {commands(comparison.targets ?? [])}
        {comparison.options}
        {!comparison.targets?.length && !comparison.options && <span className="hint">{comparison.target}</span>}
      </>)}
    </>}
    {versions && menu('version', canvasWords.version, versions.label, <>
      {commands(versions.items, true, versions.allowAction)}
      {versions.records && <div onClickCapture={(event) => {
        if (event.target instanceof Element && event.target.closest('button') && versions.allowAction?.() === false) {
          event.preventDefault()
          event.stopPropagation()
        }
      }} onClick={(event) => {
        if (event.target instanceof Element && event.target.closest('button')) close()
      }}>{versions.records}</div>}
      {versions.pastRuns}
    </>)}
    {controls}
    <div className="ws-canvas-displays">{commands(displays ?? [], false)}{folded ? <div className="ws-canvas-menu" data-ws-menu="more">
      <button type="button" className="ws-btn" aria-expanded={open === 'more'} onClick={(event) => {
        trigger.current = event.currentTarget
        setOpen(open === 'more' ? null : 'more')
      }}>더 보기<span aria-hidden="true"> ▾</span></button>
      {open === 'more' && <div className="ws-canvas-pop" role="group" aria-label="더 보기">
        {commands(folded.filter(({ on }) => on !== undefined), false)}{commands(folded.filter(({ on }) => on === undefined))}{preview}
      </div>}
    </div> : preview}</div>
  </div>
}
