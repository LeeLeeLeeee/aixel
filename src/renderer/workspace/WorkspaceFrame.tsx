import { ColorVariantTaskContext } from '../library/ColorVariantDialog'
import { unverifiedWords } from '../../shared/motionPlan'
import type { CheckReport } from '../../shared/stages'
import type { Recheck } from '../stage/Cards'
import { RunButton } from '../common/RunChoice'
import { RunLoginButton } from '../common/RunLoginHelp'
import { CharacterAdd, CharacterChecks, type CharacterCheckSettings, CharacterName, CharacterNotices } from './assets/CharacterOptions'
import { useFinishShown } from '../common/finish'
import { CharacterStageContext } from './assets/CharacterStage'
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IconButton, useTip } from '../common/IconButton'
import { TopBar, type Crumb } from '../common/TopBar'
import { menuStatus, stageTabs, tabStatus, WORKSPACE_SIZE, type WorkspaceCheck, type WorkspaceCommand, type WorkspaceCrumbMenu, type WorkspaceRow, type WorkspaceTask, type WorkspaceTaskGroup, type CharacterNavigation } from './contract'
import { CANVAS_BACKGROUNDS, setCanvasBackground, useCanvasBackground, type CanvasBackground } from '../editor/canvasDisplay'
import { useBlocksIssue } from './assets/blocks/useBlocks'
import { StepMap } from './assets/StepMap'
import { mapWords } from '../stage/words'
import { CanvasBar, type CanvasBarProps } from './CanvasBar'
import './workspace.css'

/** W82: true while the timeline takes its 180 under the tools, so a kind folds its last tool group into one button. */
export const ToolsFolded = createContext(false)

export function pictureShortcutBlocked(event: KeyboardEvent): boolean {
  const target = event.target
  const editing = target instanceof Element && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')
  return event.defaultPrevented || !!editing ||
    !!document.querySelector('[data-ws-popup-open], .ws-canvas-menu button[aria-expanded="true"], [popover]:popover-open, dialog[open], [role="dialog"]:not([hidden])')
}

type WorkspacePopup = 'asset-task' | 'name' | `add:${string}` | 'goal' | 'edit' | 'view' | 'task' | 'checks' | 'checkDetail' | 'history' | `crumb:${string}`

/**
 * W81 공통 작업 화면 틀, W82 고침. Fixed zones (contract.ts WORKSPACE_SIZE): nothing floats over the canvas but short
 * menus, and the check list and edit history open at the canvas's bottom left. The timeline is there only when the
 * screen has time (cuts, layers, part rows with playback); without it the picture takes its 180.
 */
