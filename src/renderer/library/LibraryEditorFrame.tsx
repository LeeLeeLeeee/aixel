import { createContext, useContext, useLayoutEffect, type ComponentProps, type ReactNode } from 'react'
import { TopBar } from '../common/TopBar'
import './libraryEditorFrame.css'

export type LibTab = 'assets' | 'export' | 'palettes' | 'styles' | 'bodies' | 'motions' | 'cleanup' | 'ai-record'

const LIB_TABS: readonly (readonly [LibTab, string])[] = [
  ['assets', '에셋'], ['export', '내보내기'], ['palettes', '팔레트'], ['styles', '화풍'], ['bodies', '몸 틀'], ['motions', '자세·동작'], ['cleanup', '정리'], ['ai-record', 'AI 기록']
]

export function libraryTitle(name?: string): string {
  if (!name) return '라이브러리'
  return name.trimEnd().endsWith('라이브러리') ? name : name + ' 라이브러리'
}

export function LibraryTabs({ tab, count, panel, onTab }: {
  tab?: LibTab; count?: number; panel?: string; onTab: (tab: LibTab) => void
}): React.JSX.Element {
  return <div className="lib-tabs" role="tablist" aria-label="라이브러리">
    {LIB_TABS.map(([id, label]) => <button key={id} type="button" role="tab" id={panel ? `lib-tab-${id}` : undefined}
      aria-selected={tab === id} aria-controls={panel} className="lib-tab" onClick={() => onTab(id)}>
      {id === 'assets' && count !== undefined ? `${label} ${count}` : label}<span className="lib-picked" aria-hidden="true"> · 선택</span>
    </button>)}
  </div>
}

/** Calls the destination only when leaving is allowed. A custom dialog may call it after the user answers. */
export type LibraryEditorLeave = (open: () => void) => boolean

export const LibraryEditorExitContext = createContext<{ current: LibraryEditorLeave | null } | null>(null)

export const LibraryEditorMenuContext = createContext<{
  name?: string; tab?: LibTab; count?: number; onTab: (tab: LibTab) => void
} | null>(null)

export function LibraryEditorFrame({ top, className, children, onLeave }: {
  top: ComponentProps<typeof TopBar>; className?: string; children: ReactNode; onLeave?: LibraryEditorLeave
}): React.JSX.Element {
  const exit = useContext(LibraryEditorExitContext)
  const menu = useContext(LibraryEditorMenuContext)
  useLayoutEffect(() => {
    if (!exit || !onLeave) return
    exit.current = onLeave
    return () => { if (exit.current === onLeave) exit.current = null }
  }, [exit, onLeave])
  return <div className={className ? `app ${className}` : 'app'}>
    <TopBar {...top} />
    {menu ? <div className="library-editor-menu">
      <div className="library-editor-title">{libraryTitle(menu.name)}</div>
      <LibraryTabs tab={menu.tab} count={menu.count} onTab={(tab) => {
        const open = (): void => menu.onTab(tab)
        if (onLeave) onLeave(open)
        else open()
      }} />
    </div> : null}
    {children}
  </div>
}
