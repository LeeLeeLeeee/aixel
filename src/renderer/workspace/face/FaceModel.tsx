import { useEffect, useState } from 'react'
import type { FacePart, FacePoint, FaceValues } from '../../../shared/face'
import type { FaceSize } from '../../../shared/faceShape'
import { DragHandle } from '../../scene/DragHandle'
import { dragFace, dragWords, faceHandles, partAt, type FaceHandle } from './faceDrag'
import { FaceLines, FacePane, type FaceBox } from './FacePane'

/** One picture with its model on it. A press picks the part there; only that part's handles show. */
export function FaceModel({ size, box, picture, bare, dim, under, ghost, ghostFits, area, drawn, values, rest, together, locked, word, onChange, onWord }: {
  size: FaceSize
  box?: FaceBox
  picture: string
  /** No lines until a part is picked. */
  bare?: boolean
  /** The cut waits to be drawn: the picture is only what was there before. */
  dim?: boolean
  /** Shown in place of the picture (평온과 비교). */
  under?: string | null
  /** Laid over it at half strength (시안, 앞 컷). */
  ghost?: string | null
  ghostFits?: 'cells'
  area?: string | null
  /** The lines the picture was drawn from. */
  drawn: FaceValues
  values: FaceValues
  /** What the ears may not grow longer than. Left out where the ears at rest are being set. */
  rest?: FaceValues
  together: boolean
  locked?: boolean
  /** 말로 고치기: a press marks the spot the words are about. */
  word?: boolean
  onChange: (values: FaceValues) => Promise<unknown>
  onWord?: (at: FacePoint, text: string) => void
}): React.JSX.Element {
  const [part, setPart] = useState<FacePart | null>(null)
  const [moving, setMoving] = useState<FaceValues | null>(null)
  const [last, setLast] = useState<FaceHandle | null>(null)
  const [spot, setSpot] = useState<FacePoint | null>(null)
  useEffect(() => { if (!word) setSpot(null) }, [word])
  const now = moving ?? values
  const handles = part && !locked && !word ? faceHandles(now, part) : []
  const place = ([x, y]: FacePoint): React.CSSProperties => ({ left: `${x / size.width * 100}%`, top: `${y / size.height * 100}%` })
  const shown = last && handles.find(({ id, part: of }) => id === last.id && of === last.part)
  const words = shown && dragWords(drawn, now, shown)

  const grab = (handle: FaceHandle, scale: number) => () => {
    const from = now
    setLast(handle)
    return (dx: number, dy: number, commit: boolean, keyboard: boolean): void => {
      const cell = keyboard ? 1 : scale
      const next = dragFace(from, handle, Math.round(dx / cell), Math.round(dy / cell), { width: size.width, height: size.height, together, ears: rest?.ears })
      if (next === from || JSON.stringify(next) === JSON.stringify(from)) return setMoving(commit ? null : from)
      setMoving(next)
      if (commit) void onChange(next).finally(() => setMoving((current) => current === next ? null : current))
    }
  }
  return <FacePane size={size} box={box} className="fw-model" data-word={word || undefined} onPointerDown={(event) => {
    const target = event.target as Element
    if (locked || target.closest('button, input')) return
    const picture = event.currentTarget.querySelector('.fw-picture')!.getBoundingClientRect()
    const at: FacePoint = [(event.clientX - picture.left) / picture.width * size.width, (event.clientY - picture.top) / picture.height * size.height]
    if (word) return setSpot([Math.round(at[0]), Math.round(at[1])])
    setPart(partAt(now, at))
    setLast(null)
  }}>{(scale) => <>
    <img className="fw-px" data-dim={dim || undefined} src={under ?? picture} alt="" draggable={false} />
    {ghost && <img className={ghostFits === 'cells' ? 'fw-px fw-ghost' : 'fw-ghost'} src={ghost} alt="" draggable={false} />}
    {area && <span className="fw-area" style={{ maskImage: `url(${area})` }} />}
    {part && !under && JSON.stringify(drawn) !== JSON.stringify(now) && <FaceLines size={size} values={drawn} part={part} tone="before" />}
    {!under && (part || !bare) && <FaceLines size={size} values={now} part={part} tone={part ? 'now' : undefined} />}
    {handles.map((handle) => <DragHandle key={`${handle.part}/${handle.id}`} className="fw-knob" style={place(handle.at)} aria-label={handle.label}
      start={grab(handle, scale)} cancel={() => setMoving(null)} />)}
    {shown && words !== shown.label && <span className="fw-tag fw-tag-knob" data-left={shown.at[0] > size.width / 2 || undefined} style={place(shown.at)}>{words}</span>}
    {spot && <form className="fw-word" style={place(spot)} data-left={spot[0] > size.width / 2 || undefined} onSubmit={(event) => {
      event.preventDefault()
      const text = String(new FormData(event.currentTarget).get('text')).trim()
      if (!text) return
      onWord?.(spot, text)
      setSpot(null)
    }}><i /><input key={spot.join()} name="text" className="input" autoFocus maxLength={200} aria-label="고칠 말" placeholder="여기를 어떻게" onKeyDown={(event) => { if (event.key === 'Escape') setSpot(null) }} /></form>}
  </>}</FacePane>
}