export function WorkspaceFrame(props: CharacterNavigation & {
  root: string | null
  crumbs: Crumb[]
  /** F: menus right after the path, one per choice (「걷기 ▾」, 「오른쪽 ▾」). */
  crumbMenus?: WorkspaceCrumbMenu[]
  /** A confirm box at the canvas's right (게임에 보내기): the picture moves to the middle of the width left (840). */
  side?: React.ReactNode
  /** 「편집」 and 「보기」 menus of the first line. Empty: the menu is left out. */
  editMenu?: WorkspaceCommand[]
  editMenuNote?: string | null
  viewMenu?: WorkspaceCommand[]
  showCanvasBackground?: boolean
  /** The 묶음 단추's name when the current group has no title. */
  task?: string
  /** Tool values and view toggles of the second line, between 「하는 일」 and the state. */
  bar?: React.ReactNode
  /** W245: the kind's own 지도 and 지금 할 일 lines, in the place of the character's. */
  header?: React.ReactNode
  /** The reason of a picked check shows on the picture: the list closes. */
  closeChecksOnPick?: boolean
  canvasBar?: CanvasBarProps
  /** Width of the widest tool arrangement in this stage, including gaps. */
  toolWidth?: number
  /** Measure the tool row when its controls depend on the current result or source label. */
  measureTools?: boolean
  /** 지금 상태 (170 wide, one line). */
  state: string
  stateDetail?: string
  localWork?: string
  /** The one next action (orange). */
  next: WorkspaceCommand | null
  tools: React.ReactNode
  canvas: React.ReactNode
  /** The right column's content; null folds it and the canvas takes its width. */
  palette: React.ReactNode | null
  /** 결정 5: 팔레트 112, 목록과 속성 176, 긴 행 192. One width for the whole stage. */
  right?: 'palette' | 'list' | 'wide'
  /** Only for time: cuts, layers or part rows. Left out or null: no timeline, the picture takes its place. */
  timeline?: React.ReactNode
  /** null: the kind has no checks (the button is left out). */
  checks: WorkspaceCheck[] | null
  /** false: the checks have not run yet; the status bar says 「검사 전」, not 「막힘 0」. */
  checked?: boolean
  report?: CheckReport | null
  recheck?: Recheck | null
  checkZoom?: React.ReactNode
  checkStageId?: string
  selectedCheck?: string | null
  onCheck?: (check: WorkspaceCheck) => void
  checkActions?: WorkspaceCommand[]
  checkNote?: string | null
  onFixCheck?: () => void
  /** Told when the check list (or its 「검사 설정」) opens and closes: the kind marks the picked check's cells meanwhile. */
  onChecksOpen?: (open: boolean) => void
  /** W81 F2b: a new number opens the check list (a kind's 「막힌 곳 보기」). */
  openChecks?: number
  openCheckSettings?: number
  primaryShortcut?: boolean
  characterCheckSettings?: CharacterCheckSettings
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
  const inherited = useContext(CharacterStageContext)
  const asset = props.asset ?? inherited?.asset
  const nav = inherited?.map && !props.map ? inherited : props
  const p = asset ? { ...props, ...nav, checks: props.checks ?? [],
    checkDetail: <><CharacterChecks asset={asset} shared={props.characterCheckSettings} />{props.checkDetail}</> } : props
  const [finished, showFinish] = useFinishShown()
  const viewMenu = asset ? [...props.viewMenu ?? []] : props.viewMenu
  if (asset?.view.graph.finish?.settings) viewMenu?.push({ id: 'finish', label: mapWords.finish, on: finished, run: () => showFinish(!finished) })
  const [open, setOpen] = useState<WorkspacePopup | null>(null)
  const [allChecks, setAllChecks] = useState(false)
  const checksOpen = open === 'checks' || open === 'checkDetail'
  const onChecksOpen = p.onChecksOpen
  useEffect(() => onChecksOpen?.(checksOpen), [checksOpen, onChecksOpen])
  useEffect(() => { if (!checksOpen) setAllChecks(false) }, [checksOpen])
  const openChecks = p.openChecks ?? (asset?.checkFocus ? 1 : undefined)
  useEffect(() => { if (openChecks) setOpen('checks') }, [openChecks, setOpen])
  const openCheckSettings = p.openCheckSettings
  useEffect(() => { if (openCheckSettings) setOpen('checkDetail') }, [openCheckSettings, setOpen])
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
  }, [open, setOpen])
  const background = useCanvasBackground()
  const canvasBackground = p.showCanvasBackground ? background : undefined
  const issue = useBlocksIssue(p.next?.id === 'retry-blocks' ? null : p.root)
  const character = !!(p.map && p.todo) || !!p.header
  const canvasBar = character ? p.canvasBar : undefined
  const frame = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!character || !p.primaryShortcut) return
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || !event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || pictureShortcutBlocked(event)) return
      const primary = frame.current?.querySelector<HTMLButtonElement>('.ws-todo button.ws-next')
      if (!primary || primary.disabled) return
      event.preventDefault()
      primary.click()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [character, p.primaryShortcut])
  const timeline = p.timeline ?? null
  const rightWidth = p.palette === null ? 0 : WORKSPACE_SIZE[p.right === 'list' ? 'list' : p.right === 'wide' ? 'wide' : 'palette']
  const blocks = p.checks?.filter((c) => c.level === 'block').length ?? 0
  const size = p.checks?.filter((c) => c.level === 'size') ?? []
  const warnings = p.checks?.filter((c) => c.level === 'warn').length ?? 0
  const warns = warnings + size.length
  const unverified = p.checks?.filter((c) => c.level === 'unverified') ?? []
  const pickCheck = (check: WorkspaceCheck): void => {
    p.onCheck?.(check)
    if (p.closeChecksOnPick) setOpen(null)
    if (!check.redraw) return
    setOpen(null)
    check.redraw()
  }
  const checkLevel = ({ level }: WorkspaceCheck): React.ReactNode => level === 'unverified' || level === 'size' ? null
    : <span className={level === 'block' ? 'ws-check-block' : 'ws-check-warn'}>{level === 'block' ? '막힘' : '알림'}</span>
  const checkRow = (check: WorkspaceCheck): React.JSX.Element => (
    <li key={check.id}>
      {check.cuts ? <div className="ws-check ws-check-cuts" role="group" aria-label={`${check.label} · ${check.where}`}>
        {checkLevel(check)}
        <span className="ws-check-label">{check.label}</span>
        <span className="ws-check-where">컷 {check.cuts.map((one) => (
          <button key={one.id} type="button" className="ws-check-cut" aria-label={`${one.where} · ${one.text ?? '이 컷 보기'}`} disabled={!p.onCheck || !one.spot}
            onClick={() => pickCheck(one)}>{one.cut?.number}{one.cut?.note ? ` · ${one.cut.note}` : ''}</button>
        ))}</span>
      </div> : <button type="button" className="ws-check" aria-pressed={p.selectedCheck === undefined ? undefined : p.selectedCheck === check.id} disabled={!p.onCheck || (!check.spot && !p.report)} onClick={() => pickCheck(check)}>
        {checkLevel(check)}
        <span className="ws-check-label">{check.label}</span>
        <span className="ws-check-where">{check.where}{check.cut?.note ? ` · ${check.cut.note}` : ''}</span>
      </button>}
      {check.cuts?.some(({ redraw }) => redraw) ? <p className="ws-check-text">컷 번호를 누르면 그 컷 다시 그리기</p> : check.redraw ? <button type="button" className="ws-btn ws-check-redraw" disabled={!p.onCheck || !check.spot} onClick={() => pickCheck(check)}>{check.text}</button>
        : check.text ? <p className="ws-check-text">{check.text}</p> : null}
    </li>
  )
  const variantTask = useContext(ColorVariantTaskContext)
  const menu = (which: 'edit' | 'view' | 'asset-task', label: string, items: WorkspaceCommand[] = [], canvas?: CanvasBackground): React.ReactNode => items.length || canvas ? (
    <div className="ws-menu-wrap" data-ws-menu>
      <button type="button" className="ws-menu-btn" aria-haspopup="menu" aria-expanded={open === which} onClick={() => toggle(which)}>{label}</button>
      {open === which ? <CommandMenu label={label} items={items} background={canvas} note={which === 'edit' ? p.editMenuNote : null} done={() => setOpen(null)} /> : null}
    </div>
  ) : null
  return (
    <div ref={frame} data-ws-popup-open={open ? '' : undefined} className={['ws', character ? 'ws-character' : '', p.palette === null ? 'ws-no-palette' : '', timeline === null ? 'ws-no-timeline' : '', p.side ? 'ws-side-open' : ''].filter(Boolean).join(' ')}
      style={{ '--ws-right': `${rightWidth}px` } as React.CSSProperties}>
      <div className="ws-top">
        <TopBar crumbs={asset ? p.crumbs.slice(0, 1) : p.crumbs} root={p.root} localWork={p.localWork} after={asset || p.crumbMenus ? <>{asset && <CharacterName asset={asset} open={open === 'name'} toggle={() => toggle('name')} />}{p.crumbMenus?.map((m) => (
          <span key={m.id} className="crumb-wrap ws-menu-wrap" data-ws-menu>
            <span className="crumb-sep">/</span>
            <button type="button" className="ws-crumb-menu" aria-haspopup="menu" aria-expanded={open === `crumb:${m.id}`}
              disabled={!!m.disabledWhy} title={m.disabledWhy ?? undefined} onClick={() => toggle(`crumb:${m.id}`)}>
              {m.label}<span aria-hidden="true" className="ws-caret">▾</span>
            </button>
            {open === `crumb:${m.id}` ? <CommandMenu label={m.menuLabel} items={m.items} note={m.note} done={() => setOpen(null)} /> : null}
          </span>
        ))}</> : undefined}>
          {menu('edit', '편집', p.editMenu)}
          {menu('view', '보기', viewMenu, canvasBackground)}
          {variantTask && menu('asset-task', '할 일', [variantTask])}
        </TopBar>
      </div>
      {p.header ? p.header : p.map && p.todo ? <StepMap asset={asset} onAdd={(id) => toggle(`add:${id}`)} goal={p.goal} goalOpen={open === 'goal'} toggleGoal={() => toggle('goal')}
        map={p.map} todo={p.todo} state={p.state} detail={p.stateDetail}
        next={p.next} showBlock={() => {
          const first = p.checks?.find((check) => check.level === 'block')
          if (!first) return
          setAllChecks(false)
          setOpen('checks')
          if (first.spot) p.onCheck?.(first)
        }} /> : <div className={p.measureTools ? 'ws-bar ws-bar-measured' : 'ws-bar'} role="toolbar" aria-label="단계와 도구 값">
        <StageTabs groups={p.tasks} fallback={p.task} toolWidth={p.toolWidth ?? 0} measureTools={p.measureTools}
          open={open === 'task'} toggle={() => toggle('task')} done={() => setOpen(null)} />
        <div className="ws-bar-tools">{p.bar}</div>
        <span className="ws-state" role="status" title={p.stateDetail ?? p.state}>{p.state}</span>
        <RunLoginButton run={p.todo?.run} />
        {p.next?.reasonField}
        {p.next?.ai ? <RunButton pick={p.next.ai} className="ws-next" label={p.next.label} disabled={!!p.next.disabledWhy}
          title={p.next.disabledWhy ?? undefined} onClick={p.next.run} /> : p.next ? (
          <button type="button" className="ws-next" data-command={p.next.id} disabled={!!p.next.disabledWhy} title={p.next.disabledWhy ?? undefined} onClick={p.next.run}>
            {p.next.label}
          </button>
        ) : <span className="ws-next-space" />}
      </div>}
      <ToolsFolded.Provider value={timeline !== null}>
        <nav className="ws-tools" aria-label="도구">{p.tools}</nav>
      </ToolsFolded.Provider>
      {asset && open?.startsWith('add:') && <CharacterAdd key={open} asset={asset} step={open.slice(4)} close={() => setOpen(null)} />}
      <section className="ws-canvas" aria-label="그림" data-canvas-background={canvasBackground}>
        {character && (canvasBar || p.bar) ? <>
          {canvasBar && <CanvasBar {...canvasBar} />}
          {p.bar && <div className="ws-bar ws-character-tools" role="toolbar" aria-label={mapWords.tools}><div className="ws-bar-tools">{p.bar}</div></div>}
          <div className={canvasBar && p.bar ? "ws-character-picture ws-character-picture-two" : "ws-character-picture"}>{p.canvas}</div>
        </> : p.canvas}
        {open === 'checks' && p.checks ? (
          <div className="ws-pop" role="dialog" aria-label="검사 목록" data-ws-menu>
            {p.report && <div className="ws-pop-foot">
              <button type="button" className="ws-btn" aria-pressed={!allChecks} onClick={() => setAllChecks(false)}>지적</button>
              <button type="button" className="ws-btn" aria-pressed={allChecks} onClick={() => setAllChecks(true)}>전체</button>
              <button type="button" className="ws-btn" title={p.recheck ? p.recheck.why ?? undefined : '이 단계는 그림을 만들 때 검사합니다'}
                disabled={!p.recheck || !!p.recheck.why} onClick={p.recheck?.onRun}>다시 검사</button>
              <span className="hint" role="status">{p.recheck?.note ?? p.recheck?.why}</span>
            </div>}
            <ul className="ws-check-list">
              {p.checked === false ? <li className="ws-check-none">검사 중</li> : blocks + warnings ? p.checks.filter((c) => c.level === 'block' || c.level === 'warn').map(checkRow) : <li className="ws-check-none">막힘·알림 없음</li>}
              {allChecks && p.report?.checks.filter((c) => c.ok).map((check) =>
                <li key={`pass-${check.id}:${check.frameId ?? ''}`} className="ws-check-none">
                  통과 · {check.label} {check.amount}{check.text && <p>{check.text}</p>}
                </li>)}
              {p.checked !== false && size.length > 0 && <li><details open className="ws-check-unverified">
                <summary>크기 알림 {size.length}건</summary>
                <ul>{size.map(checkRow)}</ul>
              </details></li>}
              {p.checked !== false && unverified.length > 0 && <li><details className="ws-check-unverified">
                <summary>{unverifiedWords(unverified)}</summary>
                <ul>{unverified.map(checkRow)}</ul>
              </details></li>}
            </ul>
            {p.checkZoom}
            {asset && <div className="ws-pop-body"><CharacterNotices asset={asset} onLook={key => {
              if (p.checkStageId && p.checkStageId !== asset.stageId) return false
              const hit = p.checks?.find(c => c.id === key)
              if (!hit || !p.onCheck) return false
              p.onCheck(hit)
              return true
            }} /></div>}
            {p.checkNote ? <p className="ws-check-none" role="status">{p.checkNote}</p> : null}
            <div className="ws-pop-foot">
              {p.onFixCheck && p.checks.length > 0 ? <button type="button" className="ws-btn" onClick={() => {
                setOpen(null)
                p.onFixCheck?.()
              }}>편집기에서 손질</button> : null}
              {p.checkDetail ? <button type="button" className="ws-btn" onClick={() => setOpen('checkDetail')}>{mapWords.settings}</button> : null}
              {p.checkActions?.map((action) => (
                <button key={action.id} type="button" className="ws-btn" disabled={!!action.disabledWhy} title={action.disabledWhy ?? undefined} onClick={action.run}>{action.label}</button>
              ))}
              <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setOpen(null)}>닫기</button>
            </div>
          </div>
        ) : open === 'checkDetail' && p.checkDetail ? (
          <div className="ws-pop ws-pop-history" role="dialog" aria-label={mapWords.settings} data-ws-menu>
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
      {p.side ? <div className="ws-side" role="dialog" aria-label="확인 칸" data-canvas-background={canvasBackground}>{p.side}</div> : null}
      {timeline !== null ? <section className="ws-timeline" aria-label="시간표">{timeline}</section> : null}
      <footer className="ws-status">
        {p.checks ? (
          <button type="button" className="ws-btn ws-checks-btn" data-ws-menu aria-expanded={open === 'checks' || open === 'checkDetail'} onClick={() => setOpen(open === 'checks' || open === 'checkDetail' ? null : 'checks')}>
            {p.checked === false ? <span>검사 전</span> : <>
              <span className={blocks ? 'ws-check-block' : undefined}>막힘 {blocks}</span>
              <span aria-hidden="true"> · </span>
              <span className={warns ? 'ws-check-warn' : undefined}>알림 {warns}</span>
            </>}
          </button>
        ) : null}
        <WsCommand command={p.undo} icon="undo" />
        <WsCommand command={p.redo} icon="redo" />
        {p.history ? <span data-ws-menu className="ws-icon-slot"><IconButton icon="history" label="편집 기록" tip="above" toggle={open === 'history'}
          aria-expanded={open === 'history'} onClick={() => toggle('history')} /></span> : null}
        <span className="ws-note" role="status" title={issue?.message ?? (typeof p.note === 'string' ? p.note : undefined)}>{issue?.message ?? p.note}</span>
        {issue && <button type="button" className="ws-btn" disabled={issue.busy} onClick={() => void issue.retry()}>다시 시도</button>}
        <span className="ws-info" title={p.info}>{p.info}</span>
      </footer>
      {p.children}
    </div>
  )
}

