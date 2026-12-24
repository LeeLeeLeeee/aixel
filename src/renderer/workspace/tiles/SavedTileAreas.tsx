import { useEffect, useRef } from 'react'
import type { AreaPictures } from './savedAreaPictures'
import './savedTileAreas.css'

export function SavedAreaCard({ picture, onRemove }: { picture: AreaPictures; onRemove?: () => void }): React.JSX.Element {
  const { area, before, after, changed } = picture
  return <article className="tm-saved-card" data-changed={(changed ?? 0) > 0 || undefined} aria-label={`자리 ${area.number}`}>
    <header><b>자리 {area.number}</b><span>{changed === null ? '견주지 못함' : changed ? `${changed}픽셀 달라짐` : '그대로'}</span>
      {onRemove ? <button type="button" className="ws-btn" aria-label={`자리 ${area.number} 빼기`} onClick={onRemove}>×</button> : null}
    </header>
    <div className="tm-saved-pair">
      {before ? <figure><img src={before} alt="고치기 전" /><figcaption>고치기 전</figcaption></figure> : null}
      {after ? <figure><img src={after} alt="고친 뒤" /><figcaption>고친 뒤</figcaption></figure> : null}
    </div>
  </article>
}

export function SavedAreaConfirm({ total, noticed, busy, cancel, confirm }: {
  total: number; noticed: AreaPictures[]; busy: boolean; cancel(): void; confirm(): void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal() }, [])
  const unread = noticed.filter(({ changed }) => changed === null).length
  const changed = noticed.length - unread
  return <dialog ref={dialog} className="tm-area-confirm" aria-labelledby="tm-area-confirm-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) cancel() }}>
    <h2 id="tm-area-confirm-title">모아 둔 자리 {total}곳 중 {changed ? `${changed}곳이 달라졌어요` : `${unread}곳을 견주지 못했어요`}</h2>
    {unread ? <p>{unread}곳의 그림을 견주지 못했습니다. 확인하고 계속 확정할 수 있습니다.</p> : null}
    <div className="tm-saved-list">{noticed.map((picture) => <SavedAreaCard key={picture.area.id} picture={picture} />)}</div>
    <footer>
      <button type="button" className="ws-btn" disabled={busy} onClick={cancel}>더 고치기</button>
      <button type="button" className="ws-next" disabled={busy} onClick={confirm}>보고 확정하기</button>
    </footer>
  </dialog>
}
