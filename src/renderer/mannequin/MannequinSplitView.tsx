import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

export function MannequinSplitView({ narrow, model, picture }: {
  narrow: boolean
  model: ReactNode
  picture: ReactNode
}): React.JSX.Element {
  const [tab, setTab] = useState<'model' | 'picture'>('model')
  const [split, setSplit] = useState(50)
  const area = useRef<HTMLDivElement>(null)
  const drag = useRef<number | null>(null)
  const id = useId()
  const resize = (value: number): void => setSplit(Math.max(25, Math.min(75, value)))
  const key = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' && drag.current !== null) {
      setSplit(drag.current)
      drag.current = null
    } else if (event.key === 'ArrowLeft') resize(split - 5)
    else if (event.key === 'ArrowRight') resize(split + 5)
    else if (event.key === 'Home') resize(25)
    else if (event.key === 'End') resize(75)
    else return
    event.preventDefault()
    event.stopPropagation()
  }
  return (
    <div className="mq-views" data-narrow={narrow}>
      {narrow ? <div className="mq-view-tabs" role="group" aria-label="보기 전환">
        <button type="button" className="ed-btn-sm" aria-pressed={tab === 'model'} aria-controls={id + '-model'} onClick={() => setTab('model')}>3D 모형</button>
        <button type="button" className="ed-btn-sm" aria-pressed={tab === 'picture'} aria-controls={id + '-picture'} onClick={() => setTab('picture')}>손질 그림</button>
      </div> : null}
      <div className="mq-view-panes" ref={area} style={narrow ? undefined : { gridTemplateColumns: `minmax(0, ${split}fr) 8px minmax(0, ${100 - split}fr)` }}>
        <section id={id + '-model'} aria-label="3D 모형" className="mq-view-model" hidden={narrow && tab !== 'model'}>{model}</section>
        {narrow ? null : <div className="mq-divider" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="보기 너비"
          aria-controls={id + '-model'} aria-valuemin={25} aria-valuemax={75} aria-valuenow={Math.round(split)}
          onKeyDown={key} onPointerDown={(event) => {
            if (event.button !== 0) return
            event.currentTarget.focus()
            event.currentTarget.setPointerCapture(event.pointerId)
            drag.current = split
          }} onPointerMove={(event) => {
            if (drag.current === null || !area.current) return
            const box = area.current.getBoundingClientRect()
            resize(100 * (event.clientX - box.left - 4) / (box.width - 8))
          }} onPointerUp={() => { drag.current = null }} onPointerCancel={() => {
            if (drag.current !== null) setSplit(drag.current)
            drag.current = null
          }} />}
        <section id={id + '-picture'} aria-label="손질 그림" className="mq-view-picture" hidden={narrow && tab !== 'picture'}>{picture}</section>
      </div>
    </div>
  )
}
