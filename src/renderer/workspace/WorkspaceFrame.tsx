import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { TopBar, type Crumb } from '../common/TopBar'
import type { WorkspaceCheck, WorkspaceCommand, WorkspaceCrumbMenu, WorkspaceRow, WorkspaceTaskGroup } from './contract'
import './workspace.css'

/**
 * W81 공통 작업 화면 틀. Fixed zones (contract.ts WORKSPACE_SIZE): nothing floats over the canvas but short menus,
 * and the check list and edit history open at the canvas's bottom left, above the timeline.
 */
export function WorkspaceFrame(p: {
  root: string | null
  crumbs: Crumb[]
  /** F: menus right after the path, one per choice (「걷기 ▾」, 「오른쪽 ▾」). */
  crumbMenus?: WorkspaceCrumbMenu[]
  /** A confirm box at the canvas's right (게임에 보내기): the picture moves to the middle of the width left (824). */
  side?: React.ReactNode
  /** 「편집」 and 「보기」 menus of the first line. Empty: the menu is left out. */
  editMenu?: WorkspaceCommand[]
  viewMenu?: WorkspaceCommand[]
  /** 「하는 일 ▾」: the current task's name and the list it opens. */
  task: string
  tasks: WorkspaceTaskGroup[]
  /** Tool values and view toggles of the second line, between 「하는 일」 and the state. */
  bar?: React.ReactNode
  /** 지금 상태 (180 wide, one line). */
  state: string
  /** The one next action (orange). */
  next: WorkspaceCommand | null
  tools: React.ReactNode
  canvas: React.ReactNode
  /** null folds the palette: the canvas takes its width. */
  palette: React.ReactNode | null
  timeline: React.ReactNode
  /** null: the kind has no checks (the button is left out). */
  checks: WorkspaceCheck[] | null
  onCheck?: (check: WorkspaceCheck) => void
  checkActions?: WorkspaceCommand[]
  /** Told when the check list (or its 「검사 설정」) opens and closes: the kind marks the picked check's cells meanwhile. */
  onChecksOpen?: (open: boolean) => void
  /** W81 F2b: a new number opens the check list (a kind's 「막힌 곳 보기」). */
  openChecks?: number
  /** The kind's full check panel (settings, proposals), opened from 「검사 설정」 in the list. */
  checkDetail?: React.ReactNode
  undo: WorkspaceCommand
  redo: WorkspaceCommand
  history?: React.ReactNode
  /** The last result or refusal, on the status bar. */
  note?: React.ReactNode
  /** 「32 × 32 · 11배 · 픽셀 14, 20 · 컷 3 · 100ms」. */
  info: string
  /** Dialogs of the kind (shortcuts and the like), drawn over the frame. */
  children?: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState<'edit' | 'view' | 'task' | 'checks' | 'checkDetail' | 'history' | `crumb:${string}` | null>(null)
  const checksOpen = open === 'checks' || open === 'checkDetail'
  const onChecksOpen = p.onChecksOpen
  useEffect(() => onChecksOpen?.(checksOpen), [checksOpen, onChecksOpen])
  const openChecks = p.openChecks
  useEffect(() => { if (openChecks) setOpen('checks') }, [openChecks])
  const toggle = (which: NonNullable<typeof open>): void => setOpen(open === which ? null : which)
  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent): void => {
      const target = event.target as Element | null
      if (!target?.closest('[data-ws-menu]')) setOpen(null)
    }
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(null)
    }
    window.addEventListener('pointerdown', away)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', away)
      window.removeEventListener('keydown', key)
    }
  }, [open])
  const blocks = p.checks?.filter((c) => c.level === 'block').length ?? 0
  const warns = p.checks?.filter((c) => c.level === 'warn').length ?? 0
  const menu = (which: 'edit' | 'view', label: string, items?: WorkspaceCommand[]): React.ReactNode => items?.length ? (
    <div className="ws-menu-wrap" data-ws-menu>
      <button type="button" className="ws-menu-btn" aria-haspopup="menu" aria-expanded={open === which} onClick={() => toggle(which)}>{label}</button>
      {open === which ? <CommandMenu label={label} items={items} done={() => setOpen(null)} /> : null}
    </div>
  ) : null
  return (
    <div className={[p.palette === null ? 'ws ws-no-palette' : 'ws', p.side ? 'ws-side-open' : ''].filter(Boolean).join(' ')}>
      <div className="ws-top">
        <TopBar crumbs={p.crumbs} root={p.root} after={p.crumbMenus?.map((m) => (
          <span key={m.id} className="crumb-wrap ws-menu-wrap" data-ws-menu>
            <span className="crumb-sep">/</span>
            <button type="button" className="ws-crumb-menu" aria-haspopup="menu" aria-expanded={open === `crumb:${m.id}`}
              disabled={!!m.disabledWhy} title={m.disabledWhy ?? undefined} onClick={() => toggle(`crumb:${m.id}`)}>
              {m.label}<span aria-hidden="true" className="ws-caret">▾</span>
            </button>
            {open === `crumb:${m.id}` ? <CommandMenu label={m.menuLabel} items={m.items} done={() => setOpen(null)} /> : null}
          </span>
        ))}>
          {menu('edit', '편집', p.editMenu)}
          {menu('view', '보기', p.viewMenu)}
        </TopBar>
      </div>
      <div className="ws-bar" role="toolbar" aria-label="하는 일과 도구 값">
        <div className="ws-menu-wrap" data-ws-menu>
          <button type="button" className="ws-task" aria-haspopup="menu" aria-expanded={open === 'task'} onClick={() => toggle('task')}>
            <span>{p.task}</span><span aria-hidden="true" className="ws-caret">▾</span>
          </button>
          {open === 'task' ? <TaskMenu groups={p.tasks} done={() => setOpen(null)} /> : null}
        </div>
        <div className="ws-bar-tools">{p.bar}</div>
        <span className="ws-state" role="status" title={p.state}>{p.state}</span>
        {p.next ? (
          <button type="button" className="ws-next" disabled={!!p.next.disabledWhy} title={p.next.disabledWhy ?? undefined} onClick={p.next.run}>
            {p.next.label}
          </button>
        ) : <span className="ws-next-space" />}
      </div>
      <nav className="ws-tools" aria-label="도구">{p.tools}</nav>
      <section className="ws-canvas" aria-label="그림">
        {p.canvas}
        {open === 'checks' && p.checks ? (
          <div className="ws-pop" role="dialog" aria-label="검사 목록" data-ws-menu>
            <ul className="ws-check-list">
              {p.checks.length ? p.checks.map((check) => (
                <li key={check.id}>
                  <button type="button" className="ws-check" disabled={!check.spot || !p.onCheck} onClick={() => p.onCheck?.(check)}>
                    <span className={check.level === 'block' ? 'ws-check-block' : 'ws-check-warn'}>{check.level === 'block' ? '막힘' : '알림'}</span>
                    <span className="ws-check-label">{check.label}</span>
                    <span className="ws-check-where">{check.where}</span>
                  </button>
                </li>
              )) : <li className="ws-check-none">막힘·알림 없음</li>}
            </ul>
            <div className="ws-pop-foot">
              {p.checkDetail ? <button type="button" className="ws-btn" onClick={() => setOpen('checkDetail')}>검사 설정</button> : null}
              {p.checkActions?.map((action) => (
                <button key={action.id} type="button" className="ws-btn" disabled={!!action.disabledWhy} title={action.disabledWhy ?? undefined} onClick={action.run}>{action.label}</button>
              ))}
              <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setOpen(null)}>닫기</button>
            </div>
          </div>
        ) : open === 'checkDetail' && p.checkDetail ? (
          <div className="ws-pop ws-pop-history" role="dialog" aria-label="검사 설정" data-ws-menu>
            <div className="ws-pop-body">{p.checkDetail}</div>
            <div className="ws-pop-foot">
              <button type="button" className="ws-btn" onClick={() => setOpen('checks')}>검사 목록</button>
              <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setOpen(null)}>닫기</button>
            </div>
          </div>
        ) : open === 'history' && p.history ? (
          <div className="ws-pop ws-pop-history" role="dialog" aria-label="편집 기록" data-ws-menu>
            <div className="ws-pop-body">{p.history}</div>
            <div className="ws-pop-foot"><button type="button" className="ws-btn ws-btn-quiet" onClick={() => setOpen(null)}>닫기</button></div>
          </div>
        ) : null}
      </section>
      {p.palette !== null ? <aside className="ws-palette" aria-label="팔레트">{p.palette}</aside> : null}
      {p.side ? <div className="ws-side" role="dialog" aria-label="확인 칸">{p.side}</div> : null}
      <section className="ws-timeline" aria-label="시간표">{p.timeline}</section>
      <footer className="ws-status">
        {p.checks ? (
          <button type="button" className="ws-btn ws-checks-btn" data-ws-menu aria-expanded={open === 'checks' || open === 'checkDetail'} onClick={() => setOpen(open === 'checks' || open === 'checkDetail' ? null : 'checks')}>
            <span className={blocks ? 'ws-check-block' : undefined}>막힘 {blocks}</span>
            <span aria-hidden="true"> · </span>
            <span className={warns ? 'ws-check-warn' : undefined}>알림 {warns}</span>
          </button>
        ) : null}
        <WsCommand command={p.undo} />
        <WsCommand command={p.redo} />
        {p.history ? <button type="button" className="ws-btn ws-btn-quiet" data-ws-menu aria-expanded={open === 'history'} onClick={() => toggle('history')}>편집 기록</button> : null}
        <span className="ws-note">{p.note}</span>
        <span className="ws-info">{p.info}</span>
      </footer>
      {p.children}
    </div>
  )
}

