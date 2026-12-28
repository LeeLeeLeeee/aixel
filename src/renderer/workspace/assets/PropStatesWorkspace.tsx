import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import { PROP_STATE_LABELS, type PropColorChoice, type PropColorPreview, type PropState, type PropStatesView } from '../../../shared/kinds'
import type { StageCheck } from '../../../shared/stages'
import { StageWorkspace, type StageWorkspaceProps } from './StageWorkspace'
import './finishDirect.css'

type Picture = 'present' | { png: string }

/** Takes one PNG dropped on a state's place. */
function usePngDrop(why: string | null, onPng: (png: string) => void, setMessage: (text: string) => void) {
  const [over, setOver] = useState(false)
  return {
    'data-over': over || undefined,
    onDragOver: (event: DragEvent) => {
      if (why || !event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      setOver(true)
    },
    onDragLeave: () => setOver(false),
    onDrop: (event: DragEvent) => {
      event.preventDefault()
      setOver(false)
      const file = event.dataTransfer.files[0]
      if (why || !file) return
      if (file.type !== 'image/png') return setMessage('PNG 그림을 놓아 주세요.')
      const reader = new FileReader()
      reader.onload = () => onPng(String(reader.result))
      reader.onerror = () => setMessage('그림을 읽지 못했습니다.')
      reader.readAsDataURL(file)
    }
  }
}

/** The prop's looks side by side under the picture: the present one and a place for each state. */
export function PropStatesStrip({ view, selected, why, onPresent, onShow, onPicture, setMessage }: {
  view: PropStatesView
  /** The state on screen; null on 05, where the present look is. */
  selected: PropState | null
  why: string | null
  onPresent: (() => void) | null
  onShow: (state: PropState) => void
  onPicture: (state: PropState, picture: Picture) => void
  setMessage: (text: string) => void
}): React.JSX.Element {
  return <div className="fd-states" data-none={view.cells.some(({ preview }) => preview) ? undefined : ''} role="group" aria-label="소품의 모습">
    <button type="button" className="fd-state" aria-pressed={!selected} onClick={onPresent ?? undefined}>
      <span className="fd-state-picture">{view.present ? <img src={view.present} alt="" draggable={false} /> : null}</span>지금 모습</button>
    {view.cells.map((cell) => <StateSlot key={cell.state} {...cell} selected={cell.state === selected} why={why}
      onShow={() => onShow(cell.state)} onPicture={(picture) => onPicture(cell.state, picture)} setMessage={setMessage} />)}
    {view.why ? <p className="hint">{view.why}</p> : null}
    {!selected && !!view.gameColors && <p className="hint">PNG에 새로 더하는 색은 게임 팔레트의 {view.gameColors}색 안에서만 고릅니다.</p>}
  </div>
}

function StateSlot({ state, preview, selected, why, onShow, onPicture, setMessage }: PropStatesView['cells'][number] & {
  selected: boolean
  why: string | null
  onShow: () => void
  onPicture: (picture: Picture) => void
  setMessage: (text: string) => void
}): React.JSX.Element {
  const label = PROP_STATE_LABELS[state]
  const drop = usePngDrop(why, (png) => onPicture({ png }), setMessage)
  if (preview) return <button type="button" className="fd-state" aria-pressed={selected} onClick={onShow} {...drop}>
    <span className="fd-state-picture"><img src={preview} alt="" draggable={false} /></span>{label}</button>
  return <button type="button" className="fd-state" data-empty="" aria-label={`${label} 만들기`} disabled={why !== null}
    title={why ?? '지금 모습을 복사해 시작합니다. PNG를 끌어 놓아도 됩니다.'} onClick={() => onPicture('present')} {...drop}>
    <span className="fd-state-picture" aria-hidden="true">+</span>{label}</button>
}

/** 06 상태: the picked state large over the present look, with the ways to change it. */
export function PropStatesWorkspace({ view, cell, size: { width, height }, why, problems, draw, editWhy, onEdit, onPicture, setMessage, ...frame }:
Omit<StageWorkspaceProps, 'canvas' | 'tools' | 'info'> & {
  view: PropStatesView
  cell: PropStatesView['cells'][number]
  size: { width: number; height: number }
  why: string | null
  /** The failed checks of this state's cut, notices too. */
  problems: StageCheck[]
  draw: ReactNode
  editWhy: string | null
  onEdit: () => void
  onPicture: (picture: Picture | null) => void
  setMessage: (text: string) => void
}): React.JSX.Element {
  const [under, setUnder] = useState(true)
  const label = PROP_STATE_LABELS[cell.state]
  const drop = usePngDrop(why, (png) => onPicture({ png }), setMessage)
  return <StageWorkspace {...frame} showCanvasBackground right="wide" info={`${width} × ${height}px · ${label}`}
    bar={<><button type="button" className="ws-btn" aria-pressed={under} onClick={() => setUnder(!under)}>지금 모습 겹치기</button>{frame.bar}</>}
    properties={<section className="f3-kind-properties" aria-label="상태 속성">
      <h2>{label}</h2>
      {problems.map(({ id, level, text }) => <p key={id} className={level === 'block' ? 'hint hint-warn' : 'hint'}>{text}</p>)}
      <div className="f3-side-actions">
        {draw}
        <button type="button" className="ws-btn" disabled={editWhy !== null} title={editWhy ?? undefined} onClick={onEdit}>직접 고치기</button>
        <button type="button" className="ws-btn" disabled={why !== null} title={why ?? undefined} onClick={() => onPicture('present')}>지금 모습으로</button>
        <button type="button" className="ws-btn" disabled={why !== null} title={why ?? undefined} onClick={() => onPicture(null)}>상태 지우기</button>
      </div>
      {!!view.gameColors && <p className="hint">PNG에 새로 더하는 색은 게임 팔레트의 {view.gameColors}색 안에서만 고릅니다.</p>}
      <p className="hint">{width}×{height}px PNG를 그림 위에 놓아 바꿀 수 있습니다.</p>
    </section>}
    canvas={<div className="f3-center" {...drop}>
      <div className="f3-picture fd-state-stage" style={{ '--f3-w': width, '--f3-h': height } as CSSProperties}>
        {under && view.present ? <img className="fd-state-under" src={view.present} alt="지금 모습" draggable={false} /> : null}
        {cell.preview ? <img src={cell.preview} alt={`${label} 그림`} draggable={false} /> : null}
      </div>
    </div>} />
}

export function PropColorDialog({ state, preview, onClose }: {
  state: PropState
  preview: PropColorPreview
  onClose: (choice?: PropColorChoice['choice']) => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [choice, setChoice] = useState<'original' | 'expanded'>('original')
  useEffect(() => { dialog.current?.showModal() }, [])
  const { sourceCount, gameCount, original, expanded, added, paletteCount, full } = preview
  const summary = sourceCount > original.colors.length
    ? `지금 색으로 바꾸면 PNG의 ${sourceCount}색이 ${original.colors.length}색으로 줄어듭니다.`
    : 'PNG에 지금 팔레트와 다른 색이 있습니다.'
  return <dialog ref={dialog} className="fd-colors" aria-labelledby="fd-color-title"
    onCancel={() => onClose()} onKeyDown={event => event.stopPropagation()}>
    <header><h2 id="fd-color-title">{PROP_STATE_LABELS[state]}에 쓸 색을 골라 주세요</h2>
      <small>{preview.width} × {preview.height}px</small></header>
    <p>{summary} {gameCount > 0 && `새 색은 게임 팔레트의 ${gameCount}색 안에서만 고릅니다.`}
      {full && ' 팔레트는 256색까지입니다.'}</p>
    <section>
      {(['original', 'expanded'] as const).map(key => {
        const result = preview[key]
        if (!result) return null
        const extra = key === 'expanded' && added.length > 0
        return <label key={key}>
          <strong><input type="radio" name="prop-color" checked={choice === key} onChange={() => setChoice(key)} />
            {key === 'original' ? '지금 색으로만' : '색을 더해서'}
            <span>그림 {result.colors.length}색</span></strong>
          <figure><img src={result.png} alt="" /></figure>
          <div>{result.colors.slice(0, 8).map(color => <i key={color} title={color} style={{ background: color }} />)}
            {result.colors.length > 8 && '…'}
            <span>{extra ? `${added.length}색 추가 · 총 ${paletteCount + added.length}색` : `팔레트 ${paletteCount}색 그대로`}</span>
          </div>
        </label>
      })}
    </section>
    <footer><small>{expanded ? '새 색은 상태 팔레트에만 더하고 다른 상태의 그림은 그대로 둡니다.'
      : full ? '팔레트가 가득 차서 색을 더할 수 없습니다.' : '게임에서 정한 색만 쓸 수 있습니다.'}</small>
      <button type="button" className="ws-btn" onClick={() => onClose()}>취소</button>
      <button type="button" className="ws-btn" onClick={() => onClose(choice)}>이 색으로 넣기</button>
    </footer>
  </dialog>
}
