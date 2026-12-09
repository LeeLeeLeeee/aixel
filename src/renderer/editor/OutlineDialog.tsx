import { useEffect, useRef, useState } from 'react'
import { outlineEdits, type CellEdit, type Grid, type OutlineOptions } from '../../core/methods/pixel/tools'

export function OutlineDialog({ grid, options, paint, target, onApply, onClose }: {
  grid: Grid
  options: Pick<OutlineOptions, 'palette' | 'rect' | 'otherParts'>
  paint: string | null
  target: string
  onApply: (edits: CellEdit[]) => void
  onClose: () => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [auto, setAuto] = useState(true)
  const [neighbors, setNeighbors] = useState<4 | 8>(4)
  const [includeBoundaries, setIncludeBoundaries] = useState(false)
  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])
  const edits = outlineEdits(grid, { ...options, color: auto ? null : paint, neighbors, includeBoundaries })
  return (
    <dialog ref={dialog} className="ed-outline" role="dialog" aria-labelledby="ed-outline-title" onCancel={(e) => { e.preventDefault(); onClose() }}>
      <h2 id="ed-outline-title">외곽선 그리기</h2>
      <p>{target}</p>
      <label>
        <span id="ed-outline-color">색</span>
        <select aria-labelledby="ed-outline-color" value={auto ? 'auto' : 'paint'} onChange={(e) => setAuto(e.target.value === 'auto')}>
          <option value="auto">자동 · 안쪽 색보다 어둡게</option>
          {paint ? <option value="paint">고른 색 {paint}</option> : null}
        </select>
      </label>
      <label>
        <span id="ed-outline-neighbors">모서리</span>
        <select aria-labelledby="ed-outline-neighbors" value={neighbors} onChange={(e) => setNeighbors(e.target.value === '8' ? 8 : 4)}>
          <option value="4">4방향</option>
          <option value="8">8방향</option>
        </select>
      </label>
      {options.otherParts ? (
        <label>
          <span id="ed-outline-scope">범위</span>
          <select aria-labelledby="ed-outline-scope" value={includeBoundaries ? 'all' : 'outside'} onChange={(e) => setIncludeBoundaries(e.target.value === 'all')}>
            <option value="outside">바깥만</option>
            <option value="all">부위 경계도</option>
          </select>
        </label>
      ) : null}
      <p aria-live="polite">{edits.length ? `바뀔 칸 ${edits.length}개` : '지금 설정으로 바뀔 칸이 없습니다'}</p>
      <div className="ed-outline-actions">
        <button type="button" onClick={onClose}>취소</button>
        <button type="button" disabled={!edits.length} onClick={() => onApply(edits)}>그리기</button>
      </div>
    </dialog>
  )
}