function WsCommand({ command }: { command: WorkspaceCommand }): React.JSX.Element {
  return (
    <button type="button" className="ws-btn ws-btn-quiet" disabled={!!command.disabledWhy} title={command.disabledWhy ?? undefined}
      aria-keyshortcuts={command.key ? command.key.replace('⌘', 'Meta+') : undefined} onClick={command.run}>
      {command.label}{command.key ? <span className="ws-key"> {command.key}</span> : null}
    </button>
  )
}

function CommandMenu({ label, items, done }: { label: string; items: WorkspaceCommand[]; done: () => void }): React.JSX.Element {
  return (
    <div className="ws-menu" role="menu" aria-label={label}>
      {items.map((item) => (
        <button key={item.id} type="button" role={item.on === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.on}
          className="ws-menu-item" disabled={!!item.disabledWhy} title={item.disabledWhy ?? undefined}
          onClick={() => { item.run(); done() }}>
          <span className="ws-menu-check" aria-hidden="true">{item.on ? '✓' : ''}</span>
          <span>{item.label}</span>
          <span className="ws-key">{item.key ?? ''}</span>
        </button>
      ))}
    </div>
  )
}

function TaskMenu({ groups, done }: { groups: WorkspaceTaskGroup[]; done: () => void }): React.JSX.Element {
  return (
    <div className="ws-menu ws-task-menu" role="menu" aria-label="하는 일">
      {groups.map((group, i) => (
        <div key={group.title ?? i} className="ws-menu-group" role="group" aria-label={group.title}>
          {group.title ? <div className="ws-menu-title">{group.title}</div> : null}
          {group.tasks.map((task) => (
            <button key={task.id} type="button" role="menuitem" aria-current={task.current ? 'step' : undefined} className="ws-menu-item"
              disabled={!task.open || !!task.disabledWhy} title={task.disabledWhy ?? undefined}
              onClick={() => { task.open?.(); done() }}>
              <span className="ws-menu-check" aria-hidden="true">{task.current ? '✓' : ''}</span>
              <span>{task.label}</span>
              <span className="ws-key">{task.status}</span>
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}

/**
 * 긴 행 목록: the timeline's rows (40 each) under a fixed head (40). The name column (240) and the head stay while the
 * rows and cells scroll, and the selected row is scrolled until all of it shows.
 */
export function WorkspaceRows({ head, columns, rows, selectedId, label = '행' }: {
  /** The head's left cell (240): play, speed, repeat (B). */
  head: React.ReactNode
  /** The head over the cells: cut numbers and lengths (B). */
  columns?: React.ReactNode
  rows: WorkspaceRow[]
  selectedId: string | null
  label?: string
}): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = scrollRef.current
    if (!box || !selectedId) return
    const row = box.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(selectedId)}"]`)
    if (!row) return
    const headH = box.querySelector<HTMLElement>('.ws-rows-head')?.offsetHeight ?? 0
    const top = row.offsetTop - headH
    const bottom = row.offsetTop + row.offsetHeight - box.clientHeight
    if (box.scrollTop > top) box.scrollTop = top
    else if (box.scrollTop < bottom) box.scrollTop = bottom
  }, [selectedId, rows.length])
  return (
    <div className="ws-rows" ref={scrollRef} role="grid" aria-label={label}>
      <div className="ws-rows-head" role="row">
        <div className="ws-rows-name" role="columnheader">{head}</div>
        <div className="ws-rows-cells" role="columnheader">{columns}</div>
      </div>
      {rows.map((row) => (
        <div key={row.id} className="ws-row" role="row" data-row-id={row.id} aria-selected={row.id === selectedId}>
          <div className="ws-rows-name" role="rowheader">{row.name}</div>
          <div className="ws-rows-cells" role="gridcell">{row.cells}</div>
        </div>
      ))}
    </div>
  )
}
