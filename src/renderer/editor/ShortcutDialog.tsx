import { useEffect, useId, useRef } from 'react'
import { editorShortcutGroups } from './editorKeys'

interface Props {
  multipleCuts: boolean
  rigLayers: boolean
  mac: boolean
  onClose: () => void
}

export function ShortcutDialog({ multipleCuts, rigLayers, mac, onClose }: Props): React.JSX.Element {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const groups = editorShortcutGroups({ multipleCuts, rigLayers }, mac)

  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  const close = (): void => {
    ref.current?.close()
    onClose()
  }

  return (
    <dialog ref={ref} className="ed-shortcuts" aria-labelledby={heading}
      onCancel={(event) => { event.preventDefault(); close() }}
      onClick={(event) => { if (event.target === event.currentTarget) close() }}
      onKeyDown={(event) => event.stopPropagation()}>
      <div className="ed-shortcuts-content">
        <header className="ed-shortcuts-head">
          <h2 id={heading}>단축키</h2>
          <button type="button" className="ed-btn-sm" onClick={close}>닫기</button>
        </header>
        <div className="ed-shortcuts-body">
          <div className="ed-shortcuts-groups">
            {groups.map(({ group, shortcuts }) => (
              <section key={group} className="ed-shortcuts-group">
                <h3>{group}</h3>
                <ul>
                  {shortcuts.map(({ key, label, note }) => (
                    <li key={`${key}-${label}`} className={note ? 'ed-shortcuts-unavailable' : undefined}>
                      <kbd>{key}</kbd>
                      <span>{label}{note ? <small>{note}</small> : null}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>
      </div>
    </dialog>
  )
}
