import { RunButton } from '../../common/RunChoice'
import { mapWords } from '../../stage/words'
import type { WorkspaceCommand } from '../contract'

export interface FaceTab { id: string; name: string; word: string; status: '끝' | '지금' | '필요' | '선택'; current?: boolean; why?: string | null; open: () => void }

/** The 지도 and 지금 할 일 lines of the faces, drawn as a character's (`StepMap`, `TodoBar`). */
export function FaceHeader({ groups, title, state, tone, along, next }: {
  groups: { title: string; tabs: FaceTab[] }[]
  title: string
  state: string
  tone?: 'warn'
  along?: WorkspaceCommand[]
  next: WorkspaceCommand | null
}): React.JSX.Element {
  return <>
    <nav className="ws-map" aria-label={mapWords.map}><div className="ws-map-steps">
      {groups.map((group) => <div className="ws-tabs" key={group.title} role="group" aria-label={group.title}>
        <span className="ws-group-label">{group.title}</span>
        {group.tabs.map((tab) => <button key={tab.id} type="button" className="ws-tab" data-tab={tab.id} data-status={tab.status} disabled={!!tab.why}
          title={tab.why ?? undefined} aria-current={tab.current ? 'step' : undefined} onClick={tab.open}>
          <span className="ws-tab-name">{tab.name}</span><span className="ws-tab-word">{tab.word}</span>
        </button>)}
      </div>)}
    </div></nav>
    <section className="ws-todo" aria-label={mapWords.todo}>
      <div className="ws-todo-text"><strong>{title}</strong></div>
      <span className="ws-state" role="status" data-tone={tone}>{state}</span>
      {along?.map((command) => <button key={command.id} type="button" className="ws-btn" disabled={!!command.disabledWhy} title={command.disabledWhy ?? undefined} onClick={command.run}>{command.label}</button>)}
      {next && (next.ai ? <RunButton pick={next.ai} className="ws-next" label={next.label} disabled={!!next.disabledWhy} title={next.disabledWhy ?? undefined} onClick={next.run} />
        : <button type="button" className="ws-next" disabled={!!next.disabledWhy} title={next.disabledWhy ?? undefined} onClick={next.run}>{next.label}</button>)}
    </section>
  </>
}