function WsCommand({ command, icon }: { command: WorkspaceCommand; icon: 'undo' | 'redo' }): React.JSX.Element {
  return <IconButton icon={icon} label={command.label} keyHint={command.key} tip="above"
    disabledWhy={command.disabledWhy} onClick={command.run} />
}

export function CommandMenu({ label, items = [], background, note, done }: { label: string; items?: WorkspaceCommand[]; background?: CanvasBackground; note?: string | null; done: () => void }): React.JSX.Element {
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
      {background ? <div role="group" aria-labelledby="ws-background-label">
        <div id="ws-background-label" className="ws-menu-title">배경</div>
        {(Object.keys(CANVAS_BACKGROUNDS) as CanvasBackground[]).map((value) => (
          <button key={value} type="button" role="menuitemradio" aria-checked={background === value} className="ws-menu-item"
            onClick={() => { setCanvasBackground(value); done() }}>
            <span className="ws-menu-check" aria-hidden="true">{background === value ? '✓' : ''}</span>
            <span>{CANVAS_BACKGROUNDS[value]}</span>
          </button>
        ))}
      </div> : null}
      {note ? <div className="ws-menu-note">{note}</div> : null}
    </div>
  )
}

/**
 * 둘째 줄 왼쪽: 단계 탭(이름 아래 끝 · 지금 · 남음 · 건너뜀). With 7 or more 단계 (결정 4) a 묶음 단추 comes first; the tabs
 * are then its group's. When the toolbar needs room, the same menu keeps the stages that do not fit available.
 */
