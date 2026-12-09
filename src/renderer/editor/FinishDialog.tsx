import { useEffect, useRef, useState } from 'react'
import { finishEdits, type CellEdit, type FinishSettings, type Grid, type Rect } from '../../core/methods/pixel/tools'

export function FinishDialog({ grid, options, paint, target, onApply, onClose }: {
  grid: Grid
  options: { palette: readonly string[]; rect?: Rect; otherParts?: readonly boolean[] }
  paint: string | null
  target: string
  onApply: (edits: CellEdit[]) => void
  onClose: () => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [outline, setOutline] = useState(true)
  const [shade, setShade] = useState(false)
  const [antialias, setAntialias] = useState(false)
  const [auto, setAuto] = useState(true)
  const [neighbors, setNeighbors] = useState<4 | 8>(4)
  const [includeBoundaries, setIncludeBoundaries] = useState(false)
  const [light, setLight] = useState<'top-left' | 'top-right'>('top-left')
  const [minRun, setMinRun] = useState('2')
  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])
  const settings: FinishSettings = {
    outline: outline && { color: auto ? 'auto' : paint ?? 'auto', neighbors },
    shade: shade && { light },
    antialias: antialias && { minRun: Math.max(1, Math.floor(Number(minRun) || 2)) }
  }
  const { palette, ...scope } = options
  const edits = finishEdits(grid, palette, settings, { ...scope, includeBoundaries })
  return (
    <dialog ref={dialog} className="ed-outline" role="dialog" aria-labelledby="ed-finish-title" onCancel={(e) => { e.preventDefault(); onClose() }}>
      <h2 id="ed-finish-title">외곽선 효과</h2>
      <p>외곽선 그리기, 그늘색, 안티에일리어싱을 차례로 적용합니다.</p>
      <p>{target}</p>
      <label className="ed-finish-toggle"><input type="checkbox" checked={outline} onChange={(e) => setOutline(e.target.checked)} />외곽선</label>
      <fieldset disabled={!outline}>
        <label>
          <span id="ed-finish-color">색</span>
          <select aria-labelledby="ed-finish-color" value={auto ? 'auto' : 'paint'} onChange={(e) => setAuto(e.target.value === 'auto')}>
            <option value="auto">자동 · 안쪽 색보다 어둡게</option>
            {paint ? <option value="paint">고른 색 {paint}</option> : null}
          </select>
        </label>
        <label>
          <span id="ed-finish-neighbors">모서리</span>
          <select aria-labelledby="ed-finish-neighbors" value={neighbors} onChange={(e) => setNeighbors(e.target.value === '8' ? 8 : 4)}>
            <option value="4">4방향</option>
            <option value="8">8방향</option>
          </select>
        </label>
        {options.otherParts ? (
          <label>
            <span id="ed-finish-scope">범위</span>
            <select aria-labelledby="ed-finish-scope" value={includeBoundaries ? 'all' : 'outside'} onChange={(e) => setIncludeBoundaries(e.target.value === 'all')}>
              <option value="outside">바깥만</option>
              <option value="all">부위 경계도</option>
            </select>
          </label>
        ) : null}
      </fieldset>
      <label className="ed-finish-toggle"><input type="checkbox" checked={shade} onChange={(e) => setShade(e.target.checked)} />그늘색</label>
      <fieldset disabled={!shade}>
        <label>
          <span id="ed-finish-light">빛 방향</span>
          <select aria-labelledby="ed-finish-light" value={light} onChange={(e) => setLight(e.target.value === 'top-right' ? 'top-right' : 'top-left')}>
            <option value="top-left">왼쪽 위</option>
            <option value="top-right">오른쪽 위</option>
          </select>
        </label>
      </fieldset>
      <label className="ed-finish-toggle"><input type="checkbox" checked={antialias} onChange={(e) => setAntialias(e.target.checked)} />안티에일리어싱</label>
      <fieldset disabled={!antialias}>
        <label>
          <span id="ed-finish-run">최소 길이</span>
          <input aria-labelledby="ed-finish-run" type="number" min="1" step="1" value={minRun} onChange={(e) => setMinRun(e.target.value)} />
        </label>
      </fieldset>
      <p aria-live="polite">{edits.length ? `바뀔 칸 ${edits.length}개` : '지금 설정으로 바뀔 칸이 없습니다'}</p>
      <div className="ed-outline-actions">
        <button type="button" onClick={onClose}>취소</button>
        <button type="button" disabled={!edits.length} onClick={() => onApply(edits)}>그리기</button>
      </div>
    </dialog>
  )
}
