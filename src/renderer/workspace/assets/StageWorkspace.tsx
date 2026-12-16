import { useState, type ComponentProps, type ReactNode } from 'react'
import type { StageView } from '../../../shared/stages'
import { WorkspaceFrame } from '../WorkspaceFrame'
import type { WorkspaceTaskGroup } from '../contract'
import './stageWorkspace.css'

export type StageWorkspaceProps = Omit<ComponentProps<typeof WorkspaceFrame>, 'tools' | 'palette' | 'undo' | 'redo' | 'canvas' | 'timeline' | 'info'> & {
  canvas?: ReactNode
  timeline?: ReactNode
  info?: string
  tools?: ReactNode
  undo?: ComponentProps<typeof WorkspaceFrame>['undo']
  redo?: ComponentProps<typeof WorkspaceFrame>['redo']
  properties?: ReactNode
  settings?: ReactNode
  settingsLabel?: string
}

export function stageWorkspaceTasks(stages: StageView[], current: string, open: (stageId: string) => void): WorkspaceTaskGroup[] {
  return [{ tasks: stages.map(({ def, state }) => ({
    id: def.id, label: def.label, current: def.id === current,
    status: def.id === current ? '지금' : state === 'confirmed' ? '끝' : '남음',
    open: () => open(def.id)
  })) }]
}

export function StageWorkspace({ tools, bar, settings, settingsLabel = '설정', properties, undo, redo, canvas, timeline, info = '', ...props }: StageWorkspaceProps) {
  const [open, setOpen] = useState(false)
  const unavailable = { run: () => {}, disabledWhy: '이 화면에서 할 수 없습니다' }
  return <WorkspaceFrame {...props} canvas={canvas} timeline={timeline} info={info}
    bar={<>{bar}{settings && <button type="button" className="ws-btn" aria-pressed={open} onClick={() => setOpen(!open)}>{settingsLabel}</button>}</>}
    side={props.side ?? (open && settings ? <div className="f3-side">
      <div className="f3-side-head"><strong>{settingsLabel}</strong>
        <button type="button" className="ws-btn" onClick={() => setOpen(false)}>닫기</button></div>
      {settings}
    </div> : undefined)}
    tools={tools} palette={properties ?? null}
    undo={undo ?? { ...unavailable, id: 'undo', label: '되돌리기' }}
    redo={redo ?? { ...unavailable, id: 'redo', label: '다시 하기' }} />
}
