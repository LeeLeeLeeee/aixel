import { useContext, type ReactNode } from 'react'
import { mapWords } from './words'
import { CharacterStageContext } from '../workspace/assets/CharacterStage'
import { WorkspaceFrame } from '../workspace/WorkspaceFrame'
import type { CharacterNavigation, WorkspaceCheck, WorkspaceCommand } from '../workspace/contract'

/** Keep the original header for assets outside the pixel character workflow. */
export function CharacterStageFrame(p: {
  navigation?: CharacterNavigation
  leave?: (go: () => void) => () => void
  legacy: ReactNode
  root: string
  onLibrary: () => void
  state: string
  next?: WorkspaceCommand | null
  secondary?: NonNullable<CharacterNavigation['todo']>['secondary']
  bar?: ReactNode
  popup?: React.ComponentProps<typeof WorkspaceFrame>['popup']
  canvasBar?: React.ComponentProps<typeof WorkspaceFrame>['canvasBar']
  note?: ReactNode
  openCheckSettings?: number
  characterCheckSettings?: React.ComponentProps<typeof WorkspaceFrame>['characterCheckSettings']
  checks?: WorkspaceCheck[]
  report?: React.ComponentProps<typeof WorkspaceFrame>['report']
  recheck?: React.ComponentProps<typeof WorkspaceFrame>['recheck']
  checkZoom?: ReactNode
  selectedCheck?: string | null
  onCheck?: (check: WorkspaceCheck) => void
  children: ReactNode
}): React.JSX.Element {
  const inherited = useContext(CharacterStageContext)
  const nav = p.navigation ?? inherited
  if (!nav?.map) return <>{p.legacy}{p.children}</>
  const map = p.leave ? nav.map.map(step => step.open && p.leave ? { ...step, open: p.leave(step.open) } : step) : nav.map
  const todo = nav.todo && p.secondary ? { ...nav.todo, secondary: p.secondary } : nav.todo
  return <WorkspaceFrame {...nav} popup={p.popup} map={map} todo={todo} root={p.root} crumbs={[{ label: mapWords.library, onClick: p.onLibrary }]}
    state={p.state} next={p.next ?? null} note={p.note} tools={null} palette={null} bar={p.bar} canvasBar={p.canvasBar}
    report={p.report} recheck={p.recheck} checkZoom={p.checkZoom}
    checks={p.checks ?? []} selectedCheck={p.selectedCheck} onCheck={p.onCheck} openCheckSettings={p.openCheckSettings}
    characterCheckSettings={p.characterCheckSettings} info="" showCanvasBackground
    undo={{ id: 'undo', label: mapWords.undo, disabledWhy: mapWords.beforeEdit, run: () => undefined }}
    redo={{ id: 'redo', label: mapWords.redo, disabledWhy: mapWords.beforeEdit, run: () => undefined }}
    canvas={<div className="ws-stage-content">{p.children}</div>} />
}
