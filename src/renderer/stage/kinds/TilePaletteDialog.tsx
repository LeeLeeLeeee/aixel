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
  const [after, setAfter] = useState(preview.after)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { dialog.current?.showModal() }, [])

  const toggle = async (color: string) => {
    const next = colors.includes(color) ? colors.filter((c) => c !== color)
      : preview.suggestions.filter((c) => colors.includes(c) || c === color)
    setError(null)
    if (!next.length) {
      setColors(next)
      setAfter(preview.after)
      return
    }
    setBusy(true)
    try {
      const updated = await refresh(next)
      if (!updated.ok) { setError(updated.error); return }
      if ('skipped' in updated || updated.palette.join() !== preview.palette.join() || updated.before !== preview.before) {
        setError('시안이나 팔레트가 바뀌었습니다. 창을 닫고 다시 확인해 주세요.')
        return
      }
      setColors(next)
      setAfter(updated.after)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '팔레트를 미리 보지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  const projection = preview.projection
  return <dialog className="tile-palette-dialog" ref={dialog} aria-labelledby="tile-palette-title"
    onCancel={(e) => { e.preventDefault(); onClose() }}>
    <h2 id="tile-palette-title">픽셀화 팔레트 확인</h2>
    {projection && <p role="alert">{projection.message} 뒤 모서리의 두 앞면이 바닥까지 닿도록 시안을 다시 요청해 주세요.</p>}
    <div className="tile-palette-compare" style={{ width: `min(100%, ${400 * preview.width / preview.height}px)` }}>
      <div className="tile-palette-tags"><span>적용 전</span><span>적용 후 · {preview.palette.length + colors.length}색</span></div>
      <div className="tile-palette-pictures">
        <img src={after} alt="팔레트 적용 후" width={preview.width} height={preview.height} />
        <img src={preview.before} alt="팔레트 적용 전" width={preview.width} height={preview.height}
          style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
        {projection && <span className="tile-palette-outline" aria-hidden="true" style={{
          left: `${100 * projection.x / preview.width}%`, top: `${100 * projection.y / preview.height}%`,
          width: `${100 * projection.width / preview.width}%`, height: `${100 * projection.height / preview.height}%`
        }} />}
        <span className="tile-palette-divider" aria-hidden="true" style={{ left: `${split}%` }} />
      </div>
      <input aria-label="적용 전후 비교 위치" type="range" min={0} max={100} value={split} onChange={(e) => setSplit(Number(e.target.value))} />
    </div>
    <p className="hint">{preview.width}×{preview.height}칸 · 타일 너비 {preview.tileSize}px</p>
    <details>
      <summary>기존 팔레트 {preview.palette.length}색</summary>
      <div className="tile-palette-swatches">{preview.palette.map((color) =>
        <span key={color} title={color} style={{ backgroundColor: color }} />)}</div>
    </details>
    {!!preview.changes.length && <p>기존 팔레트에 가까운 색이 없어 색이 크게 달라지는 칸이 있습니다.</p>}
    <ul className="tile-palette-changes">{preview.changes.slice(0, 3).map(({ source, target, cells }) => <li key={target}>
      <i style={{ backgroundColor: source }} />{source} → <i style={{ backgroundColor: target }} />{target} · {cells.toLocaleString()}칸
    </li>)}</ul>
    {!!preview.suggestions.length && <fieldset disabled={busy}>
      <legend>이 에셋에 더할 색</legend>
      <div className="tile-palette-changes">{preview.suggestions.map((color) => <label key={color}>
        <input type="checkbox" checked={colors.includes(color)} onChange={() => void toggle(color)} />
        <i style={{ backgroundColor: color }} />{color}
      </label>)}</div>
    </fieldset>}
    {busy && <p role="status">고른 색을 적용하는 중</p>}
    {error && <p role="alert">{error}</p>}
    <div className="tile-palette-actions">
      <button type="button" className="btn" onClick={onClose}>닫기</button>
      {preview.projection ? <button type="button" className="btn-primary" onClick={onDesign}>시안 다시 요청</button>
        : <button type="button" className="btn-primary" disabled={busy || !!error} onClick={() => onRun(colors)}>
          {colors.length ? `고른 ${colors.length}색을 더해 실행` : '기존 팔레트로 실행'}
        </button>}
    </div>
  </dialog>
}