function StageTabs({ groups, fallback, toolWidth, measureTools, open, toggle, done }: {
  groups: WorkspaceTaskGroup[]
  fallback?: string
  toolWidth: number
  measureTools?: boolean
  open: boolean
  toggle: () => void
  done: () => void
}): React.JSX.Element | null {
  const { grouped, group: currentGroup, tabs, steps, current } = stageTabs(groups)
  const ruler = useRef<HTMLDivElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)
  const moveFocus = useRef(false)
  const [visible, setVisible] = useState<string[] | null>(null)
  const signature = JSON.stringify(tabs.map(({ id, label }) => [id, label]))
  const currentId = tabs.find((task) => task.current)?.id
  useLayoutEffect(() => {
    const measure = ruler.current
    const bar = measure?.closest('.ws-bar')
    if (!measure || !bar) return
    const items = Array.from(measure.children) as HTMLElement[]
    const style = getComputedStyle(bar)
    const gap = parseFloat(style.columnGap)
    const menuWidth = 118 + gap
    const tools = measureTools ? bar.querySelector<HTMLElement>('.ws-bar-tools') : null
    const fit = (): void => {
      const stateWidth = parseFloat(style.getPropertyValue('--ws-state-width'))
      const reserved = stateWidth + (bar.querySelector('.ws-next, .ws-next-space')?.getBoundingClientRect().width ?? 0)
      let toolsWidth = toolWidth
      if (tools) {
        tools.classList.add('ws-bar-tools-measuring')
        toolsWidth = tools.getBoundingClientRect().width
        tools.classList.remove('ws-bar-tools-measuring')
      }
      const width = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 3 * gap - reserved - toolsWidth
      const measured = measure.getBoundingClientRect().width
      const full = measured + (grouped ? menuWidth : 0)
      let kept: string[] | null = null
      if (full > width) {
        const tabsStyle = getComputedStyle(measure)
        const tabGap = parseFloat(tabsStyle.columnGap)
        const overhead = measure.clientLeft * 2 + 2 * parseFloat(tabsStyle.paddingLeft)
        let left = width - menuWidth - overhead
        kept = []
        const preferred = items.find((item) => item.dataset.tab === currentId) ?? items[0]
        for (const item of preferred ? [preferred, ...items.filter((item) => item !== preferred)] : []) {
          const needed = item.getBoundingClientRect().width + (kept.length ? tabGap : 0)
          if (needed > left && item !== preferred) continue
          kept.push(item.dataset.tab ?? '')
          left -= needed
        }
      }
      const active = document.activeElement?.closest<HTMLElement>('.ws-tab[data-tab]')
      if (active && measure.parentElement?.contains(active) && kept && !kept.includes(active.dataset.tab ?? '')) moveFocus.current = true
      setVisible((previous) => JSON.stringify(previous) === JSON.stringify(kept) ? previous : kept)
    }
    fit()
    const observer = new ResizeObserver(fit)
    const observeTools = () => {
      observer.disconnect()
      observer.observe(bar)
      observer.observe(measure)
      if (!tools) return
      observer.observe(tools)
      Array.from(tools.children).forEach((control) => observer.observe(control))
    }
    const changes = tools ? new MutationObserver(() => { observeTools(); fit() }) : null
    observeTools()
    if (tools) changes?.observe(tools, { childList: true, characterData: true, subtree: true })
    return () => { observer.disconnect(); changes?.disconnect() }
  }, [signature, currentId, grouped, toolWidth, measureTools])
  useLayoutEffect(() => {
    if (moveFocus.current) menuButton.current?.focus()
    moveFocus.current = false
  }, [visible])
  if (!tabs.length && !grouped) return null
  const shown = visible ? tabs.filter((task) => visible.includes(task.id)) : tabs
  return (
    <div className="ws-stage-nav">
      <div ref={ruler} className="ws-tabs-measure" aria-hidden="true">
        {tabs.map((task) => <span key={task.id} data-tab={task.id} className="ws-tab-measure">
          <span className="ws-tab-measure-name">{task.label}</span><span className="ws-tab-measure-word">건너뜀</span>
        </span>)}
      </div>
      {grouped || shown.length < tabs.length ? (
        <div className="ws-menu-wrap" data-ws-menu onKeyDown={(event) => {
          if (event.key === 'Escape' && open) { menuButton.current?.focus(); done() }
        }}>
          <button ref={menuButton} type="button" className="ws-task" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
            <span>{currentGroup?.title ?? fallback ?? '단계'}</span><span aria-hidden="true" className="ws-caret">▾</span>
          </button>
          {open ? <TaskMenu groups={groups} done={done}
            head={`전체 ${steps.length}단계 · 끝 ${steps.filter((task) => tabStatus(task) === '끝').length}${current ? ` · 지금 ${current.label}` : ''}`} /> : null}
        </div>
      ) : null}
      {shown.length ? <div className="ws-tabs" role="group" aria-label="단계">{shown.map((task) => <StageTab key={task.id} task={task} />)}</div> : null}
    </div>
  )
}

