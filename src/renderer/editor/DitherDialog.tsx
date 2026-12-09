import { useEffect, useMemo, useRef, useState } from 'react'
import { ditherEdits, ditherPairs, type DitherPattern } from '../../core/methods/pixel/tools/dither'
import type { CellEdit, Grid, Rect } from '../../core/methods/pixel/tools'

export function DitherDialog({ grid, rect, palette, editable, onApply, onClose }: {
  grid: Grid
  rect: Rect
  palette: readonly string[]
  editable?: (x: number, y: number) => boolean
  onApply: (edits: CellEdit[]) => void
  onClose: () => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [chosen, setChosen] = useState(0)
  const [width, setWidth] = useState(2)
  const [pattern, setPattern] = useState<DitherPattern>('steps')
  const pairs = useMemo(() => ditherPairs(grid, rect, palette), [grid, rect, palette])
  const pair = pairs[chosen]
  const edits = useMemo(() => pair ? ditherEdits(grid, rect, pair, width, pattern, editable) : [], [grid, rect, pair, width, pattern, editable])
  const changed = edits.filter(({ before, after }) => before !== after).length
  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])
  return (
    <dialog ref={dialog} className="ed-outline" aria-labelledby="ed-dither-title" onCancel={(e) => { e.preventDefault(); onClose() }}>
      <h2 id="ed-dither-title">두 색 섞기</h2>
      {editable ? <p>이 부위에서 가려진 칸을 섞습니다. 보이는 칸은 기준 그림에서 섞으세요.</p> : null}
      {pairs.length ? (
        <>
          <label>
            <span>색 쌍</span>
            <select value={chosen} onChange={(e) => setChosen(Number(e.target.value))}>
              {pairs.map(([a, b], i) => <option key={`${a}/${b}`} value={i}>{a} · {b}</option>)}
            </select>
          </label>
          {pair ? <p className="ed-dither-swatches" aria-hidden="true">{pair.map((color) => <span key={color} style={{ backgroundColor: color }} />)}</p> : null}
          <label>
            <span>경계 양쪽 폭</span>
            <select value={width} onChange={(e) => setWidth(Number(e.target.value))}>
              {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}칸</option>)}
            </select>
          </label>
          <label>
            <span>무늬</span>
            <select value={pattern} onChange={(e) => setPattern(e.target.value === 'check' ? 'check' : 'steps')}>
              <option value="check">체크 50%</option>
              <option value="steps">단계 75% · 50% · 25%</option>
            </select>
          </label>
          <p aria-live="polite">바뀔 칸 {changed}개</p>
        </>
      ) : <p>영역 안에 변을 맞댄 팔레트 색이 없습니다</p>}
      <div className="ed-outline-actions">
        <button type="button" onClick={onClose}>취소</button>
        <button type="button" disabled={!changed} onClick={() => onApply(edits)}>섞기</button>
      </div>
    </dialog>
  )
}
