import { useEffect, useMemo, useState } from 'react'
import { ditherEdits, ditherPairEdges, type DitherPattern } from '../../core/methods/pixel/tools/dither'
import type { CellEdit, Grid, Rect } from '../../core/methods/pixel/tools'
import type { CanvasPreview } from './Canvas'
import { EffectFoot, EffectHead, previewOf, Seg, type PreviewMode } from './FinishDialog'

const SHOWN = 4

/**
 * U4-3: 두 색 섞기 in the right column. The colour pairs are two swatches each, most touching first; the picture
 * shows the cells that will change while the boxes change (`onPreview`), and nothing changes until 「섞기」.
 */
export function DitherPanel({ grid, rect, palette, target, editable, onWhole, onPreview, onApply, onClose }: {
  grid: Grid
  rect: Rect
  palette: readonly string[]
  target: string
  editable?: (x: number, y: number) => boolean
  /** Set when the area is a part of the picture: widens it to the whole picture. */
  onWhole: (() => void) | null
  onPreview: (preview: CanvasPreview | null) => void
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
    ? `${onWhole ? '고른 곳' : '그림'} 안에 변을 맞댄 팔레트 색이 없습니다.${onWhole ? ' 위 「전체 그림으로」를 눌러 넓혀 보세요.' : ''}`
    : changed === 0 ? '지금 설정으로 바뀔 칸이 없습니다. 폭을 넓히거나 다른 조합을 골라 보세요.'
      : mode === 'lit' ? `두 색이 맞닿은 경계 양쪽 ${width}칸이 번갈아 칠해집니다. 그림에서 하늘색 칸이 바뀔 칸이고, 실제 색은 「결과 그대로」에서 봅니다.`
        : '그림이 섞은 뒤 모습입니다. 「섞기」를 눌러야 칠해집니다.'
  return (
    <section className="ed-fx" role="dialog" aria-labelledby="ed-dither-title">
      <EffectHead id="ed-dither-title" title="두 색 섞기" target={target} rect={onWhole !== null} onWhole={() => onWhole?.()} />
      {editable ? <p className="dim-text">이 부위에서 가려진 칸을 섞습니다. 보이는 칸은 기준 그림에서 섞으세요.</p> : null}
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
          <Seg label="경계 양쪽 폭" value={width} onPick={setWidth} options={[1, 2, 3, 4].map((n) => ({ value: n, text: `${n}칸` }))} />
          <Seg label="무늬" value={pattern} onPick={setPattern} options={[{ value: 'check', text: '반반' }, { value: 'steps', text: '점점 옅게' }]} />
        </>
      ) : null}
      <EffectFoot mode={mode} onMode={setMode} count={changed} text={text} action="섞기" onApply={() => onApply(edits)} onClose={onClose} />
    </section>
  )
}
