import { useEffect, useRef } from 'react'
import type { AreaPictures } from './savedAreaPictures'
import './savedTileAreas.css'

export function SavedAreaCard({ picture, onRemove }: { picture: AreaPictures; onRemove?: () => void }): React.JSX.Element {
  const { area, before, after, changed } = picture
  return <article className="tm-saved-card" data-changed={changed > 0 || undefined} aria-label={`자리 ${area.number}`}>
    <header><b>자리 {area.number}</b><span>{changed ? `${changed}픽셀 달라짐` : after ? '그대로' : '비교할 조각 없음'}</span>
      {onRemove ? <button type="button" className="ws-btn" aria-label={`자리 ${area.number} 빼기`} onClick={onRemove}>×</button> : null}
    </header>
    <div className="tm-saved-pair">
      <figure><img src={before} alt="고치기 전" /><figcaption>고치기 전</figcaption></figure>
      {after ? <figure><img src={after} alt="고친 뒤" /><figcaption>고친 뒤</figcaption></figure> : null}
    </div>
  </article>
}

export function SavedAreaConfirm({ total, changed, busy, cancel, confirm }: {
  total: number; changed: AreaPictures[]; busy: boolean; cancel(): void; confirm(): void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal() }, [])
  return <dialog ref={dialog} className="tm-area-confirm" aria-labelledby="tm-area-confirm-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) cancel() }}>
    <h2 id="tm-area-confirm-title">모아 둔 자리 {total}곳 중 {changed.length}곳이 달라졌어요</h2>
    <div className="tm-saved-list">{changed.map((picture) => <SavedAreaCard key={picture.area.id} picture={picture} />)}</div>
    <footer>
      <button type="button" className="ws-btn" disabled={busy} onClick={cancel}>더 고치기</button>
      <button type="button" className="ws-next" disabled={busy} onClick={confirm}>보고 확정하기</button>
    </footer>
  </dialog>
}
