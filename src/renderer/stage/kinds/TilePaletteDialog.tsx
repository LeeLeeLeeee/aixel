import { useEffect, useRef, useState } from 'react'
import type { TilePalettePreview, TilePaletteReview } from '../../../shared/stages'
import './tilePalette.css'

export function TilePaletteDialog({ preview, refresh, onClose, onRun, onDesign }: {
  preview: TilePaletteReview
  refresh: (colors: string[]) => Promise<TilePalettePreview>
  onClose: () => void
  onRun: (colors: string[]) => void
  onDesign: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [split, setSplit] = useState(50)
  const [colors, setColors] = useState<string[]>([])
  const [reviewed, setReviewed] = useState<TilePaletteReview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { dialog.current?.showModal() }, [])

  const toggle = (color: string) => {
    setColors(colors.includes(color) ? colors.filter((c) => c !== color)
      : preview.suggestions.filter((c) => colors.includes(c) || c === color))
    setError(null)
  }

  const review = async () => {
    setBusy(true)
    setError(null)
    try {
      const updated = await refresh(colors)
      if (!updated.ok) { setError(updated.error); return }
      if ('skipped' in updated || updated.projection || updated.palette.join() !== preview.palette.join() || updated.before !== preview.before) {
        setError('시안이나 팔레트가 바뀌었습니다. 창을 닫고 다시 확인해 주세요.')
        return
      }
      setReviewed(updated)
      setSplit(50)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '팔레트를 미리 보지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  const projection = preview.projection
  const leftLabel = reviewed ? '기존 팔레트 적용' : '축소 직후'
  const rightLabel = reviewed ? `색을 더한 팔레트 적용 · ${preview.palette.length + colors.length}색` : `기존 팔레트 적용 · ${preview.palette.length}색`
  return <dialog className="tile-palette-dialog" ref={dialog} aria-labelledby="tile-palette-title"
    onCancel={(e) => { e.preventDefault(); onClose() }}>
    <h2 id="tile-palette-title">{reviewed ? '색을 더한 팔레트 확인' : '픽셀화 팔레트 확인'}</h2>
    {projection && <p role="alert">{projection.message} 뒤 모서리의 두 앞면이 바닥까지 닿도록 시안을 다시 요청해 주세요.</p>}
    <div className="tile-palette-layout">
      <div className="tile-palette-compare">
        <div className="tile-palette-tags"><span>{leftLabel}</span><span>{rightLabel}</span></div>
        <div className="tile-palette-pictures" style={{ width: `min(100%, ${420 * preview.width / preview.height}px)` }}>
          <img src={reviewed?.after ?? preview.after} alt={rightLabel} width={preview.width} height={preview.height}
            style={{ clipPath: `inset(0 0 0 ${split}%)` }} />
          <img src={reviewed ? preview.after : preview.before} alt={leftLabel} width={preview.width} height={preview.height}
            style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
          {projection && <span className="tile-palette-outline" aria-hidden="true" style={{
            left: `${100 * projection.x / preview.width}%`, top: `${100 * projection.y / preview.height}%`,
            width: `${100 * projection.width / preview.width}%`, height: `${100 * projection.height / preview.height}%`
          }} />}
          <span className="tile-palette-divider" aria-hidden="true" style={{ left: `${split}%` }}><span>‹ ›</span></span>
          <input aria-label="적용 전후 비교 위치" type="range" min={0} max={100} value={split} onChange={(e) => setSplit(Number(e.target.value))} />
        </div>
        <p className="hint">{preview.width}×{preview.height}px · 타일 너비 {preview.tileSize}px</p>
      </div>
      <div className="tile-palette-settings">
        {reviewed ? <>
          <h3>더한 색 {colors.length}개</h3>
          <ul className="tile-palette-colors">{colors.map((color) =>
            <li key={color}><i style={{ backgroundColor: color }} />{color}</li>)}</ul>
          <p>쓰는 곳 · 이 에셋만</p>
          <p className="hint">다른 에셋에 쓰려면 픽셀판을 확정한 뒤 라이브러리 › 팔레트 › 확정한 에셋의 팔레트에서 골라 주세요.</p>
        </> : <>
          <details>
            <summary>기존 팔레트 {preview.palette.length}색</summary>
            <div className="tile-palette-swatches">{preview.palette.map((color) =>
              <span key={color} title={color} style={{ backgroundColor: color }} />)}</div>
          </details>
          {!projection && !!preview.changes.length && <>
            <h3>차이가 큰 색</h3>
            <ul className="tile-palette-colors">{preview.changes.slice(0, 3).map(({ source, target, cells }) => <li key={target}>
              <i style={{ backgroundColor: source }} />{source} → <i style={{ backgroundColor: target }} />{target} · {cells.toLocaleString()}픽셀
            </li>)}</ul>
          </>}
          {!projection && !!preview.suggestions.length && <fieldset disabled={busy}>
            <legend>이 에셋에 더할 색 · {colors.length}개 고름</legend>
            {preview.suggestions.map((color) => <label key={color}>
              <input type="checkbox" aria-label={color} checked={colors.includes(color)} onChange={() => toggle(color)} />
              <i style={{ backgroundColor: color }} />{color}
              <span aria-hidden="true">{colors.includes(color) ? '고름' : '더하기'}</span>
            </label>)}
          </fieldset>}
          {busy && <p role="status">고른 색을 적용하는 중</p>}
          {error && <p role="alert">{error}</p>}
        </>}
      </div>
    </div>
    <div className="tile-palette-actions">
      <button type="button" className="btn" onClick={onClose}>닫기</button>
      {projection && <button type="button" className="btn-primary" onClick={onDesign}>시안 다시 요청</button>}
      {!projection && reviewed && <>
        <button type="button" className="btn" onClick={() => { setReviewed(null); setSplit(50) }}>후보 다시 고르기</button>
        <button type="button" className="btn-primary" onClick={() => onRun(colors)}>이 팔레트로 받기</button>
      </>}
      {!projection && !reviewed && (colors.length
        ? <button type="button" className="btn-primary" disabled={busy} onClick={() => void review()}>색 더해 다시 맞추기</button>
        : <button type="button" className="btn-primary" onClick={() => onRun([])}>기존 팔레트로 실행</button>)}
    </div>
  </dialog>
}