function StageTab({ task }: { task: WorkspaceTask }): React.JSX.Element {
  const word = tabStatus(task)
  const why = task.current ? null : task.disabledWhy ?? (task.open ? null : '여기서 열 수 없음')
  const { anchor, handlers, tip } = useTip(`${task.label} · ${task.current ? '지금' : task.status || word}`, 'below', why)
  return (
    <span className="ic-wrap" ref={(node) => { anchor.current = node }} onPointerEnter={handlers.onPointerEnter}
      onPointerLeave={handlers.onPointerLeave} onPointerDown={handlers.onPointerDown}>
      <button type="button" className="ws-tab" data-tab={task.id} aria-current={task.current ? 'step' : undefined} disabled={!task.current && !!why}
        onFocus={handlers.onFocus} onBlur={handlers.onBlur} onClick={() => { if (!task.current) task.open?.() }}>
        <span className="ws-tab-name">{task.label}</span>
        <span className={`ws-tab-word ws-tab-${word}`}>{word}</span>
      </button>
      {tip}
    </span>
  )
}

function TaskMenu({ groups, head, done }: { groups: WorkspaceTaskGroup[]; head: string; done: () => void }): React.JSX.Element {
  return (
    <div className="ws-menu ws-task-menu" role="menu" aria-label="단계">
      <div className="ws-menu-head">{head}</div>
      {groups.map((group, i) => (
        <div key={group.title ?? i} className="ws-menu-group" role="group" aria-label={group.title}>
          {group.title ? <div className="ws-menu-title">{group.title}</div> : null}
          {group.tasks.map((task) => (
            <button key={task.id} type="button" role="menuitem" aria-current={task.current ? 'step' : undefined} className="ws-menu-item"
              disabled={!task.open || !!task.disabledWhy} title={task.disabledWhy ?? undefined}
              onClick={() => { task.open?.(); done() }}>
              <span className="ws-menu-check" aria-hidden="true">{task.current ? '✓' : ''}</span>
              <span>{task.label}</span>
              <span className="ws-key">{menuStatus(task)}</span>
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
export function WorkspaceRows({ head, columns, headEnd, rows, selectedId, label = '행' }: {
  /** The head's left cell (240): play, speed, repeat (B). */
  head: React.ReactNode
  /** The head over the cells: cut numbers and lengths (B). */
  columns?: React.ReactNode
  headEnd?: React.ReactNode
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
  const grid = (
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
  return headEnd ? <div className="ws-rows-with-tools">{grid}{headEnd}</div> : grid
}
