import { useEffect, useMemo, useState } from 'react'
import { ditherEdits, ditherPairEdges, type DitherPattern } from '../../core/methods/pixel/tools/dither'
import type { Area, CellEdit, Grid } from '../../core/methods/pixel/tools'
import { EffectFoot, EffectHead, previewOf, Seg, type EffectPreview, type PreviewMode } from './FinishDialog'

const SHOWN = 4

/**
 * U4-3: 두 색 섞기 in the right column. The colour pairs are two swatches each, most touching first; the picture
 * shows the cells that will change while the boxes change (`onPreview`), and nothing changes until 「섞기」.
 */
export function DitherPanel({ grid, rect, palette, target, editable, onWhole, onPreview, onApply, onClose }: {
  grid: Grid
  rect: Area
  palette: readonly string[]
  target: string
  editable?: (x: number, y: number) => boolean
  /** Set when the area is a part of the picture: widens it to the whole picture. */
  onWhole: (() => void) | null
  onPreview: (preview: EffectPreview | null) => void
  onApply: (edits: CellEdit[]) => void
  onClose: () => void
}): React.JSX.Element {
  const [chosen, setChosen] = useState(0)
  const [more, setMore] = useState(false)
  const [width, setWidth] = useState(2)
  const [pattern, setPattern] = useState<DitherPattern>('steps')
  const [mode, setMode] = useState<PreviewMode>('lit')
  const pairs = useMemo(() => ditherPairEdges(grid, rect, palette), [grid, rect, palette])
  const pair = pairs[chosen]?.pair
  const edits = useMemo(() => pair ? ditherEdits(grid, rect, pair, width, pattern, editable) : [], [grid, rect, pair, width, pattern, editable])
  const changed = edits.filter(({ before, after }) => before !== after).length
  useEffect(() => setChosen(0), [pairs])
  useEffect(() => onPreview(previewOf(edits, mode)), [edits, mode, onPreview])
  useEffect(() => () => onPreview(null), [onPreview])
  const shown = more ? pairs : pairs.slice(0, SHOWN)
  const text = !pairs.length
    ? `${onWhole ? '고른 곳' : '그림'}에 변을 맞댄 팔레트 색 없음${onWhole ? ' · 위 「전체 그림으로」' : ''}`
    : changed === 0 ? '바뀔 픽셀 없음 · 폭 넓히기나 다른 조합'
      : mode === 'lit' ? `경계 양쪽 ${width}픽셀 번갈아 · 하늘색: 바뀔 픽셀 · 실제 색은 「결과 그대로」`
        : ''
  return (
    <section className="ed-fx" role="dialog" aria-labelledby="ed-dither-title">
      <EffectHead id="ed-dither-title" title="두 색 섞기" target={target} rect={onWhole !== null} onWhole={() => onWhole?.()} />
      {editable ? <p className="dim-text">가려진 픽셀만 · 보이는 픽셀은 기준 그림에서</p> : null}
      {pairs.length ? (
        <>
          <p className="ed-fx-sub"><strong>색 조합</strong> <span className="dim-text">고른 곳에서 맞닿은 두 색 · 많이 닿은 순</span></p>
          <div className="ed-fx-pairs" role="radiogroup" aria-label="색 조합">
            {shown.map(({ pair: [a, b], edges }, i) => (
              <label key={`${a}/${b}`} className="ed-fx-pair">
                <input type="radio" name="ed-dither-pair" checked={i === chosen} onChange={() => setChosen(i)} aria-label={`${a} · ${b}`} />
                <span aria-hidden="true" className="ed-fx-pair-chip" style={{ background: a }} />
                <span aria-hidden="true" className="ed-fx-pair-chip" style={{ background: b }} />
                <span className="mono dim-text">{a} {b}</span>
                <span className="ed-fx-pair-n">{edges}곳</span>
              </label>
            ))}
          </div>
          {pairs.length > SHOWN ? (
            <button type="button" className="ed-btn-sm ed-fx-more" onClick={() => setMore(!more)}>{more ? '조합 접기' : `조합 ${pairs.length - SHOWN}개 더 보기`}</button>
          ) : null}
          <Seg label="경계 양쪽 폭" value={width} onPick={setWidth} options={[1, 2, 3, 4].map((n) => ({ value: n, text: `${n}픽셀` }))} />
          <Seg label="무늬" value={pattern} onPick={setPattern} options={[{ value: 'check', text: '반반' }, { value: 'steps', text: '점점 옅게' }]} />
        </>
      ) : null}
      <EffectFoot mode={mode} onMode={setMode} count={changed} text={text} action="섞기" onApply={() => onApply(edits)} onClose={onClose} />
    </section>
  )
}
